// Le grand livre de la clé de l'hôte (`connecteurs-et-comptes.md` § Grand livre de la clé de l'hôte ; oto-now/oto-core#353,
// point 4 ; #70) : chaque appel d'une fonction décrite qui déclare un `cost`, servi par la clé de l'hôte (`takesHostKey`),
// est réservé au pire cas avant l'appel au tiers (`costsOf`), puis réglé sur ce que le tiers a servi, page par page
// (`RequestMeter`, `servedQuantities`) : au réel pour une page lue, au pire cas pour une réponse 2xx rejetée ensuite ou
// un envoi sans réponse (`unknown_outcome`) ; un appel que le tiers n'a pas servi (rien de parti, ou son refus à la
// première page) libère la réservation ; une réservation orpheline (le processus est tombé pendant l'appel) se règle au
// pire cas au balayage (`sweepUsage`). L'hôte lit le mois d'une organisation par `readUsage`. Des quantités,
// jamais un prix ; un appel servi par la clé du client n'y entre pas. La table et ses fonctions sont au rôle du serveur
// seul, en session sans personne (`withRunnerSession`) : la personne de l'appel est passée par le serveur, jamais lue
// d'un jeton. Sans ce module, le moteur, l'exécutant des travaux et l'hôte rediraient chacun la règle de l'inscription.
import { randomUUID } from "crypto"
import { fromDatabaseError, PlatformError } from "../errors"
import type { Identity } from "../identity"
import { withRunnerSession, type Tx } from "../sql"
import { costsOf, servedQuantities, type ConnectorCostQuantity } from "./cost"
import type { ConnectorFunctionDefinition, ConnectorView } from "./definition"
import { pageCount } from "./engine"
import { longestAnswerMs } from "./http"
import { takesHostKey } from "./host-fields"
import type { RequestMeter } from "./request-meter"

/** Ce que le grand livre lit d'un appel : qui, par quel compte et quel accès, quelle fonction, et le délai d'une requête. */
export type LedgerCall = {
  identity: Identity
  accountId: string
  /** L'accès du compte de l'appel : il sort sur la clé de l'hôte quand il déclare un champ `holder: host`. */
  view: ConnectorView
  fn: ConnectorFunctionDefinition
  /** Le délai d'une requête au tiers (celui de la fonction, sinon du connecteur). */
  timeoutMs: number
  /** Servi par la clé de l'hôte alors que le client avait son propre compte sous le niveau exigé, ou en erreur (`bypassMarked`). */
  clientKeyBypassed: boolean
}

/** Une réservation ne dure jamais plus de sept jours (`hold_usage`). */
const HOLD_MAX_SECONDS = 7 * 24 * 3600

/**
 * Ce que dure une réservation avant que le balayage la règle au pire cas : pour chaque page que l'appel peut lire, la
 * plus longue requête au tiers (`longestAnswerMs` : quatre envois sous le délai de la fonction, deux attentes d'un 429),
 * deux échanges de jeton sous le délai du connecteur (le premier, celui d'après un 401), le téléchargement d'un fichier
 * rendu, et une fenêtre du débit du compte par envoi ; plus cinq minutes (lecture des fichiers envoyés, base). Sept
 * jours au plus. Au-delà, le processus qui la tenait est tombé.
 */
export function holdSeconds(call: Pick<LedgerCall, "fn" | "timeoutMs" | "view">, args: Record<string, unknown>): number {
  const pacing = call.view.rateLimit?.intervalMs ?? 0
  const page = longestAnswerMs(call.timeoutMs) + 2 * longestAnswerMs(call.view.timeoutMs) + call.timeoutMs + 4 * pacing
  return Math.min(Math.ceil((page * pageCount(call.fn, args)) / 1000) + 300, HOLD_MAX_SECONDS)
}

/** Les quantités d'un appel en colonnes, une valeur par unité, dans l'ordre de `cost.units`. */
const columns = (quantities: readonly ConnectorCostQuantity[]) => ({ units: quantities.map((entry) => entry.unit), values: quantities.map((entry) => entry.quantity) })

/** Une réservation posée : son appel au grand livre, l'appel, ses arguments et son pire cas. */
type Held = { entry: string; call: LedgerCall; args: Record<string, unknown>; worst: readonly ConnectorCostQuantity[] }

/** Le nom d'une erreur dans un log : son code, sinon son nom ; jamais son message. */
const errorName = (error: unknown) => (error instanceof PlatformError ? error.code : error instanceof Error ? error.name : typeof error)

