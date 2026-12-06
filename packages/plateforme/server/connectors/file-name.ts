// Le nom d'un fichier rendu par un tiers (`connecteurs-et-comptes.md` § Fichiers rendus par un tiers, « Nom recopié par
// l'agent » et « Nom et type ») : à la déclaration, l'argument `{file_name}` qui peut finir le gabarit du nom, jugé comme
// la règle 17 de la fabrique ; à l'appel, le nom pris de l'en-tête, du champ de la réponse ou du gabarit. Le contrôle du
// type et le refus restent à `file-output.ts`.
import { fileExtension } from "../../schemas"
import { isJsonObject } from "../json"
import { bodyArguments } from "./body-table"
import type { ConnectorFileOutput, ConnectorFunctionDefinition, ConnectorRequest } from "./definition"
import { valueAt } from "./engine"

/** Un nom de fichier : 255 caractères au plus, comme la ligne `files`. */
const NAME_MAX = 255
/** L'argument qui peut finir le gabarit du nom : le nom que l'agent recopie (règle 17) ; sa place est ce nom, jamais la requête. */
export const FILE_NAME_ARGUMENT = "file_name"
export const FILE_NAME_AT_END = `{${FILE_NAME_ARGUMENT}}`

/** Les arguments que place une requête : chemin, query, corps (en table ou entier), en-têtes. */
function placedArguments(spec: ConnectorRequest): string[] {
  const inPath = [...spec.path.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1])
  return [...inPath, ...Object.values(spec.query), ...(typeof spec.body === "string" ? [spec.body] : bodyArguments(spec)), ...Object.values(spec.headers)]
}

/**
 * Les refus codés de l'argument qui finit le gabarit du nom (règle 17), dans cet ordre : un préfixe qui cite un argument
 * (`file_name_prefix_not_constant`), l'argument facultatif (`file_name_optional`), pas un texte (`file_name_not_text`),
 * sans `maxLength` (`file_name_unbounded`), un `maxLength` au-delà de 255, la longueur d'un nom (`file_name_too_long`) ;
 * puis une requête qui le place : il ne part jamais chez le tiers. La requête est déjà jugée (`requestProblem`).
 */
export function fileNameProblem(fn: ConnectorFunctionDefinition, at: string, file: Record<string, unknown>): string | null {
  const name = file.name
  const template = isJsonObject(name) ? name.template : undefined
  if (typeof template !== "string" || !template.endsWith(FILE_NAME_AT_END)) return null
  const prefix = template.slice(0, -FILE_NAME_AT_END.length)
  if (prefix.includes("{") || prefix.includes("}")) return `${at} name.template is ${FILE_NAME_AT_END} after a constant prefix, which cites no argument (file_name_prefix_not_constant).`
  const required = Array.isArray(fn.schema.required) ? fn.schema.required : []
  if (!required.includes(FILE_NAME_ARGUMENT)) return `${at} name: ${FILE_NAME_ARGUMENT}, which ends the name template, is a required argument (file_name_optional).`
  const properties = isJsonObject(fn.schema.properties) ? fn.schema.properties : {}
  const argument = properties[FILE_NAME_ARGUMENT]
  if (!isJsonObject(argument) || argument.type !== "string") return `${at} name: ${FILE_NAME_ARGUMENT}, which ends the name template, is type: string (file_name_not_text).`
  const bound = argument.maxLength
  if (!Number.isInteger(bound) || Number(bound) < 1) return `${at} name: ${FILE_NAME_ARGUMENT}, which ends the name template, has a maxLength (file_name_unbounded).`
  if (Number(bound) > NAME_MAX) return `${at} name: ${FILE_NAME_ARGUMENT}, which ends the name template, has a maxLength of ${NAME_MAX} at most, that of a file name (file_name_too_long).`
  if (placedArguments(fn.request).includes(FILE_NAME_ARGUMENT)) return `${fn.name}: request places ${FILE_NAME_ARGUMENT}, which ends the name template: its place is the file name, never the request.`
  return null
}

/** Les noms d'un `Content-Disposition` (RFC 6266) : `filename*` (RFC 8187, UTF-8 ou ISO-8859-1), puis `filename`. */
function dispositionNames(value: string): string[] {
  const names: string[] = []
  const extended = /(?:^|;)\s*filename\*\s*=\s*([^;]+)/i.exec(value)
  const parts = extended ? /^([A-Za-z0-9!#$%&+^_`{}~-]+)'[^']*'(.*)$/.exec(extended[1].trim()) : null
  if (parts) {
    try {
      const charset = parts[1].toLowerCase()
      if (charset === "utf-8") names.push(decodeURIComponent(parts[2]))
      if (charset === "iso-8859-1") names.push(parts[2].replace(/%([0-9a-f]{2})/gi, (_whole, hex: string) => String.fromCharCode(parseInt(hex, 16))))
    } catch {
      // Un encodage illisible ne nomme rien : le nom suivant est essayé.
    }
  }
  const plain = /(?:^|;)\s*filename\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/i.exec(value)
  if (plain) {
    const raw = plain[1].trim()
    names.push(raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw)
  }
  return names
}

/** Un nom réduit à son dernier segment, sans caractère de contrôle, 255 caractères au plus, l'extension gardée. */
function cleanName(raw: string): string {
  const last = raw.split(/[\\/]/).pop() ?? ""
  // Un caractère de contrôle (C0 ou DEL) n'a rien à faire dans un nom affiché et rendu dans un en-tête.
  const segment = [...last].filter((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127).join("").trim()
  if (segment.length <= NAME_MAX) return segment
  const extension = fileExtension(segment)
  return `${segment.slice(0, NAME_MAX - extension.length - 1)}.${extension}`
}

/** Un argument cité par le gabarit du nom : un texte tel quel, le reste écrit. */
const argumentText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value))

/** Ce qui nomme un fichier dans la réponse du tiers : ses en-têtes et sa réponse JSON, absents pour `from: json`. */
export type NamingAnswer = { headers: Headers | null; json: unknown }

/**
 * Le nom du fichier : le premier dont l'extension est l'une de `types`, pris de l'en-tête (`Content-Disposition` selon la
 * RFC 6266, `filename*` d'abord), du champ de la réponse JSON, puis du gabarit sur les arguments. Un gabarit à extension
 * écrite en donne toujours un ; un gabarit fini par `{file_name}` donne le nom recopié par l'agent, dont l'extension
 * peut ne pas être déclarée : `null`, que l'appelant refuse (`file_extension_refused`).
 */
export function nameOf(file: ConnectorFileOutput, types: Readonly<Record<string, readonly string[]>>, args: Record<string, unknown>, answer: NamingAnswer): string | null {
  const candidates: string[] = []
  const header = file.name.header
  const announced = header !== undefined ? answer.headers?.get(header) : null
  if (typeof announced === "string") candidates.push(...(header?.toLowerCase() === "content-disposition" ? dispositionNames(announced) : [announced]))
  const field = file.name.path !== undefined && answer.json !== null ? valueAt(answer.json, file.name.path) : undefined
  if (typeof field === "string") candidates.push(field)
  candidates.push(file.name.template.replace(/\{([^{}]+)\}/g, (_whole, argument: string) => argumentText(args[argument])))
  for (const candidate of candidates) {
    const name = cleanName(candidate)
    if (name !== "" && Object.hasOwn(types, fileExtension(name))) return name
  }
  return null
}
