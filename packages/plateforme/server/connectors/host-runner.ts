// Le code de l'hôte derrière un connecteur décrit (`host_session`, `connecteurs-et-comptes.md` § Connecteur couru par l'hôte) :
// un service qui ne se lit pas par une requête HTTP par appel (un WebSocket, plusieurs lectures pour une réponse) garde tout ce
// que le paquet tient d'un connecteur (coffre, droits, accord, marque, journal), et l'hôte n'écrit que l'ouverture de la session
// et la lecture. Le paquet lui donne l'identifiant et le mot de passe pour la seule connexion, puis la session qu'elle a rendue ;
// une erreur de ce code n'est jamais citée, ni rendue ni journalisée : elle pourrait porter le mot de passe. Sans ce module, un tel
// service s'écrirait à part, avec son propre rangement de secrets.
import { CatalogRegistrationError } from "../catalog/registration-error"
import { PlatformError } from "../errors"
import { isJsonObject } from "../json"
import { accessesOf } from "./definition-accesses"
import type { ConnectorDefinition, ConnectorFunctionDefinition, ConnectorView } from "./definition"

/** La sorte d'authentification, telle que la déclaration la nomme. */
export const HOST_SESSION = "host_session"

/** La session la plus longue qui se range, en caractères. */
export const HOST_SESSION_MAX = 16_384
/** Une session : ASCII visible, sans espace. */
const SESSION_TEXT = /^[!-~]+$/

/** Le code de l'hôte pour un connecteur `host_session`, des lectures seulement. */
export type ConnectorRunner = {
  /**
   * Ouvre une session avec les deux champs du compte, chacun sous son nom. Rend la session (ASCII visible, sans espace, 16 384
   * caractères au plus), que le paquet range chiffrée, et sa durée en secondes, tenue de 5 minutes à une heure ; `refused` :
   * le service refuse l'identifiant ou le mot de passe, et lui seul (le compte est marqué, rien ne repart avant une nouvelle
   * saisie). Toute autre panne lève. `signal` : le délai d'un échange, 12 s au plus, quel que soit celui des fonctions.
   */
  readonly signIn: (account: { readonly fields: Readonly<Record<string, string>>; readonly signal: AbortSignal }) => Promise<{ readonly session: string; readonly expiresIn: number } | "refused">
  /**
   * Court une fonction (son nom déclaré, ses arguments déjà contrôlés) et rend sa réponse JSON ; `session_closed` : le service
   * n'accepte plus la session, une neuve est ouverte et la lecture rejouée une fois. Un refus à dire à l'assistant est un
   * `PlatformError` ; toute autre erreur devient `upstream_error`, sans son texte. `signal` : le délai de la fonction.
   */
  readonly run: (call: { readonly function: string; readonly args: Readonly<Record<string, unknown>>; readonly session: string; readonly signal: AbortSignal }) => Promise<{ readonly answer: unknown } | "session_closed">
}

/** Les codes de l'hôte, contrôlés : un par connecteur `host_session` déclaré, ses deux fonctions présentes, et aucun de trop. */
export function checkedRunners(definitions: readonly ConnectorDefinition[], given: Readonly<Record<string, ConnectorRunner>> | undefined): Map<string, ConnectorRunner> {
  const runners = new Map<string, ConnectorRunner>()
  for (const [name, runner] of Object.entries(given ?? {})) {
    const definition = definitions.find((candidate) => candidate.name === name)
    if (!accessesOf(definition).some((access) => access.auth?.kind === HOST_SESSION)) throw new CatalogRegistrationError(`Runner for ${name}: no ${HOST_SESSION} connector of this name is declared.`)
    if (!isJsonObject(runner) || typeof runner.signIn !== "function" || typeof runner.run !== "function") throw new CatalogRegistrationError(`Runner for ${name} needs signIn and run.`)
    runners.set(name, runner)
  }
  return runners
}

const empty = (value: unknown): boolean => isJsonObject(value) && Object.keys(value).length === 0

/**
 * Le problème d'une fonction courue par l'hôte : une lecture, à la requête vide (`GET /`, rien de placé : aucune n'est
 * envoyée par le paquet), sans rien de ce que le moteur tirerait d'une réponse HTTP (fichier, page suivante, coût, tâche de
 * fond). `null` : aucun.
 */