/** Pose la réservation ; un échec, quel qu'il soit, refuse l'appel en `internal` : ce n'est pas l'affaire de l'appelant. */
async function hold({ entry, call, args, worst }: Held): Promise<void> {
  const { units, values } = columns(worst)
  const seconds = holdSeconds(call, args)
  try {
    await withRunnerSession((sql) => sql`
      select platform.hold_usage(${entry}::uuid, ${call.identity.org.id}::uuid, ${call.identity.user.id}::uuid, ${call.accountId}::uuid,
        ${call.fn.connector}, ${call.fn.name}, ${units}::text[], ${values}::numeric[], ${seconds}::integer, ${call.clientKeyBypassed}::boolean)`)
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    console.error(`[platform] ledger: ${call.fn.name} not held (${typeof code === "string" ? code : errorName(error)}): refused, nothing sent`)
    throw new PlatformError("internal", "Internal error.")
  }
}

/** Une quantité réglée et d'où elle vient (`settled_from`). */
type Settled = ConnectorCostQuantity & { from: string }

/**
 * Règle la réservation sur `settled`. Ne lève jamais : l'appel a abouti chez le tiers, son issue ne change pas ; une
 * réservation restée en cours se règle au pire cas au balayage. Une réservation déjà réglée par le balayage (l'appel a
 * duré plus que sa réservation) ne change pas, et se dit au log.
 */
async function settle({ entry, call }: Held, settled: readonly Settled[]): Promise<void> {
  try {
    const { units, values } = columns(settled)
    const from = settled.map((one) => one.from)
    const [row] = await withRunnerSession((sql) => sql<{ settled: number }[]>`
      select platform.settle_usage(${entry}::uuid, ${units}::text[], ${values}::numeric[], ${from}::text[]) as settled`)
    if (!row?.settled) console.error(`[platform] ledger: ${call.fn.name} settled after its hold expired: the sweep settled it at its worst case`)
  } catch (error) {
    console.error(`[platform] ledger: ${call.fn.name} not settled (${errorName(error)}): its worst case stays held until the sweep`)
  }
}

/** Libère la réservation d'un appel que le tiers n'a pas servi ; ne lève jamais (le refus de l'appel prime). */
async function release({ entry, call }: Held): Promise<void> {
  try {
    await withRunnerSession((sql) => sql`select platform.release_usage(${entry}::uuid)`)
  } catch (error) {
    console.error(`[platform] ledger: ${call.fn.name} not released (${errorName(error)}): its worst case stays held until the sweep`)
  }
}

/**
 * Ce qu'un appel a reçu du tiers, page par page (`RequestMeter`) : l'issue de la dernière requête de chaque page (son
 * statut, `null` sans réponse), et les réponses des pages lues.
 */
function pageMeter() {
  const outcomes = new Map<number, number | null>()
  const read = new Map<number, unknown>()
  const meter: RequestMeter = {
    answered: (page, status) => void outcomes.set(page, status),
    read: (page, answer) => void read.set(page, answer),
  }
  /**
   * Les pages lues, et d'où vient la quantité de la page en échec quand elle compte : `worst_case`, une réponse 2xx
   * rejetée ensuite (contrôle, corps illisible ou trop gros, fichier absent) ; `unknown_outcome`, un envoi sans réponse
   * (délai, coupure). `null` : aucune requête de la page n'est partie, ou le tiers l'a refusée (hors 2xx).
   */
  const outcome = () => {
    const served = [...read.keys()].sort((a, b) => a - b).map((page) => read.get(page))
    const failing = [...outcomes.keys()].filter((page) => !read.has(page))
    const status = failing.length === 0 ? undefined : outcomes.get(Math.max(...failing))
    const failed = status === undefined ? null : status === null ? ("unknown_outcome" as const) : status >= 200 && status < 300 ? ("worst_case" as const) : null
    return { served, failed }
  }
  return { meter, outcome }
}

/**
 * Court `run`, l'appel d'une fonction décrite, inscrit au grand livre quand il sort sur la clé de l'hôte et que la
 * fonction déclare un `cost` ; sinon tel quel, sans compteur. La réservation se pose avant (au pire cas, `costsOf`) : si
 * elle échoue, l'appel est refusé (`internal`) et rien ne part. Après l'appel, le compteur du moteur (`RequestMeter`)
 * dit ce que le tiers a servi : les pages lues se règlent au réel (`settledQuantities` : une valeur illisible, au pire
 * cas), même si la suite échoue ; une page en échec compte au pire cas quand le tiers a répondu 2xx (`worst_case`) ou
 * quand l'envoi n'a rien reçu (`unknown_outcome`), pas quand rien n'est parti ou que le tiers l'a refusée. Rien de
 * servi : la réservation est libérée.
 */
export async function ledgeredRun<T>(call: LedgerCall, args: Record<string, unknown>, run: (meter: RequestMeter | undefined) => Promise<T>): Promise<T> {
  const worst = takesHostKey(call.view) ? costsOf(call.fn, args) : null
  if (worst === null) return run(undefined)
  const held: Held = { entry: randomUUID(), call, args, worst }
  await hold(held)
  const { meter, outcome } = pageMeter()
  let output: T
  try {
    output = await run(meter)
  } catch (error) {
    await settleServed(held, outcome())
    throw error
  }
  await settleServed(held, outcome(), true)
  return output
}

