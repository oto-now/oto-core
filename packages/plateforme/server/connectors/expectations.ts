// Les contrôles d'une réponse (`expect`, `connecteurs-et-comptes.md` § Moteur des connecteurs décrits ; `connectors :
// docs/conception/format-de-description.md`) : leur déclaration, jugée une fois, et `same_id`, un des identifiants que
// porte la réponse est celui demandé. Sans ce module, la réponse d'un tiers sur un autre enregistrement arriverait à
// l'agent comme celle qu'il a demandée.
import type { ConnectorExpectation, ConnectorFunctionDefinition } from "./definition"

/**
 * Un identifiant réduit à ce qui distingue deux enregistrements : séquences `%XX` décodées, sans accents, en minuscules,
 * sans espace autour ; vide pour une valeur qui n'est ni un texte ni un entier exact (au-delà de 2^53,
 * JavaScript arrondit le nombre lu : deux enregistrements se confondraient).
 */
function comparable(value: unknown): string {
  if (typeof value !== "string" && !Number.isSafeInteger(value)) return ""
  let text = String(value)
  try {
    text = decodeURIComponent(text)
  } catch {
    // « 100%-doe » n'est pas une séquence encodée : le texte se compare tel quel.
  }
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim()
}

type SameId = Extract<ConnectorExpectation, { kind: "same_id" }>

/**
 * Un des identifiants de la réponse (`at` lit un chemin) est `asked`, et l'enregistrement est du genre `type` attendu
 * quand la réponse en dit un ; aucun identifiant lu : faux.
 */
export function sameId({ paths, type }: SameId, asked: unknown, at: (path: string) => unknown): boolean {
  const kind = type && at(type.path)
  if (type && kind !== undefined && kind !== null && kind !== "" && kind !== type.equals) return false
  const wanted = comparable(asked)
  return wanted !== "" && paths.some((path) => comparable(at(path)) === wanted)
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== ""

/**
 * Le problème des contrôles de la réponse d'une fonction, `null` : aucun. Un genre inconnu est refusé : une description
 * plus récente que le moteur ne se sert pas sans le contrôle qu'elle demande.
 */
export function expectationProblem(fn: ConnectorFunctionDefinition): string | null {
  const codes = fn.refusals.map((refusal) => refusal.code)
  for (const expectation of fn.expect ?? []) {
    const kind = String(expectation.kind)
    if (!["non_empty", "same_id"].includes(kind) || !codes.includes(expectation.refusal)) {
      return `${fn.name}: expect ${kind} is not supported, or names no refusal of the function.`
    }
    if (expectation.kind === "non_empty" && !isText(expectation.path)) return `${fn.name}: expect non_empty needs a path.`
    if (expectation.kind !== "same_id") continue
    const { argument, paths, type } = expectation
    const { properties, required } = fn.schema as { properties?: Record<string, { type?: unknown }>; required?: readonly string[] }
    if (!isText(argument) || properties?.[argument]?.type !== "string" || !required?.includes(argument)) {
      return `${fn.name}: expect same_id compares ${String(argument)}, which must be a required text argument.`
    }
    if (!Array.isArray(paths) || paths.length === 0 || !paths.every(isText)) return `${fn.name}: expect same_id needs at least one path.`
    if (type !== undefined && !(isText(type?.path) && isText(type.equals))) return `${fn.name}: expect same_id type needs a path and the text expected.`
  }
  return null
}
