// Ce qu'un document OpenAPI dit de l'outil sans l'écrire en entier (`connecteurs-prives.md` § Création à l'écran) : l'adresse
// de l'API, relative à celle du document ou à variables qui ont leur valeur, et la façon d'écrire une liste dans l'adresse
// d'un appel. La lib ne lit ni l'une ni l'autre. Sans ce module, un document ordinaire (serveur `/api/v3`, ou aucun serveur)
// ne proposerait pas d'adresse, et un filtre à plusieurs valeurs rendrait le connecteur refusé.
import type { PrivateConnectorDraft } from "../../schemas/private-connectors"
import { isJsonObject } from "../json"

type Json = Record<string, unknown>
type QueryArrays = NonNullable<PrivateConnectorDraft["query_arrays"]>

/**
 * L'adresse d'un serveur, ses variables remplacées par leur valeur par défaut. Une variable sans valeur y reste, comme un
 * nom de serveur libre (`{société}.exemple.fr`) : sa valeur par défaut n'est qu'un exemple, à écrire par la personne.
 */
function filledAddress(server: Json): string {
  const variables = isJsonObject(server.variables) ? server.variables : {}
  const url = typeof server.url === "string" ? server.url : "/"
  const host = /^([^/]*:\/\/|\/\/)[^/]*/.exec(url)?.[0].length ?? 0
  return url.replace(/\{([^{}]*)\}/g, (whole, name: string, at: number) => {
    const variable = Object.hasOwn(variables, name) ? variables[name] : undefined
    if (!isJsonObject(variable) || typeof variable.default !== "string") return whole
    return at < host && !Array.isArray(variable.enum) ? whole : variable.default
  })
}

/** Le document, son premier serveur écrit en adresse absolue quand `address`, celle où il a été lu, permet de le dire. */
export function withServerAddress(document: Json, address: string | null): Json {
  const from = address === null ? null : new URL(address)
  if ("swagger" in document) {
    if (!from || (document.host !== undefined && document.host !== from.host)) return document
    // Lu en https à cet hôte : l'API y répond en https, même si le document ne nomme que http.
    return { ...document, host: from.host, schemes: ["https"] }
  }
  const [first] = Array.isArray(document.servers) ? document.servers : []
  const filled = filledAddress(isJsonObject(first) ? first : {})
  const relative = !filled.includes("{") && !URL.canParse(filled)
  if (relative && (!from || !URL.canParse(filled, from))) return document
  return { ...document, servers: [{ url: relative && from ? new URL(filled, from).href : filled }] }
}

/** Comment un paramètre écrit une liste ; `null` : ce n'est pas une liste dans l'adresse. */
function listStyleOf(parameter: unknown, swagger: boolean): QueryArrays | null {
  if (!isJsonObject(parameter) || parameter.in !== "query") return null
  const { type } = swagger ? parameter : isJsonObject(parameter.schema) ? parameter.schema : {}
  if (!(Array.isArray(type) ? type.includes("array") : type === "array")) return null
  if (swagger) return parameter.collectionFormat === "multi" ? "repeat" : "comma"
  return parameter.explode === false ? "comma" : "repeat"
}

/** La façon la plus fréquente d'écrire une liste parmi ces paramètres : un connecteur n'en a qu'une. */
export function queryArraysOf(parameters: Iterable<unknown>, swagger: boolean): QueryArrays | undefined {
  const found = { repeat: 0, comma: 0 }
  for (const parameter of parameters) {
    const style = listStyleOf(parameter, swagger)
    if (style === "repeat" || style === "comma") found[style] += 1
  }
  if (found.repeat + found.comma === 0) return undefined
  return found.comma > found.repeat ? "comma" : "repeat"
}
