// Un fournisseur OAuth simulé qui connaît plusieurs applications, rangées par projet, comme les grands comptes : un jeton
// de rafraîchissement ne sert qu'au client qui l'a obtenu, une révocation emporte tous les jetons d'une personne dans le
// projet, et la réponse du point de jeton porte un jeton d'identité avec le domaine du compte. Pour les suites de
// l'application OAuth d'une organisation ; `oauth-provider.ts` n'en connaît que deux, sans les distinguer. Aucun réseau ;
// jetons tirés à l'exécution.
import { randomBytes } from "crypto"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"

export type ProjectRequest = { url: string; form: URLSearchParams; client: string | null }
type Held = { who: string; client: string }

const drawn = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`
const segment = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")

/** Le projet d'un client : ce que le tiers révoque d'un coup. */
export const projectOf = (clientId: string): string => clientId.split("-")[0]

export function oauthProjects(options: { tokenUrl: string; revokeUrl: string; scope: string; resources: (url: string, who: string) => unknown }) {
  const secrets = new Map<string, string>()
  const codes = new Map<string, Held>()
  const [access, refresh] = [new Map<string, Held>(), new Map<string, Held>()]
  const sent: ProjectRequest[] = []
  const issued: string[] = []
  const state = { revocation: "confirms" as "confirms" | "refuses" | "is down", domain: (who: string): unknown => who.split("@")[1], audience: null as string | null, identityToken: true }

  const issue = (held: Held, code: boolean) => {
    const [accessToken, refreshToken] = [drawn("at"), drawn("rt")]
    access.set(accessToken, held)
    refresh.set(refreshToken, held)
    issued.push(accessToken, refreshToken)
    const claims = { aud: state.audience ?? held.client, sub: `id-${held.who}`, hd: state.domain(held.who) }
    const identity = code && state.identityToken ? { id_token: `${segment({ alg: "none" })}.${segment(claims)}.signature` } : {}
    return { status: 200, body: { access_token: accessToken, refresh_token: refreshToken, expires_in: 3600, scope: options.scope, token_type: "Bearer", ...identity } }
  }

  const token = (form: URLSearchParams) => {
    const client = form.get("client_id") ?? ""
    if (!secrets.has(client) || secrets.get(client) !== form.get("client_secret")) return { status: 401, body: { error: "invalid_client" } }
    const [from, given, code] = form.get("grant_type") === "authorization_code" ? [codes, form.get("code") ?? "", true] as const : [refresh, form.get("refresh_token") ?? "", false] as const
    const held = from.get(given)
    if (!held || held.client !== client) return { status: 400, body: { error: "invalid_grant" } }
    from.delete(given)
    return issue(held, code)
  }

  const revoke = (form: URLSearchParams) => {
    if (state.revocation === "is down") return { status: 503, body: {} }
    const held = refresh.get(form.get("token") ?? "") ?? access.get(form.get("token") ?? "")
    if (!held || state.revocation === "refuses") return { status: 400, body: { error: "invalid_token" } }
    for (const kept of [access, refresh]) {
      for (const [key, other] of kept) if (other.who === held.who && projectOf(other.client) === projectOf(held.client)) kept.delete(key)
    }
    return { status: 200, body: {} }
  }

  const answer = (url: string, form: URLSearchParams, authorization: string | null) => {
    const bearer = (authorization ?? "").replace(/^Bearer /, "")
    const holder = refresh.get(form.get("refresh_token") ?? form.get("token") ?? "") ?? access.get(bearer)
    sent.push({ url, form, client: form.get("client_id") ?? holder?.client ?? null })
    if (url === options.revokeUrl) return revoke(form)
    if (url === options.tokenUrl) return token(form)
    const held = access.get(bearer)
    return held ? { status: 200, body: options.resources(url, held.who) } : { status: 401, body: { error: "unauthorized" } }
  }

  const fetcher: Fetch = async (url, init) => {
    const { status, body } = answer(url, new URLSearchParams(typeof init.body === "string" ? init.body : ""), new Headers(init.headers).get("authorization"))
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  }

  return {
    state,
    sent,
    fetcher,
    issued: () => issued,
    /** Le tiers connaît cette application. */
    know: (client: { clientId: string; clientSecret: string }) => void secrets.set(client.clientId, client.clientSecret),
    /** Les jetons d'accès cessent de valoir : le prochain appel renouvelle. */
    expire: () => access.clear(),
    /** La personne consent chez le tiers, à l'application que nomme l'adresse. */
    authorize(address: string, who: string): { code: string; state: string; client: string } {
      const url = new URL(address)
      const [code, client] = [drawn("code"), url.searchParams.get("client_id") ?? ""]
      codes.set(code, { who, client })
      return { code, state: url.searchParams.get("state") ?? "", client }
    },
    /** Les clients dont des jetons de rafraîchissement de cette personne vivent encore. */
    alive: (who: string) => [...new Set([...refresh.values()].filter((held) => held.who === who).map((held) => held.client))].sort(),
  }
}
