// Un connecteur décrit de test qui se connecte par identifiant et mot de passe (`session_login`), d'après `fileConnector` :
// des lectures JSON, une écriture, et un document rendu dans le corps de la réponse. Et le jeton d'un compte gardé en mémoire
// avec sa marque, comme `token-store.ts` le tient en base, pour les essais sans base.
import type { AccountMark } from "../../packages/plateforme/schemas"
import type { StoredToken, TokenStore } from "../../packages/plateforme/server/connectors/auth"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { ConnectorSessionLogin } from "../../packages/plateforme/server/connectors/definition-session"
import { fileConnector } from "./described-connector"

export const SESSION_BASE = "https://crm.example.test/cabinet-7"
export const SESSION_COOKIE = "SID=abc-1"

export const SESSION_AUTH: ConnectorSessionLogin = {
  kind: "session_login",
  loginPath: "/api/v4/login",
  login: "login",
  password: "password",
  session: { path: "cookie", pattern: "^SID=[A-Za-z0-9,-]+$" },
  expiresIn: { path: "duration", default: 3600 },
  closed: { path: "error", equals: ["session_closed"] },
  in: "cookie",
}

export function sessionConnector(name = "crm", auth: Partial<Record<keyof ConnectorSessionLogin, unknown>> = {}): ConnectorView {
  const base = fileConnector(name)
  return {
    ...base,
    baseUrl: SESSION_BASE,
    credential: [
      { name: "login", label: "Login", secret: false },
      { name: "password", label: "Password", secret: true },
    ],
    auth: { ...SESSION_AUTH, ...auth } as ConnectorSessionLogin,
    // Un document téléchargé sous le compte est refusé à cette sorte : l'adresse viendrait d'une réponse.
    functions: base.functions.filter((fn) => fn.output?.file?.auth !== "account"),
  }
}

/** Le jeton d'un compte à session en mémoire ; `entered()` : une saisie, qui change la version du secret et lève la marque. */
export function sessionTokens(initial: StoredToken | null = null, version = 0) {
  const state = { token: initial, obtained: Date.now() - (initial?.ageMs ?? 0), mark: null as AccountMark | null, version, rejects: 0 }
  const opened = state.version
  const read = async () => state.token && { ...state.token, ageMs: Date.now() - state.obtained }
  const tokens: TokenStore = {
    read,
    async write(token) {
      if (state.version !== opened) return false
      state.token = token
      state.obtained = Date.now()
      return true
    },
    exclusive: async (_boundMs, run) =>
      run({
        token: await read(),
        fields: null,
        changed: state.version !== opened,
        version: String(state.version),
        mark: state.mark,
        async reject() {
          state.rejects += 1
          if (state.version !== opened) return null
          state.token = null
          state.mark = { reason: "credential_rejected", at: new Date().toISOString() }
          return state.mark
        },
      }),
  }
  const entered = () => {
    state.version += 1
    state.token = null
    state.mark = null
  }
  return { state, tokens, entered }
}