export function runnerFunctionProblem(definition: ConnectorView, fn: ConnectorFunctionDefinition): string | null {
  if (definition.auth.kind !== HOST_SESSION) return null
  const head = `${fn.name}: a function run by the host (${HOST_SESSION})`
  if (fn.class !== "read") return `${head} only reads.`
  const { method, path, pathParams, query, body, headers, ...others } = fn.request
  const placed = pathParams.length > 0 || !empty(query) || !empty(body) || !empty(headers) || Object.values(others).some((value) => value !== undefined)
  if (method !== "GET" || path !== "/" || placed) return `${head} sends no request of the package: declare GET / and place nothing.`
  const unserved = (["pagination", "cost", "async", "background", "errors"] as const).find((key) => (fn as Record<string, unknown>)[key] !== undefined)
  if (unserved) return `${head} takes no ${unserved}.`
  return fn.output?.file ? `${head} returns no file.` : null
}

/** Une panne du code de l'hôte : un refus nommé passe tel quel ; le reste ne garde que le nom de l'erreur, au log seul. */
function failed(label: string, step: "sign-in" | "read", error: unknown, signal: AbortSignal): PlatformError {
  if (signal.aborted) return new PlatformError("upstream_error", `${label} did not answer in time. Retry later.`, { reason: "timeout" })
  // Seule une connexion refusée marque un compte : ce code ne le marque pas par une erreur.
  if (error instanceof PlatformError && error.code !== "credential_rejected" && error.code !== "quota_exhausted") return error
  console.error(`[platform] connector ${label}: ${step} by the host failed (${error instanceof Error ? error.name : typeof error})`)
  return new PlatformError("upstream_error", `${label} could not be read${step === "sign-in" ? ": the sign-in failed, the password is not in question" : ""}. Retry later.`)
}

/** Court `work` sous un délai que l'hôte ne peut pas dépasser, qu'il écoute ou non `signal`. */
async function within<T>(label: string, step: "sign-in" | "read", timeoutMs: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error("timeout"))
    }, timeoutMs)
  })
  try {
    return await Promise.race([Promise.resolve().then(() => work(controller.signal)), late])
  } catch (error) {
    throw failed(label, step, error, controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

/** La connexion par le code de l'hôte : la session rendue et sa durée, ou `refused`. */
export async function openedByHost(runner: ConnectorRunner, label: string, fields: Readonly<Record<string, string>>, timeoutMs: number): Promise<{ session: string; expiresIn: number } | "refused"> {
  const opened = await within(label, "sign-in", timeoutMs, (signal) => runner.signIn({ fields, signal }))
  if (opened === "refused") return opened
  if (typeof opened?.session === "string" && opened.session.length <= HOST_SESSION_MAX && SESSION_TEXT.test(opened.session)) return { session: opened.session, expiresIn: opened.expiresIn }
  console.error(`[platform] connector ${label}: the sign-in of the host returned no usable session`)
  throw new PlatformError("upstream_error", `${label} did not open a session: the password is not in question. Retry later.`)
}

/**
 * La réponse d'une fonction courue par l'hôte. `session` rend la session du compte ; `reopened`, une neuve, ou `null` si la
 * dernière vient d'être ouverte : fermée encore, `upstream_error`, sans troisième essai.
 */
export async function answerOfHost(
  { runner, label, timeoutMs }: { runner: ConnectorRunner; label: string; timeoutMs: number },
  fn: ConnectorFunctionDefinition,
  args: Record<string, unknown>,
  { session, reopened }: { session: () => Promise<string>; reopened: () => Promise<string | null> },
): Promise<unknown> {
  const once = (opened: string) => within(label, "read", timeoutMs, (signal) => runner.run({ function: fn.name, args, session: opened, signal }))
  let outcome = await once(await session())
  if (outcome === "session_closed") {
    const fresh = await reopened()
    outcome = fresh === null ? outcome : await once(fresh)
  }
  if (outcome !== "session_closed") return outcome.answer
  throw new PlatformError("upstream_error", `${label} closed the session of this account just after it was opened. Retry later.`)
}
