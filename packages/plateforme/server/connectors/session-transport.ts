// La session fermée d'un connecteur `session_login` (`session-login.ts`) lue dans les réponses d'une page de l'appel : un 401,
// une page HTML à la place du document attendu, ou le signe déclaré (`closed`). Rendue au client HTTP comme un 401, pour que la
// reconnexion et le rejeu soient ceux d'un jeton refusé (`http.ts`, `answered`) : une fois, et pour une lecture seulement. Aussi la
// dernière garde du cookie : une requête qui sort de l'adresse qui l'a donné ne part pas. Sans ce module, une page de connexion
// sous un 200 se lirait comme un document.
import { readBounded } from "../bounded-read"
import { PlatformError } from "../errors"
import { lostAnswer, type ConnectorApi, type Fetch, type Resign } from "./http"
import type { SessionAuth } from "./session-login"
import { withDoubt } from "./write-doubt"

/** Une réponse JSON plus longue ne peut pas être le signe d'une session fermée : elle n'est pas lue deux fois. */
const SIGN_MAX_BYTES = 64 * 1024

const mediaType = (answer: Response) => (answer.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase()

/** Refuse une requête hors de l'adresse du connecteur : même origine, et un chemin sous le sien, tel que le lit le parseur d'adresses. */
function requireUnder(api: ConnectorApi, url: string): void {
  const [target, base] = [new URL(url), new URL(api.baseUrl)]
  const root = base.pathname.replace(/\/+$/, "")
  if (target.origin === base.origin && target.pathname.startsWith(`${root}/`)) return
  console.error(`[platform] connector ${api.label}: a request leaves the address of its session, nothing sent`)
  throw new PlatformError("invalid_arguments", `This call would leave the address of the ${api.label} session: nothing was sent.`)
}

/** Vrai si une réponse 2xx porte le signe déclaré d'une session fermée ; lue sur une copie, la réponse reste entière. */
async function saysClosed(answer: Response, closed: NonNullable<SessionAuth["closed"]>): Promise<boolean> {
  const copy = mediaType(answer) === "application/json" ? answer.clone().body : null
  const bytes = copy && (await readBounded(copy, SIGN_MAX_BYTES, () => null))
  if (!bytes) return false
  try {
    return closed(JSON.parse(new TextDecoder().decode(bytes)))
  } catch {
    // Un corps illisible n'est pas le signe : sa lecture ordinaire le refusera.
    return false
  }
}

/** Ce que surveille une page : l'API de l'appel, son transport, sa signature de neuf, et si elle attend un document (`output.file`, `from: body`). */
export type SessionWatch = { api: ConnectorApi; auth: SessionAuth; document: boolean; fetcher: Fetch; resign: Resign }

/**
 * Le transport et la signature de neuf d'une page de l'appel. La première réponse d'une session fermée devient un 401 ; la
 * reconnexion est bornée par `resign` (jamais une session de moins d'une minute). Sans reconnexion possible, ou si la réponse
 * suivante dit encore la session fermée, le document est illisible : ni marque, ni troisième essai. Une écriture n'est jamais
 * rejouée : la session se rouvre pour l'appel suivant, et le refus dit ce qui a pu se passer.
 */
export function watchSession({ api, auth, document, fetcher, resign }: SessionWatch): { fetcher: Fetch; resign: Resign } {
  let sent = 0
  let page = false
  const unreadable = () => lostAnswer(api, "sent a page instead of the expected answer, on a recent session: the document is unreadable", { reason: "document_unreadable" }, "The password is not in question.")
  const watched: Fetch = async (url, init) => {
    requireUnder(api, url)
    sent += 1
    const answer = await fetcher(url, init)
    page = answer.ok && ((document && mediaType(answer) === "text/html") || (auth.closed !== null && (await saysClosed(answer, auth.closed))))
    if (!page) return answer
    answer.body?.cancel().catch(() => undefined)
    if (sent > 1) throw unreadable()
    return new Response(null, { status: 401 })
  }
  const reopened: Resign = async () => {
    const doubtful = page && api.writes === true
    const again = await resign().catch((error: unknown) => {
      throw doubtful && error instanceof PlatformError ? withDoubt(error) : error
    })
    if (page && (again === null || api.writes)) throw unreadable()
    if (again === null || !api.writes) return again
    throw new PlatformError("upstream_error", `${api.label} had closed the session of this account: nothing was done, and this action is not sent again by itself. Call again.`)
  }
  return { fetcher: watched, resign: reopened }
}
