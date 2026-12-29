// Le fournisseur OAuth simulé des suites du consentement d'une personne : codes émis à l'autorisation (avec leur preuve
// PKCE attendue), jetons d'accès et de rafraîchissement valides, rotation à chaque renouvellement ; le tiers répond à un
// jeton d'accès valide. Une réponse se calcule sans réseau ni attente (`answer`), pour servir aux deux transports des
// suites : `fetch` remplacé (`fetcher`, connecteurs de l'instance) et le réseau simulé des connecteurs privés
// (`private-connector-wire.ts`). `sent` relève chaque requête. Jetons tirés à l'exécution.
import { createHash, randomBytes } from "crypto"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"

export type ProviderRequest = { url: string; body: string; authorization: string | null }
export type ProviderAnswer = { status: number; body: unknown }

export type ProviderOptions = {
  /** L'application que l'adresse du jeton reconnaît. */
  application: { clientId: string; clientSecret: string }
  /** Un second client du même groupe : une révocation emporte aussi ses jetons. */
  second?: { clientId: string; clientSecret: string }
  tokenUrl: string
  /** L'adresse où une autorisation se révoque entière, tous ses jetons d'un coup ; absente : 401 comme toute adresse sans jeton. */
  revokeUrl?: string
  /** Ce que le tiers rend au porteur d'un jeton d'accès valide ; `undefined` : 404. */
  resources: (url: string, who: string) => unknown
  /** Les droits que rend l'adresse du jeton. */
  scope: string
}

const drawn = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`
const base64url = (bytes: Buffer) => bytes.toString("base64url")

export function oauthProvider(options: ProviderOptions) {
  const codes = new Map<string, { challenge: string; who: string; redirectUri: string }>()
  const access = new Map<string, string>()
  const refresh = new Map<string, string>()
  const sent: ProviderRequest[] = []
  const issued: string[] = []
  let application = options.application
  let last: [string, string] = ["", ""]
  let unauthorizedOnce = false

  const issue = (who: string): ProviderAnswer => {
    const [accessToken, refreshToken] = [drawn("at"), drawn("rt")]
    access.set(accessToken, who)
    refresh.set(refreshToken, who)
    issued.push(accessToken, refreshToken)
    last = [accessToken, refreshToken]
    return { status: 200, body: { access_token: accessToken, refresh_token: refreshToken, expires_in: 3600, scope: options.scope, token_type: "Bearer" } }
  }

  const token = (form: URLSearchParams): ProviderAnswer => {
    const known = [application, options.second].some((client) => client && form.get("client_id") === client.clientId && form.get("client_secret") === client.clientSecret)
    if (!known) return { status: 401, body: { error: "invalid_client" } }
    if (form.get("grant_type") === "authorization_code") {
      const code = codes.get(form.get("code") ?? "")
      codes.delete(form.get("code") ?? "")
      const proof = base64url(createHash("sha256").update(form.get("code_verifier") ?? "").digest())
      if (!code || proof !== code.challenge || form.get("redirect_uri") !== code.redirectUri) return { status: 400, body: { error: "invalid_grant" } }
      return issue(code.who)
    }
    const who = refresh.get(form.get("refresh_token") ?? "")
    if (form.get("grant_type") !== "refresh_token" || !who) return { status: 400, body: { error: "invalid_grant" } }
    refresh.delete(form.get("refresh_token") ?? "")
    return issue(who)
  }

  const revoke = (form: URLSearchParams): ProviderAnswer => {
    const token = form.get("token") ?? ""
    const who = refresh.get(token) ?? access.get(token)
    if (who === undefined) return { status: 400, body: { error: "invalid_token" } }
    for (const kept of [access, refresh]) for (const [key, owner] of kept) if (owner === who) kept.delete(key)
    return { status: 200, body: {} }
  }

  const answer = (request: ProviderRequest): ProviderAnswer => {
    sent.push(request)
    if (options.revokeUrl !== undefined && request.url === options.revokeUrl) return revoke(new URLSearchParams(request.body))
    if (request.url === options.tokenUrl) return token(new URLSearchParams(request.body))
    const who = access.get((request.authorization ?? "").replace(/^Bearer /, ""))
    if (!who || unauthorizedOnce) {
      unauthorizedOnce = false
      return { status: 401, body: { error: "unauthorized" } }
    }
    const body = options.resources(request.url, who)
    return body === undefined ? { status: 404, body: {} } : { status: 200, body }
  }

  const fetcher: Fetch = async (url, init) => {
    const { status, body } = answer({ url, body: typeof init.body === "string" ? init.body : "", authorization: new Headers(init.headers).get("authorization") })
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  }

  return {
    answer,
    fetcher,
    sent,
    /** La personne consent chez le tiers : un code émis pour la preuve PKCE et l'adresse de retour de l'adresse d'autorisation. */
    authorize(address: string, who: string): { code: string; state: string } {
      const url = new URL(address)
      const code = drawn("code")
      codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", who, redirectUri: url.searchParams.get("redirect_uri") ?? "" })
      return { code, state: url.searchParams.get("state") ?? "" }
    },
    revokeAll: () => refresh.clear(),
    /** Le tiers ne connaît plus que cette application ; les jetons de rafraîchissement de la précédente ne valent plus rien. */
    replaceApplication(next: { clientId: string; clientSecret: string }) {
      application = next
      refresh.clear()
    },
    unauthorizedOnce: () => {
      unauthorizedOnce = true
    },
    /** Le dernier jeton d'accès et le dernier jeton de rafraîchissement émis. */
    latest: () => last,
    /** Tous les jetons émis. */
    issued: () => issued,
  }
}
