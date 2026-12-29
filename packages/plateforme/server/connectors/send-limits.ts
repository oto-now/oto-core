// Les plafonds d'envoi d'un compte hébergé, à l'appel (`connecteurs-et-comptes.md` § Plafonds d'envoi) : une fonction qui
// déclare `send` se juge avant de demander l'accord (`refuseSend`), puis prend sa place juste avant de partir
// (`limitedSend`), sous un verrou en base, et inscrit son issue. Un envoi dont l'issue est inconnue garde sa place ; un
// refus certain la rend. Une organisation qui pseudonymise n'envoie pas, avec plafonds (`send`) ou sans (`sends: true`) :
// l'accord porterait sur un destinataire masqué.
// Sans ce module, rien ne bornerait ce qu'un assistant envoie au nom d'une personne.
import { randomUUID } from "node:crypto"
import { refusedForSure } from "../confirm-use"
import type { FunctionContext } from "../catalog/define"
import { inTransaction, isPlatformError, PlatformError } from "../errors"
import { pseudonymizerFor } from "../pseudonym/service"
import type { Tx } from "../sql"
import type { ConnectorDefinition, ConnectorFunctionDefinition, ConnectorSend, ConnectorSendLimit } from "./definition"
import { internationalNumber } from "./phone-number"
import { valueAt } from "./value-at"
import { encryptSendText, sendDigests } from "./vault"

/** Un appel d'une fonction décrite : qui, par quel compte (`context`), la fonction et ses arguments admis. */
export type SendCall = { context: FunctionContext; connector: ConnectorDefinition; fn: ConnectorFunctionDefinition; args: Record<string, unknown> }

/** Au-delà, ce n'est pas un identifiant : rien ne s'en garde. */
const MESSAGE_ID_MAX = 500

type SendState = "sent" | "refused" | "uncertain"

/** Un envoi prêt à juger : sa sorte et ses plafonds, son compte (`lent` : celui d'une autre personne), son destinataire (`null` : la fonction n'en nomme pas). */
type Send = { send: ConnectorSend; limit: ConnectorSendLimit; intervalMs: number; accountId: string; lent: boolean; target: string | null }

/** Ce que la base rend d'un plafond atteint. */
type Wall = { refusal: "closed" | "after_link" | "per_day" | "per_target" | "interval"; retry_at: Date | null }

/** L'appel passe par le compte personnel d'une autre personne, qui le lui a partagé. */
const isLent = ({ account, identity }: FunctionContext): boolean => account?.owner.kind === "user" && account.owner.userId !== identity.user.id

/**
 * Sur le compte d'une autre personne, ce que dit le récapitulatif avant l'accord : elle lit cet envoi dans sa liste
 * (`sends.ts`). `null` : la fonction n'envoie pas, ou le compte est à l'appelant.
 */
export function holderReadsLine({ context, fn }: SendCall): string | null {
  const name = context.account?.ownerName
  return fn.send && isLent(context) && name !== undefined ? `This account belongs to ${name}, who can see what you send with it.` : null
}

function sendOf({ context, connector, fn, args }: SendCall): Send | null {
  const { send } = fn
  if (!send) return null
  const limit = connector.sendLimits?.kinds[send.kind]
  const target = send.target === undefined ? null : args[send.target]
  if (!limit || !context.account || (target !== null && typeof target !== "string")) {
    console.error(`[platform] call: ${fn.name} sends without its limit, its account or its target`)
    throw new PlatformError("internal", "Internal error.")
  }
  return { send, limit, intervalMs: connector.sendLimits?.intervalMs ?? 0, accountId: context.account.id, lent: isLent(context), target: target?.trim() ?? null }
}

/** Refuse l'envoi d'une organisation qui pseudonymise ; une porte en panne lève aussi, et rien ne part. */
async function refusePseudonymized({ context, connector }: SendCall): Promise<void> {
  if ((await pseudonymizerFor(context.db, context.identity.org.id)) === null) return
  throw new PlatformError(
    "forbidden",
    `Nothing was sent: ${context.identity.org.name} replaces people's names and numbers with tokens in this conversation, so the real recipient cannot be shown here for approval. Tell the user to send this message from ${connector.label} itself.`,
    { reason: "pseudonymized_recipient" },
  )
}

/** « 24 hours », « 20 seconds ». */
function duration(ms: number): string {
  const [unit, size] = ms % 3_600_000 === 0 ? ["hour", 3_600_000] : ms % 60_000 === 0 ? ["minute", 60_000] : ["second", 1_000]
  const count = ms / Number(size)
  return `${count} ${unit}${count === 1 ? "" : "s"}`
}

/** « 2026-12-30 14:02:31 UTC », à la seconde suivante : rappeler à cette heure passe. */
const moment = (date: Date): string => `${new Date(Math.ceil(date.getTime() / 1000) * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC`

/**
 * Le refus d'un plafond : lequel, et l'heure de reprise. Sur le compte d'une autre personne, un plafond du jour se dit commun
 * à qui s'en sert, sans dire qui a envoyé ni combien.
 */
