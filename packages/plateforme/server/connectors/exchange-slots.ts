// Les places des échanges de jeton d'un processus (`connecteurs-et-comptes.md` § Comptes à plusieurs champs et
// réglages, « Exécution ») : un échange tient une connexion du pool pendant sa demande au tiers (`token-store.ts`) ; au
// plus `EXCHANGES_AT_ONCE` à la fois, en mémoire, avant de prendre une connexion, dont une par compte et une par
// organisation pour ses connecteurs privés, qui laissent toujours une place aux connecteurs de l'instance. Une place rendue
// va à l'organisation servie il y a le plus longtemps. Sans ce module, un fournisseur muet tiendrait autant de connexions que
// de comptes qui s'échangent, et le pool entier (5) attendrait avec lui.
import { PlatformError } from "../errors"

/** Les échanges de jeton qu'un processus tient à la fois : deux connexions du pool au plus, trois restent aux autres. */
export const EXCHANGES_AT_ONCE = 2

/** De qui est un échange : son compte, et pour un connecteur privé son organisation (`null` : un connecteur de l'instance). */
export type ExchangeOwner = { accountId: string; privateOrgId: string | null }

/** Ce que rend un échange qui trouve son compte déjà en échange dans un autre processus : il rend sa place et réessaie. */
export const HELD_ELSEWHERE = Symbol("held elsewhere")

/** Ce qu'attend, sans place ni connexion, un échange dont un autre processus tient le compte, avant de réessayer. */
const RETRY_MS = 250

/** Pourquoi un échange attend : son compte est déjà en échange, son organisation a déjà sa place, ou le processus n'en a plus. */
type Wait = "account" | "organisation" | "process"

const running: ExchangeOwner[] = []
/** Les échanges qui attendent une place, dans l'ordre d'arrivée ; `giveBack` choisit lequel la reçoit. */
const waiting: { owner: ExchangeOwner; give: () => void }[] = []
/** Les échanges qui attendent de réessayer, leur compte tenu par un autre processus. */
let retrying = 0
/**
 * Le rang de la dernière place prise par chaque organisation pour ses connecteurs privés, `null` pour ceux de l'instance :
 * oublié dès que plus rien ne court ni n'attend.
 */
const lastServed = new Map<string | null, number>()
let served = 0

/** Ce qui sépare un échange d'une place, `null` s'il peut la prendre. */
function waitOf({ accountId, privateOrgId }: ExchangeOwner): Wait | null {
  if (running.some((other) => other.accountId === accountId)) return "account"
  if (privateOrgId !== null && running.some((other) => other.privateOrgId === privateOrgId)) return "organisation"
  if (privateOrgId !== null && running.filter((other) => other.privateOrgId !== null).length >= EXCHANGES_AT_ONCE - 1) return "process"
  return running.length >= EXCHANGES_AT_ONCE ? "process" : null
}

/** Prend une place, et note que son organisation vient d'être servie. */
function take(owner: ExchangeOwner): void {
  running.push(owner)
  lastServed.set(owner.privateOrgId, ++served)
}

/** Rend une place, puis sert chaque échange que rien ne retient plus : l'organisation servie il y a le plus longtemps d'abord, puis l'ordre d'arrivée. */
function giveBack(owner: ExchangeOwner): void {
  running.splice(running.indexOf(owner), 1)
  const rankOf = ({ owner: { privateOrgId } }: (typeof waiting)[number]) => lastServed.get(privateOrgId) ?? 0
  for (const next of waiting.toSorted((one, other) => rankOf(one) - rankOf(other))) {
    if (waitOf(next.owner) !== null) continue
    waiting.splice(waiting.indexOf(next), 1)
    take(next.owner)
    next.give()
  }
  if (running.length + waiting.length + retrying === 0) lastServed.clear()
}

/** Le refus d'un échange resté sans place, à rejouer, selon ce qu'il attendait. */
function refusalOf(wait: Wait, { accountId }: ExchangeOwner, withinMs: number): PlatformError {
  console.error(`[platform] connectors: token exchange of account ${accountId} not started within ${withinMs} ms (waiting for its ${wait})`)
  if (wait === "account") return new PlatformError("upstream_error", "Another call is still renewing the token of this account. Retry later.")
  if (wait === "organisation") return new PlatformError("upstream_error", "Another token renewal of your organisation is still running. Retry in a few seconds.")
  return new PlatformError("upstream_error", "Too many token renewals are running on this server right now. Retry in a few seconds.")
}

/** Une place prise tout de suite, ou dès que rien n'en sépare plus l'échange, au plus tard à `until` ; `withinMs` : la borne dite au journal. */
function takePlace(owner: ExchangeOwner, until: number, withinMs: number): Promise<void> {
  if (waitOf(owner) === null) {
    take(owner)
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    const asked = {
      owner,
      give: () => {
        clearTimeout(timer)
        resolve()
      },
    }
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(asked), 1)
      reject(refusalOf(waitOf(owner) ?? "process", owner, withinMs))
    }, Math.max(until - Date.now(), 0))
    waiting.push(asked)
  })
}

/** Attend `RETRY_MS` sans rien tenir, avant de redemander une place. */
async function waitToRetry(): Promise<void> {
  retrying++
  await new Promise((done) => setTimeout(done, RETRY_MS))
  retrying--
}

/**
 * `run` sur une place parmi les échanges du processus (`EXCHANGES_AT_ONCE`), une seule par compte et une seule par
 * organisation pour ses connecteurs privés, qui n'occupent jamais toutes les places à eux tous. L'attente dure au plus
 * `withinMs` en tout (la borne d'un échange, `exchangeBoundMs`), puis se refuse (`upstream_error`, à rejouer) sans rien avoir pris. Un compte en échange dans un autre
 * processus (`run` rend `HELD_ELSEWHERE`) ne garde aucune place : elle se rend, puis se redemande. La place se rend quoi
 * qu'il arrive à `run`, succès, refus ou panne.
 */
export async function withExchangePlace<T>(asked: ExchangeOwner, withinMs: number, run: () => Promise<T | typeof HELD_ELSEWHERE>): Promise<T> {
  // Un objet par demande : la place rendue est la sienne, jamais celle d'une autre du même compte.
  const owner = { ...asked }
  const until = Date.now() + withinMs
  for (;;) {
    await takePlace(owner, until, withinMs)
    try {
      const done = await run()
      if (done !== HELD_ELSEWHERE) return done
    } finally {
      giveBack(owner)
    }
    if (Date.now() + RETRY_MS > until) throw refusalOf("account", owner, withinMs)
    await waitToRetry()
  }
}

/** Les places prises et les échanges qui en attendent une, pour les tests. */
export const exchangePlaces = () => ({ taken: running.length, waiting: waiting.length + retrying })
