// Un champ montré avant l'accord (`confirm-read.ts`, `show`), selon son genre : une valeur simple, un constat sur une liste,
// un message entier, une liste d'objets ligne par ligne, un texte entier ; et le contrôle de sa déclaration. Un champ qui ne
// peut pas être montré entier lève `Unreadable`, et l'appel ne peut pas être approuvé. Sans lui, chaque connecteur dirait à
// sa façon une liste vide, un champ absent ou une réponse incomplète.
import { asText, isJsonObject } from "../json"
import { htmlLines } from "./confirm-html"
import type { HtmlBudget } from "./confirm-html-page"
import { block, oneLine, Unreadable } from "./confirm-lines"
import { mailLines, mailSubject } from "./confirm-mail"
import type { ConnectorConfirmField } from "./definition"
import { valueAt } from "./value-at"

/** Éléments d'une liste montrée ; au-delà, elle ne tiendrait pas dans un récapitulatif. */
const ITEMS_MAX = 10_000
const tooMany = (list: readonly unknown[]): void => {
  if (list.length > ITEMS_MAX) throw new Unreadable(`its list has more than ${ITEMS_MAX} items`)
}

/** Champs par ligne d'une liste d'objets. */
const FIELDS_MAX = 10

export const isScalar = (value: unknown): value is string | number | boolean => ["string", "number", "boolean"].includes(typeof value)
export const absent = (value: unknown): boolean => value === undefined || value === null || (typeof value === "string" && value.trim() === "")

/** La valeur d'un champ d'une ligne ; entre guillemets si elle porte de quoi se faire passer pour deux champs. */
function cell(value: unknown): string {
  if (!isScalar(value)) throw new Unreadable("a field of its lines is not a simple value")
  const text = oneLine(asText(value))
  return /[,"]/.test(text) ? JSON.stringify(text) : text
}

/** Une liste d'objets, une ligne par élément ; un élément dont aucun champ n'est donné ne se passe pas sous silence. */
function rowLines({ label, fields, more }: Extract<ConnectorConfirmField, { kind: "rows" }>, value: unknown, answer: unknown): string[] | null {
  // Clé lue telle quelle : elle peut porter un point (`@odata.nextLink`).
  if (more !== undefined && isJsonObject(answer) && Object.hasOwn(answer, more)) throw new Unreadable("the service gave only a part of the list")
  if (absent(value)) return null
  if (!Array.isArray(value)) throw new Unreadable("it is not a list")
  if (value.length === 0) return [`${label}: none`]
  tooMany(value)
  const rows = value.map((row: unknown) => {
    if (!isJsonObject(row)) throw new Unreadable("a line of the list is not an object")
    const values = fields.map((path) => valueAt(row, path))
    if (values.every(absent)) throw new Unreadable("a line of the list has none of the fields to show")
    return `- ${values.map((one, index) => (absent(one) ? `(${fields[index]} not given)` : cell(one))).join(", ")}`
  })
  return [`${label} (${rows.length}):`, ...rows]
}

/** Un texte entier, vide compris ; en HTML, lu comme la version HTML d'un message. */
function textLines({ label, html }: Extract<ConnectorConfirmField, { kind: "text" }>, value: unknown, budget: HtmlBudget): string[] {
  if (typeof value !== "string") throw new Unreadable("it is not a text")
  if (html) return htmlLines(value, label, budget)
  return value.trim() === "" ? [`${label}: none`] : block(label, value)
}

/** Les lignes d'un champ lu dans `answer` ; `null` : absent chez le service. Lève `Unreadable` quand il ne peut pas être montré entier. */
export function fieldLines(field: ConnectorConfirmField, value: unknown, answer: unknown, budget: HtmlBudget): string[] | null {
  if (field.kind === "rows") return rowLines(field, value, answer)
  if (field.kind === "text") return value === undefined || value === null ? null : textLines(field, value, budget)
  if (absent(value)) return null
  if (field.kind === "mail") return [`${field.label}:`, ...mailLines(value, budget)]
  if (field.kind === "list") {
    if (!Array.isArray(value)) throw new Unreadable("it is not a list")
    return [`${field.label}: ${value.length === 0 ? field.empty : field.filled}`]
  }
  const values = Array.isArray(value) ? value : [value]
  tooMany(values)
  if (!values.every(isScalar)) throw new Unreadable("it is not a simple value")
  return [`${field.label}: ${values.map((one) => oneLine(asText(one))).join(", ") || "none"}`]
}

/** Longueur d'un objet cité pour retrouver un message : au-delà, il n'est pas cité, il se lit au récapitulatif. */
const SUBJECT_MAX = 200

/** L'objet que donne un champ lu, pour retrouver le contenu chez le service : celui d'un message, ou un champ `value` nommé `subject`. */
export function subjectOf(name: string, field: ConnectorConfirmField, value: unknown): string | undefined {
  const subject = field.kind === "mail" ? mailSubject(value) : field.kind === "value" && name === "subject" && isScalar(value) ? oneLine(asText(value)) : undefined
  return subject && subject.length <= SUBJECT_MAX ? subject : undefined
}

export const onlyKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => isJsonObject(value) && Object.keys(value).every((key) => keys.includes(key))
export const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

/** Les clés propres à chaque genre, en plus de `kind`, `path`, `label` et `optional`. */
const KINDS: ReadonlyMap<unknown, readonly string[]> = new Map([["value", []], ["mail", []], ["list", ["empty", "filled"]], ["rows", ["fields", "more"]], ["text", ["html"]]])

function rowsProblem({ fields, more }: Record<string, unknown>): string | null {
  const listed = Array.isArray(fields) && fields.length > 0 && fields.length <= FIELDS_MAX && fields.every(isText) && new Set(fields).size === fields.length
  if (!listed) return `needs fields, 1 to ${FIELDS_MAX} different paths in each line of the list`
  return more === undefined || isText(more) ? null : "more is the key that says the list goes on, or absent"
}

/** Le problème d'un champ montré, à la déclaration ; `null` : bon. */
export function fieldProblem(field: unknown): string | null {
  const own = isJsonObject(field) ? KINDS.get(field.kind) : undefined
  if (!own || !onlyKeys(field, ["kind", "path", "label", "optional", ...own]) || !isText(field.path) || !isText(field.label)) return "needs kind (value, mail, list, rows or text), path and label, and no key of another kind"
  if (field.optional !== undefined && field.optional !== true) return "optional is true or absent"
  if (field.kind === "rows") return rowsProblem(field)
  if (field.html !== undefined && field.html !== true) return "html is true or absent"
  return field.kind === "list" && !(isText(field.empty) && isText(field.filled)) ? "needs empty and filled, the two sentences of a list" : null
}
