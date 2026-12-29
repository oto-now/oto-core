// Les deux temps d'une fonction sensible (H86) et l'usage unique du jeton qui la confirme. Au second temps, le
// récapitulatif se recalcule : s'il montre autre chose, rien ne court et le nouveau est servi. Le jeton se prend en base
// juste avant l'exécution (`platform.confirmation_uses` : des empreintes, un état et des dates), puis son issue s'inscrit ;
// un jeton pris ne relance rien, et le refus dit ce que l'on sait de son appel. Sans ce module, un même jeton ferait partir
// deux fois le même envoi. Un appelant de confiance (`callFunction`, l'exécutant des travaux) et un hôte sans clé gardent
// `confirm: true`, sans jeton ni prise.
import { createHash } from "node:crypto"
import type { FunctionOrigin, FunctionSummary } from "./catalog/define"
import { callDigest, issueToken, tokenVerdict, warnKeyless, type ConfirmBinding } from "./confirm-token"
import { inDoubt } from "./connectors/write-doubt"
import type { PlatformDb } from "./db"
import { inTransaction, isPlatformError, PlatformError } from "./errors"

/** Ce qu'est devenu un appel confirmé : en cours, mis en file, fait, refusé avant d'agir, ou d'issue inconnue. */
export type UseState = "running" | "queued" | "done" | "refused" | "unknown"

type Use = { same: boolean; token_digest: string; state: UseState; claimed_at: Date }

/** L'accord donné par un jeton, à prendre avant d'exécuter ; `prior` : l'appel identique que le récapitulatif disait. */
export type Agreement = { token: string; call: string; prior: string | null }

/** Ce que montre un récapitulatif : son texte entier, et `served`, ce qui l'accompagne en champs (équipe, compte). */
export type Shown = { summary: FunctionSummary; text: string; served: Record<string, unknown> }

/** La décision du premier ou du second temps ; `token` : celui du récapitulatif à servir, nul sans clé ou hors de la porte MCP. */
export type Decision =
  | { confirmed: true; agreement: Agreement | null }
  | { confirmed: false; summary: FunctionSummary; text: string; token: string | null; earlier: { state: UseState; at: string } | null }

const digestOf = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex")

/** « 2026-12-28 14:02 UTC ». */
const moment = (date: Date): string => `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`

/** Ce que le récapitulatif d'un appel dit d'un appel identique déjà confirmé. */
const EARLIER: Record<Exclude<UseState, "refused">, string> = {
  running: "it may still be running",
  queued: "it was queued as a background job",
  done: "it was carried out",
  unknown: "its outcome is unknown, it MAY have been carried out: check first",
}

function earlierLine({ state, claimed_at }: Use): string {
  return `An identical call was already confirmed on ${moment(claimed_at)}: ${EARLIER[state as keyof typeof EARLIER]}. Confirm only if the user wants it done again.`
}

const CHANGED = "Nothing was run: what this call would do has changed since the summary that was confirmed. Here is the new summary."

/** Le refus d'un jeton déjà pris : ce qu'on sait de son appel, sans jamais inviter à recommencer quand on ne sait pas. */
function alreadyUsed({ state, claimed_at }: Use): PlatformError {
  const used = `this confirm_token was used on ${moment(claimed_at)}`
  const said: Record<Exclude<UseState, "refused">, string> = {
    done: `Nothing was run: ${used}, and the call was carried out. A token runs its call once. Only if the user asks for it a second time, call again without confirm to get a new summary.`,
    queued: `Nothing was run: ${used}, and the call was queued as a background job. Read that job: its id is in the first answer.`,
    running: `Nothing was run a second time: ${used}, and that call has not reported its end: it may still be running. Do not call again: wait for its answer, or check in the service.`,
    unknown: `Nothing was run a second time: ${used}, and the outcome of that call is unknown: the action MAY have been carried out. Do not call again before checking (read what this function writes), then tell the user what you found and let them decide.`,
  }
  return new PlatformError("conflict", said[state as keyof typeof said], { reason: "confirm_token_used", state, at: claimed_at.toISOString() })
}

/** L'usage de ce jeton pour cet appel, et le dernier appel identique qui a pu aboutir. */
async function readUses(db: PlatformDb, token: string | null, call: string): Promise<{ own: Use | null; prior: Use | null }> {
  const uses = await inTransaction(
    db,
    "call: read confirmation",
    (sql) => sql<Use[]>`select same, token_digest, state, claimed_at from platform.read_confirmation(${token}, ${call})`,
    "server",
  )
  return { own: uses.find((use) => use.same) ?? null, prior: uses.find((use) => !use.same) ?? null }
}

/**
 * La décision de `call` sur une fonction sensible. Hors de la porte MCP (`byToken` faux) et sans clé, `confirm: true` vaut
 * accord. Sur la porte MCP d'un hôte qui a posé sa clé, seul vaut accord le jeton d'un récapitulatif qui montrerait encore
 * la même chose ; `true`, un jeton échu, retouché, d'un autre appel, ou dont l'appel a été refusé avant d'agir, rendent un
 * récapitulatif et un jeton neufs. Lève `conflict` (`confirm_token_used`) sur un jeton pris, avant de recalculer un
 * récapitulatif que l'appel fait a pu rendre impossible. `show` compose le récapitulatif ; `reads` : il lit chez le service et
 * peut refuser l'appel, donc court aussi quand `confirm: true` vaut accord.
 */
