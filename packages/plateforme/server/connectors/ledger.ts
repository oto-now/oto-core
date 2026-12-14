// Le grand livre de la clé de l'hôte (`connecteurs-et-comptes.md` § Grand livre de la clé de l'hôte ; oto-now/oto-core#353,
// point 4 ; #70) : chaque appel d'une fonction décrite qui déclare un `cost`, servi par la clé de l'hôte (`takesHostKey`),
// est réservé au pire cas avant l'appel au tiers (`costsOf`), puis réglé au réel (`settledQuantities`) ; un échec avant
// toute réponse du tiers libère la réservation ; une réservation orpheline (le processus est tombé pendant l'appel) se
// règle au pire cas au balayage (`sweepUsage`). L'hôte lit le mois d'une organisation par `readUsage`. Des quantités,
// jamais un prix ; un appel servi par la clé du client n'y entre pas. La table et ses fonctions sont au rôle du serveur
// seul, en session sans personne (`withRunnerSession`) : la personne de l'appel est passée par le serveur, jamais lue
// d'un jeton. Sans ce module, le moteur, l'exécutant des travaux et l'hôte rediraient chacun la règle de l'inscription.
import { randomUUID } from "crypto"
import type { PlatformDb } from "../db"
import { fromDatabaseError, inTransaction, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { withRunnerSession, type Tx } from "../sql"
import { costsOf, settledQuantities, type ConnectorCostQuantity } from "./cost"
import type { ConnectorFunctionDefinition, ConnectorView } from "./definition"
import { pageCount } from "./engine"
import { takesHostKey } from "./host-fields"

/** La session du serveur sans personne (`withRunnerSession`), seule à exécuter les fonctions du grand livre. */
const serverAlone: PlatformDb = { tx: (fn) => withRunnerSession(fn) }

/** Ce que le grand livre lit d'un appel : qui, par quel compte et quel accès, quelle fonction, et le délai d'une requête. */
export type LedgerCall = {
  identity: Identity
  accountId: string
  /** L'accès du compte de l'appel : il sort sur la clé de l'hôte quand il déclare un champ `holder: host`. */
  view: ConnectorView
  fn: ConnectorFunctionDefinition
  /** Le délai d'une requête au tiers (celui de la fonction, sinon du connecteur). */
  timeoutMs: number
}

/** Les réponses JSON d'un appel réussi, transmises au moteur (`DescribedCall.answered`). */
type Answered = (answers: readonly unknown[]) => void

/**
 * Ce que dure une réservation avant que le balayage la règle au pire cas : deux fois le délai de chaque requête que
 * l'appel peut envoyer, plus cinq minutes (renouvellement d'un jeton, attente d'un débit). Au-delà, le processus qui la
 * tenait est tombé.
 */
export function holdSeconds(call: Pick<LedgerCall, "fn" | "timeoutMs">, args: Record<string, unknown>): number {
  return Math.ceil((2 * call.timeoutMs * pageCount(call.fn, args)) / 1000) + 300
}

/** Les quantités d'un appel en colonnes, une valeur par unité, dans l'ordre de `cost.units`. */
const columns = (quantities: readonly ConnectorCostQuantity[]) => ({ units: quantities.map((entry) => entry.unit), values: quantities.map((entry) => entry.quantity) })

/** Une réservation posée : son appel au grand livre, l'appel, ses arguments et son pire cas. */
type Held = { entry: string; call: LedgerCall; args: Record<string, unknown>; worst: readonly ConnectorCostQuantity[] }

async function hold({ entry, call, args, worst }: Held): Promise<void> {
  const { units, values } = columns(worst)
  const seconds = holdSeconds(call, args)
  await inTransaction(serverAlone, "ledger: hold_usage", (sql) => sql`
    select platform.hold_usage(${entry}::uuid, ${call.identity.org.id}::uuid, ${call.identity.user.id}::uuid, ${call.accountId}::uuid,
      ${call.fn.connector}, ${call.fn.name}, ${units}::text[], ${values}::numeric[], ${seconds}::integer)`)
}

/**
 * Règle la réservation sur les réponses reçues ; sans réponse gardée, au pire cas. Ne lève jamais : l'appel a abouti chez
 * le tiers, son issue ne change pas ; une réservation restée en cours se règle au pire cas au balayage.
 */
async function settle({ entry, call, args, worst }: Held, answers: readonly unknown[] | null): Promise<void> {
  try {
    if (answers === null) console.error(`[platform] ledger: ${call.fn.name} served without its answers: settled at its worst case`)
    const settled = answers === null ? worst.map((one) => ({ ...one, from: "worst_case" })) : (settledQuantities(call.fn, args, answers) ?? [])
    const { units, values } = columns(settled)
    const from = settled.map((one) => one.from)
    await inTransaction(serverAlone, "ledger: settle_usage", (sql) => sql`select platform.settle_usage(${entry}::uuid, ${units}::text[], ${values}::numeric[], ${from}::text[])`)
  } catch (error) {
    console.error(`[platform] ledger: ${call.fn.name} not settled (${error instanceof PlatformError ? error.code : error instanceof Error ? error.name : typeof error}): its worst case stays held until the sweep`)
  }
}

/** Libère la réservation d'un appel qu'aucune réponse du tiers n'a servi ; ne lève jamais (le refus de l'appel prime). */
async function release({ entry, call }: Held): Promise<void> {
  try {
    await inTransaction(serverAlone, "ledger: release_usage", (sql) => sql`select platform.release_usage(${entry}::uuid)`)
  } catch (error) {
    console.error(`[platform] ledger: ${call.fn.name} not released (${error instanceof PlatformError ? error.code : error instanceof Error ? error.name : typeof error}): its worst case stays held until the sweep`)
  }
}

/**
 * Court `run`, l'appel d'une fonction décrite, inscrit au grand livre quand il sort sur la clé de l'hôte et que la
 * fonction déclare un `cost` ; sinon tel quel. La réservation se pose avant (au pire cas, `costsOf`) : si elle échoue,
 * l'appel est refusé et rien ne part. Dès que le moteur a reçu les réponses du tiers (toutes ses pages), la quantité se
 * règle sur elles (`settledQuantities` : une valeur illisible, au pire cas), même si la suite échoue (une sortie mal
 * formée) ; un échec avant (refus local, réseau, délai, refus du tiers, une page suivante refusée) supprime la
 * réservation. `answered`, celui du contexte (un travail en tâche de fond y lit sa quantité), reçoit toujours les
 * réponses.
 */
export async function ledgeredRun<T>(call: LedgerCall, args: Record<string, unknown>, answered: Answered | undefined, run: (answered: Answered | undefined) => Promise<T>): Promise<T> {
  const worst = takesHostKey(call.view) ? costsOf(call.fn, args) : null
  if (worst === null) return run(answered)
  const held: Held = { entry: randomUUID(), call, args, worst }
  await hold(held)
  const got: { answers: readonly unknown[] | null } = { answers: null }
  const relay: Answered = (answers) => {
    got.answers = answers
    answered?.(answers)
  }
  let output: T
  try {
    output = await run(relay)
  } catch (error) {
    if (got.answers === null) await release(held)
    else await settle(held, got.answers)
    throw error
  }
  await settle(held, got.answers)
  return output
}

/**
 * Le balayage : règle au pire cas (`swept`) les réservations échues de toutes les organisations, celles d'un processus
 * tombé pendant l'appel. Dans la transaction que `run` ouvre, du serveur sans personne : celle de l'exécutant des travaux
 * (`runJobs`), ou celle de `readUsage`. Rend le nombre de lignes réglées.
 */
export async function sweepUsage(sql: Tx): Promise<number> {
  const [row] = await sql<{ swept: number }[]>`select platform.sweep_usage() as swept`
  return row?.swept ?? 0
}

/** Une ligne réglée du mois : ses quantités et ses appels, par connecteur, fonction, personne, compte et unité. */
export type UsageRow = {
  connector: string
  /** Le nom déclaré de la fonction, `<connecteur>.<fonction>` : la clé de `connectorCostUnits`. */
  function: string
  /** L'identifiant de la personne qui a appelé ; `null` pour un appel sans personne, ou une personne oubliée. */
  person: string | null
  /** L'identifiant du compte qui a servi l'appel sur la clé de l'hôte. */
  account: string
  unit: string
  /** La quantité réglée au réel, dans l'unité. */
  quantity: number
  calls: number
}

/** Une réservation en cours, pas encore réglée : son pire cas, par connecteur, fonction et unité. */
export type UsageHeld = { connector: string; function: string; unit: string; quantity: number }

/** Ce que l'hôte lit du grand livre d'une organisation pour un mois. */
export type UsageReport = {
  /** `AAAA-MM`, le mois civil UTC, compté à la date de règlement. */
  month: string
  /** Les quantités réglées du mois. */
  rows: UsageRow[]
  /** Les réservations en cours, au mois en cours seulement (vide pour un autre mois). */
  held: UsageHeld[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

type ReadRow = { state: "settled" | "held"; connector: string; function: string; user_id: string | null; account_id: string | null; unit: string; quantity: number; calls: number }

/**
 * Le grand livre d'une organisation pour un mois (`AAAA-MM`, mois civil UTC, à la date de règlement), pour le serveur de
 * l'hôte, sans personne connectée : les quantités réglées (`rows`), par connecteur, fonction, personne, compte et unité,
 * et les réservations en cours (`held`, au mois en cours seulement). Le balayage passe d'abord, dans la même transaction.
 * Des quantités, jamais un prix : l'hôte applique son barème. Ni outil MCP ni route : une fonction du serveur.
 * `invalid_arguments` sur un identifiant ou un mois mal formé ; `not_found` pour une organisation inconnue.
 */
export async function readUsage(orgId: string, options: { month: string }): Promise<UsageReport> {
  if (typeof orgId !== "string" || !UUID.test(orgId)) throw new PlatformError("invalid_arguments", "orgId is the id of an organisation (a uuid).")
  const month = options?.month
  if (typeof month !== "string" || !MONTH.test(month)) throw new PlatformError("invalid_arguments", 'month is a calendar month, "YYYY-MM".')
  let read: ReadRow[]
  try {
    read = await withRunnerSession(async (sql) => {
      await sweepUsage(sql)
      return sql<ReadRow[]>`
        select state, connector, function, user_id, account_id, unit, quantity::float8 as quantity, calls::int as calls
          from platform.read_usage(${orgId}::uuid, ${`${month}-01`}::date)`
    })
  } catch (error) {
    if ((error as { code?: string }).code === "P0002") throw new PlatformError("not_found", `No organisation ${orgId}.`)
    throw fromDatabaseError(error as { code?: string }, "readUsage: read_usage")
  }
  const order = (a: { connector: string; function: string; unit: string }, b: typeof a) =>
    a.connector.localeCompare(b.connector) || a.function.localeCompare(b.function) || a.unit.localeCompare(b.unit)
  const rows = read
    .filter((row) => row.state === "settled")
    .map((row): UsageRow => ({ connector: row.connector, function: row.function, person: row.user_id, account: String(row.account_id), unit: row.unit, quantity: Number(row.quantity), calls: Number(row.calls) }))
    .sort((a, b) => order(a, b) || (a.person ?? "").localeCompare(b.person ?? "") || a.account.localeCompare(b.account))
  const held = read
    .filter((row) => row.state === "held")
    .map((row): UsageHeld => ({ connector: row.connector, function: row.function, unit: row.unit, quantity: Number(row.quantity) }))
    .sort(order)
  return { month, rows, held }
}
