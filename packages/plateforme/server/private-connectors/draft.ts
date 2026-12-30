// Du brouillon relu à l'écran à la définition entière d'un connecteur privé (`connecteurs-prives.md` § Création à l'écran) :
// la personne choisit un nom, une adresse, une façon de se connecter et des fonctions ; ce qui s'en déduit (les champs de la
// clé, à qui elle peut être, la table d'erreurs, ce qu'une écriture sensible demande) se pose ici, jamais au navigateur.
// Une nouvelle version part de la définition servie : ce que l'écran ne montre pas (en-têtes, essai de la clé, logo) y
// reste. Sans ce module, le navigateur écrirait des parties qu'il ne montre pas. Pur : la validation reste au service.
import { standardErrors } from "@otomata_tech/connectors/custom-api"
import type { PrivateConnectorDraft } from "../../schemas/private-connectors"
import { isJsonObject } from "../json"
import { callKey, callOf } from "./function-classes"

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

/**
 * Une fonction dont la classe a pu changer à l'écran. DELETE est toujours sensible et détruit ; l'effet se pose ici, d'après
 * la méthode et la fonction servie (`served`), jamais d'après le navigateur ; l'accord demandé dit toujours la méthode et le
 * chemin. Une classe que la méthode n'admet pas
 * ailleurs (`PUT` en lecture) reste telle quelle : la validation la nomme.
 */
export function classed(fn: Json, served?: Json): Json {
  const { method, written } = callOf(fn)
  if (method !== "DELETE" && fn.class !== "sensitive") return Object.fromEntries(Object.entries(fn).filter(([key]) => key !== "effect"))
  const confirm = isJsonObject(fn.confirm) ? fn.confirm : {}
  const said = typeof confirm.summary === "string" ? confirm.summary.trim() : ""
  const summary = said.includes(written) ? said : [written, said].filter(Boolean).join(": ")
  return { ...fn, class: "sensitive", effect: method === "DELETE" || served?.effect === "destroy" ? "destroy" : "send", confirm: { ...confirm, summary } }
}

/** Vrai quand une fonction envoie une liste dans l'adresse. */
function sendsList(fn: Json): boolean {
  const query = isJsonObject(fn.call) && isJsonObject(fn.call.query) ? fn.call.query : {}
  const properties = isJsonObject(fn.input) && isJsonObject(fn.input.properties) ? fn.input.properties : {}
  return Object.values(query).some((argument) => {
    const property = typeof argument === "string" && Object.hasOwn(properties, argument) ? properties[argument] : undefined
    const type = isJsonObject(property) ? property.type : undefined
    return Array.isArray(type) ? type.includes("array") : type === "array"
  })
}

/**
 * Les conditions du service telles que la définition les porte : le jour de la saisie posé ici, celui de la version servie
 * gardé tant que l'adresse ne change pas ; une adresse vide n'en est pas une.
 */
function termsOf(terms: NonNullable<PrivateConnectorDraft["terms"]>, served: Json | null): Json | undefined {
  if ("none" in terms) return terms
  if (terms.url === "") return undefined
  const before = served && isJsonObject(served.terms) ? served.terms : {}
  return before.url === terms.url ? before : { url: terms.url, checked_on: new Date().toISOString().slice(0, 10) }
}

/** La définition entière que le service contrôle puis enregistre ; `served` : celle dont part une nouvelle version. */
export function definitionOf(draft: PrivateConnectorDraft, served: Json | null): Json {
  const base = served && isJsonObject(served.connector) ? served.connector : null
  const before = new Map((served && Array.isArray(served.functions) ? served.functions.filter(isJsonObject) : []).map((fn) => [callKey(fn), fn]))
  const label = draft.label.trim()
  const connector: Json = {
    version: "1.0.0",
    ...base,
    name: draft.namespace,
    label,
    namespace: draft.namespace,
    api_version: draft.api_version,
    base_url: draft.base_url,
    ...(draft.terms ? { terms: termsOf(draft.terms, base) } : {}),
    auth: draft.auth,
    ...connectionOf(draft.auth, label, base),
    query_arrays: draft.query_arrays ?? base?.query_arrays ?? (draft.functions.some(sendsList) ? "repeat" : undefined),
  }
  // Une clé sans valeur (`credential` d'un consentement) n'est pas une clé vide : le profil la refuserait.
  return { connector: Object.fromEntries(Object.entries(connector).filter(([, value]) => value !== undefined)), functions: draft.functions.map((fn) => classed(fn, before.get(callKey(fn)))) }
}