export async function decide(
  { db, byToken, reads }: { db: PlatformDb; byToken: boolean; reads: boolean },
  confirm: boolean | string | undefined,
  binding: ConfirmBinding,
  show: () => Promise<Shown>,
): Promise<Decision> {
  const call = byToken ? callDigest(binding) : null
  if (call === null) {
    if (byToken) warnKeyless()
    if (confirm === true) {
      if (reads) await show()
      return { confirmed: true, agreement: null }
    }
    const { summary, text } = await show()
    return { confirmed: false, summary, text, token: null, earlier: null }
  }
  const given = typeof confirm === "string" ? { value: confirm, digest: digestOf(confirm) } : null
  const { own, prior } = await readUses(db, given?.digest ?? null, call)
  if (own && own.state !== "refused") throw alreadyUsed(own)
  const { summary, text, served } = await show()
  const earlier = prior ? { state: prior.state, at: prior.claimed_at.toISOString() } : null
  if (summary.settled) return { confirmed: false, summary, text, token: null, earlier: null }
  const whole = prior ? `${text}\n${earlierLine(prior)}` : text
  const shown = { text: whole, data: summary.data ?? {}, served }
  const verdict = given && !own ? tokenVerdict(given.value, call, shown) : null
  if (given && verdict === "valid") return { confirmed: true, agreement: { token: given.digest, call, prior: prior?.token_digest ?? null } }
  return { confirmed: false, summary, text: verdict === "changed" ? `${CHANGED}\n\n${whole}` : whole, token: issueToken(call, shown), earlier }
}

/** Prend le jeton, une seule fois quel que soit le nombre d'appels et de processus ; lève sans rien exécuter sinon. */
async function claim(db: PlatformDb, { token, call, prior }: Agreement): Promise<void> {
  const [row] = await inTransaction(db, "call: claim confirmation", (sql) => sql<{ claimed: boolean }[]>`select platform.claim_confirmation(${token}, ${call}, ${prior}) as claimed`, "server")
  if (row?.claimed === true) return
  const { own } = await readUses(db, token, call)
  if (own && own.state !== "refused") throw alreadyUsed(own)
  throw new PlatformError("conflict", "Nothing was run: an identical call was confirmed meanwhile. Call again without confirm: the new summary says what became of it.", { reason: "confirm_token_stale" })
}

/** Inscrit l'issue d'un jeton pris ; en panne, l'appel garde la sienne, et le jeton se lira d'issue inconnue. */
async function settle(db: PlatformDb, token: string, state: Exclude<UseState, "running">): Promise<void> {
  try {
    await inTransaction(db, "call: settle confirmation", (sql) => sql`select platform.settle_confirmation(${token}, ${state})`, "server")
  } catch (error) {
    console.error("[platform] call: the outcome of a confirmed call was not recorded", isPlatformError(error) ? error.code : error)
  }
}

/**
 * Vrai pour un refus certain : un refus nommé, sans doute sur l'écriture (`write-doubt.ts`). Une panne laisse le doute, et
 * un `upstream_error` aussi hors du moteur des connecteurs, seul à distinguer un refus du tiers d'une réponse perdue.
 */
export function refusedForSure(error: unknown, origin: FunctionOrigin): boolean {
  if (!isPlatformError(error) || error.code === "internal" || error.details?.may_be_done === true) return false
  return error.code !== "upstream_error" || origin === "connecteur"
}

/** L'échec d'un appel confirmé tel que l'assistant le lit : une panne dit que l'action a pu aboutir, jamais de réessayer. */
function doubtful(error: unknown): PlatformError {
  if (isPlatformError(error) && error.details?.may_be_done === true) return error
  if (isPlatformError(error) && error.code !== "internal") return inDoubt(error.message.replace(/\.$/, ""), error.details)
  console.error("[platform] call: a confirmed call failed, its outcome unknown", error)
  return inDoubt("The call failed after it started")
}

/**
 * Exécute `run` une seule fois pour l'accord donné : le jeton pris d'abord, son issue inscrite ensuite (`end` : ce
 * qu'est l'appel quand `run` aboutit). Sans accord par jeton, `run` tel quel.
 */
export async function runOnce<T>(deps: { db: PlatformDb; origin: FunctionOrigin }, agreement: Agreement | null, end: "done" | "queued", run: () => Promise<T>): Promise<T> {
  if (!agreement) return run()
  await claim(deps.db, agreement)
  let ran: T
  try {
    ran = await run()
  } catch (error) {
    const refused = refusedForSure(error, deps.origin)
    await settle(deps.db, agreement.token, refused ? "refused" : "unknown")
    throw refused ? error : doubtful(error)
  }
  await settle(deps.db, agreement.token, end)
  return ran
}