/**
 * Règle un appel sur ce que le tiers a servi (`servedQuantities`), ou le libère si rien ne compte. Un appel réussi
 * dont le compteur n'a lu aucune page se règle au pire cas, jamais libéré.
 */
async function settleServed(held: Held, { served, failed }: { served: unknown[]; failed: "worst_case" | "unknown_outcome" | null }, succeeded = false): Promise<void> {
  let settled: Settled[] | null
  try {
    settled = servedQuantities(held.call.fn, held.args, served, failed)
  } catch (error) {
    console.error(`[platform] ledger: ${held.call.fn.name} quantity not computed (${errorName(error)}): settled at its worst case`)
    settled = held.worst.map((one) => ({ ...one, from: "worst_case" }))
  }
  if (settled === null && succeeded) {
    console.error(`[platform] ledger: ${held.call.fn.name} served without its answers: settled at its worst case`)
    settled = held.worst.map((one) => ({ ...one, from: "worst_case" }))
  }
  if (settled === null) return release(held)
  if (failed === "unknown_outcome") console.error(`[platform] ledger: ${held.call.fn.name} sent without an answer: settled at its worst case`)
  return settle(held, settled)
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

/**
 * Une ligne réglée du mois : ses quantités et ses appels, par connecteur, fonction, personne, compte, clé du client
 * contournée ou non, et unité.
 */
export type UsageRow = {
  connector: string
  /** Le nom déclaré de la fonction, `<connecteur>.<fonction>` : la clé de `connectorCostUnits`. */
  function: string
  /** L'identifiant de la personne qui a appelé ; `null` pour un appel sans personne, ou une personne oubliée. */
  person: string | null
  /** L'identifiant du compte qui a servi l'appel sur la clé de l'hôte. */
  account: string
  /**
   * Des appels servis par la clé de l'hôte alors que l'organisation avait son propre compte du connecteur, sous le niveau
   * qu'exige la fonction pour la personne ou en erreur : une ligne à part de celle des autres appels de la même clé.
   */
  clientKeyBypassed: boolean
  unit: string
  /** La quantité réglée au réel, dans l'unité. */
  quantity: number
  calls: number
}

/** Une réservation en cours, pas encore réglée : son pire cas, par connecteur, fonction, clé du client contournée ou non, et unité. */
export type UsageHeld = { connector: string; function: string; clientKeyBypassed: boolean; unit: string; quantity: number }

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

type ReadRow = { state: "settled" | "held"; connector: string; function: string; user_id: string | null; account_id: string | null; client_key_bypassed: boolean; unit: string; quantity: number; calls: number }

/**
 * Le grand livre d'une organisation pour un mois (`AAAA-MM`, mois civil UTC, à la date de règlement), pour le serveur de
 * l'hôte, sans personne connectée : les quantités réglées (`rows`), par connecteur, fonction, personne, compte, clé du
 * client contournée ou non (`clientKeyBypassed`) et unité, et les réservations en cours (`held`, au mois en cours
 * seulement). Le balayage passe d'abord, dans la même transaction.
 * Des quantités, jamais un prix : l'hôte applique son barème. Elle n'est câblée à aucune route ni à aucun outil : c'est à
 * l'hôte d'autoriser qui l'appelle (par exemple, les seuls administrateurs de l'organisation concernée).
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
        select state, connector, function, user_id, account_id, client_key_bypassed, unit, quantity::float8 as quantity, calls::int as calls
          from platform.read_usage(${orgId}::uuid, ${`${month}-01`}::date)`
    })
  } catch (error) {
    if ((error as { code?: string }).code === "P0002") throw new PlatformError("not_found", `No organisation ${orgId}.`)
    throw fromDatabaseError(error as { code?: string }, "readUsage: read_usage")
  }
  const order = (a: { connector: string; function: string; unit: string; clientKeyBypassed: boolean }, b: typeof a) =>
    a.connector.localeCompare(b.connector) || a.function.localeCompare(b.function) || a.unit.localeCompare(b.unit) || Number(a.clientKeyBypassed) - Number(b.clientKeyBypassed)
  const rows = read
    .filter((row) => row.state === "settled")
    .map((row): UsageRow => ({
      connector: row.connector,
      function: row.function,
      person: row.user_id,
      account: String(row.account_id),
      clientKeyBypassed: row.client_key_bypassed,
      unit: row.unit,
      quantity: Number(row.quantity),
      calls: Number(row.calls),
    }))
    .sort((a, b) => order(a, b) || (a.person ?? "").localeCompare(b.person ?? "") || a.account.localeCompare(b.account))
  const held = read
    .filter((row) => row.state === "held")
    .map((row): UsageHeld => ({ connector: row.connector, function: row.function, clientKeyBypassed: row.client_key_bypassed, unit: row.unit, quantity: Number(row.quantity) }))
    .sort(order)
  return { month, rows, held }
}
