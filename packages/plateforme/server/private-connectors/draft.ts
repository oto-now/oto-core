// Du brouillon relu à l'écran à la définition entière d'un connecteur privé (`connecteurs-prives.md` § Création à l'écran) :
// la personne choisit un nom, une adresse, une façon de se connecter et des fonctions ; ce qui s'en déduit (les champs de la
// clé, à qui elle peut être, la table d'erreurs, ce qu'une écriture sensible demande) se pose ici, jamais au navigateur.
// Une nouvelle version part de la définition servie : ce que l'écran ne montre pas (en-têtes, essai de la clé, logo) y
// reste. Sans ce module, le navigateur écrirait des parties qu'il ne montre pas. Pur : la validation reste au service.
import { standardErrors } from "@otomata_tech/connectors/custom-api"
import type { PrivateConnectorDraft } from "../../schemas/private-connectors"
import { isJsonObject } from "../json"

type Json = Record<string, unknown>

/** Les champs que porte un compte, par façon de se connecter ; les autres n'en ont pas. */
const CREDENTIALS: Readonly<Record<string, Json[]>> = {
  api_key: [{ name: "token", label: "API key", secret: true }],
  bearer: [{ name: "token", label: "API key", secret: true }],
  basic: [
    { name: "username", label: "Username", secret: false },
    { name: "password", label: "Password", secret: true },
  ],
  oauth2_client_credentials: [
    { name: "client_id", label: "Client ID", secret: false },
    { name: "client_secret", label: "Client secret", secret: true },
  ],
}

const kindOf = (auth: unknown): string => (isJsonObject(auth) && typeof auth.kind === "string" ? auth.kind : "none")

/** Ce qui suit de la façon de se connecter : gardé de la définition servie tant qu'elle ne change pas. */
function connectionOf(auth: Json, label: string, served: Json | null): Json {
  const kind = kindOf(auth)
  if (served && kindOf(served.auth) === kind) return {}
  const credential = Object.hasOwn(CREDENTIALS, kind) ? CREDENTIALS[kind] : undefined
  return { credential, modes: kind === "oauth2_user" ? ["byo_user"] : ["byo_user", "byo_org"], errors: standardErrors(label, kind) }
}

/** Une fonction dont la classe a pu changer à l'écran : une écriture sensible dit son effet et ce qu'elle demande de confirmer. */
export function classed(fn: Json): Json {
  if (fn.class !== "sensitive") return Object.fromEntries(Object.entries(fn).filter(([key]) => key !== "effect"))
  const call = isJsonObject(fn.call) ? fn.call : {}
  const effect = call.method === "DELETE" ? "destroy" : "send"
  return { ...fn, effect: fn.effect ?? effect, confirm: fn.confirm ?? { summary: `${String(call.method)} ${String(call.path)}` } }
}

/** La définition entière que le service contrôle puis enregistre ; `served` : celle dont part une nouvelle version. */
export function definitionOf(draft: PrivateConnectorDraft, served: Json | null): Json {
  const base = served && isJsonObject(served.connector) ? served.connector : null
  const label = draft.label.trim()
  const connector: Json = {
    version: "1.0.0",
    ...base,
    name: draft.namespace,
    label,
    namespace: draft.namespace,
    api_version: draft.api_version,
    base_url: draft.base_url,
    auth: draft.auth,
    ...connectionOf(draft.auth, label, base),
  }
  // Une clé sans valeur (`credential` d'un consentement) n'est pas une clé vide : le profil la refuserait.
  return { connector: Object.fromEntries(Object.entries(connector).filter(([, value]) => value !== undefined)), functions: draft.functions.map(classed) }
}