function limitRefusal({ send, limit, intervalMs, lent }: Send, { refusal, retry_at }: Wall): PlatformError {
  const kind = `« ${send.kind.replaceAll("_", " ")} »`
  const said: Record<Wall["refusal"], string> = {
    closed: `${kind} sends are closed on this application`,
    after_link: `${kind} sends open ${duration(limit.afterLinkMs ?? 0)} after this account is connected or reconnected`,
    per_day: lent ? "this account has reached its daily sending limit, which is shared by everyone who uses it" : `this account has reached its limit of ${limit.perDay} ${kind} sends in 24 hours`,
    per_target: lent
      ? "this account has reached its daily sending limit to this recipient, which is shared by everyone who uses it"
      : `this account has reached its limit of ${limit.perTargetPerDay} ${kind} sends to the same recipient in 24 hours`,
    interval: `this account waits ${duration(intervalMs)} between two sends`,
  }
  const again = retry_at ? `The next one can go from ${moment(retry_at)}: call again then, not before.` : "Do not call again: tell the user."
  return new PlatformError("rate_limited", `Nothing was sent: ${said[refusal]}. ${again}`, { reason: "send_limit", limit: refusal, ...(retry_at ? { retry_at: retry_at.toISOString() } : {}) })
}

/**
 * Ce qui fait l'empreinte d'un destinataire, propre au connecteur : un numéro écrit avec son indicatif compte pour un, quelle
 * qu'en soit l'écriture ; tout autre identifiant, tel quel. Sans destinataire, le connecteur seul, qu'aucun destinataire ne donne.
 */
function recipient(connector: string, target: string | null): string {
  if (target === null) return connector
  const number = internationalNumber(target)
  return `${connector}/${number === null ? target : `+${number}`}`
}

/**
 * Juge les plafonds, et réserve l'envoi sous `id` s'il est donné ; lève le refus d'un plafond atteint. La base relit le droit
 * de l'appelant sur le compte ; celui d'un connecteur `accountsNeverShared` n'y sert qu'à la personne qui le tient.
 */
async function judged(sql: Tx, call: SendCall, send: Send, id: string | null): Promise<void> {
  const { limit, accountId } = send
  const digests = sendDigests(recipient(call.fn.connector, send.target))
  const [wall] = await sql<Wall[]>`
    select refusal, retry_at from platform.reserve_send(${id}::uuid, ${accountId}::uuid, ${call.fn.name}, ${send.send.kind}, ${digests}::text[],
      ${send.intervalMs}::bigint, ${limit.afterLinkMs ?? 0}::bigint, ${limit.perDay}::integer, ${limit.perTargetPerDay ?? null}::integer,
      ${call.connector.accountsNeverShared !== true}::boolean)`
  if (wall) throw limitRefusal(send, wall)
  // Le destinataire, chiffré, dans la transaction qui réserve : la liste de la personne (`sends.ts`) le montre, envoi incertain compris.
  if (id !== null && send.target !== null) await sql`select platform.note_send(${id}::uuid, ${encryptSendText(id, "target_ciphertext", send.target)}, null)`
}

/** Avant l'accord : refuse un envoi que l'organisation ou les plafonds arrêteraient. Rien pour une fonction qui n'envoie pas. */
export async function refuseSend(call: SendCall): Promise<void> {
  const send = sendOf(call)
  if (send || call.fn.sends) await refusePseudonymized(call)
  if (!send) return
  await inTransaction(call.context.db, "send: judge limits", (sql) => judged(sql, call, send, null), "server")
}

/** L'identifiant du message que donne la réponse, au chemin déclaré ; `null` : aucun. */
function messageIdOf(send: ConnectorSend, answer: unknown): string | null {
  const value = send.messageId === undefined ? undefined : valueAt(answer, send.messageId)
  const text = typeof value === "string" || typeof value === "number" ? String(value).trim() : ""
  return text === "" || text.length > MESSAGE_ID_MAX ? null : text
}

/** Inscrit l'issue, et l'identifiant du message ; en panne, l'appel garde la sienne, et l'envoi reste d'issue inconnue : il compte. */
async function settle(call: SendCall, id: string, state: SendState, messageId: string | null): Promise<void> {
  try {
    await inTransaction(
      call.context.db,
      "send: settle",
      async (sql) => {
        await sql`select platform.settle_send(${id}::uuid, ${state})`
        if (messageId !== null) await sql`select platform.note_send(${id}::uuid, null, ${encryptSendText(id, "message_ciphertext", messageId)})`
      },
      "server",
    )
  } catch (error) {
    console.error(`[platform] send: the outcome of ${call.fn.name} was not recorded`, isPlatformError(error) ? error.code : error)
  }
}

/**
 * Court `run` à sa place sous les plafonds, prise avant et inscrite après ; tel quel pour une fonction sans `send`,
 * une fois l'organisation jugée si elle envoie (`sends: true`).
 * `run` reçoit de quoi rendre la réponse du tiers (`DescribedCall.answered`), où se lit l'identifiant du message.
 */
export async function limitedSend<T>(call: SendCall, run: (answered?: (answers: readonly unknown[]) => void) => Promise<T>): Promise<T> {
  const send = sendOf(call)
  if (send || call.fn.sends) await refusePseudonymized(call)
  if (!send) return run()
  const id = randomUUID()
  await inTransaction(call.context.db, "send: reserve", (sql) => judged(sql, call, send, id), "server")
  let messageId: string | null = null
  let output: T
  try {
    output = await run(([answer]) => {
      messageId = messageIdOf(send.send, answer)
    })
  } catch (error) {
    await settle(call, id, refusedForSure(error, "connecteur") ? "refused" : "uncertain", messageId)
    throw error
  }
  await settle(call, id, "sent", messageId)
  return output
}
