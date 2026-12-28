// Ce que le processus retient des connexions d'un compte `session_login` (`session-login.ts`), en mémoire et sans rien écrire :
// leur nombre dans la minute, la pause après un échec qui ne met pas le mot de passe en cause, et un refus dont la marque n'a
// pas pu être écrite en base. Rien ne part tant que l'un des trois l'arrête. La version du secret lie la pause et le refus au mot
// de passe essayé : une saisie les lève. Sans ce module, un service en panne recevrait une connexion à chaque appel.
import type { AccountMark } from "../../schemas"
import { PlatformError } from "../errors"

/** Les connexions au plus par compte et par minute, dans le processus, échecs compris. */
export const SIGN_INS_PER_MINUTE = 3
const MINUTE_MS = 60_000
/** La plus longue pause après des échecs qui se suivent : elle double depuis une minute. */
export const SIGN_IN_PAUSE_MAX_MS = 60 * MINUTE_MS

/** Un compte et la version de son secret, lue sous le verrou des échanges. */
export type SignInSubject = { accountId: string; version: string | null }

const recent = new Map<string, number[]>()
const pauses = new Map<string, { version: string | null; failures: number; until: number }>()
const refusals = new Map<string, { version: string | null; mark: AccountMark }>()

/** Oublie ce qui ne sert plus : les connexions de plus d'une minute, et une pause finie depuis plus d'une heure. */
function forgetOld(now: number): void {
  for (const [id, dates] of recent) if (dates.every((at) => at <= now - MINUTE_MS)) recent.delete(id)
  for (const [id, { until }] of pauses) if (until <= now - SIGN_IN_PAUSE_MAX_MS) pauses.delete(id)
}

/** Compte une connexion du compte, ou la refuse, rien n'étant envoyé : en pause, ou au-delà de `SIGN_INS_PER_MINUTE`. */
export function countSignIn({ accountId, version }: SignInSubject, label: string): void {
  const now = Date.now()
  forgetOld(now)
  const pause = pauses.get(accountId)
  if (pause && pause.version === version && pause.until > now) {
    const minutes = Math.ceil((pause.until - now) / MINUTE_MS)
    throw new PlatformError("rate_limited", `The last sign-in to ${label} for this account failed: nothing was sent. The password is not in question. Retry in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`)
  }
  const dates = (recent.get(accountId) ?? []).filter((at) => at > now - MINUTE_MS)
  if (dates.length >= SIGN_INS_PER_MINUTE) throw new PlatformError("rate_limited", `Too many sign-ins to ${label} for this account in one minute: nothing was sent. Retry in a minute.`)
  recent.set(accountId, [...dates, now])
}

/** Après un échec qui ne dit pas le mot de passe faux : une minute de pause, puis le double à chaque échec qui suit, une heure au plus. */
export function pauseSignIns({ accountId, version }: SignInSubject): void {
  const before = pauses.get(accountId)
  const failures = before?.version === version ? before.failures + 1 : 1
  pauses.set(accountId, { version, failures, until: Date.now() + Math.min(MINUTE_MS * 2 ** (failures - 1), SIGN_IN_PAUSE_MAX_MS) })
}

/** Une connexion a réussi : plus de pause. */
export function endPause(accountId: string): void {
  pauses.delete(accountId)
}

/** Retient un mot de passe refusé avant d'écrire sa marque : si l'écriture échoue, il ne repart pas de ce processus. */
export function rememberRefusal({ accountId, version }: SignInSubject): void {
  refusals.set(accountId, { version, mark: { reason: "credential_rejected", at: new Date().toISOString() } })
}

/** Le refus retenu pour ce mot de passe, `null` s'il n'y en a pas ou s'il a été ressaisi. */
export function rememberedRefusal({ accountId, version }: SignInSubject): AccountMark | null {
  const kept = refusals.get(accountId)
  return kept && kept.version === version ? kept.mark : null
}

/** La marque est en base, ou le secret a changé : la mémoire ne sert plus. */
export function forgetRefusal(accountId: string): void {
  refusals.delete(accountId)
}
