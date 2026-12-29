// Le fichier encodé dans la réponse JSON d'un tiers (`from: base64` et `base64url`, `connecteurs-et-comptes.md` § Fichiers
// rendus par un tiers) : son décodage strict, et l'élément d'où part son chemin (`output.file.within`). Le
// tiers peut rendre une liste dont il ne fixe pas l'ordre (les étapes, puis les blocs de la réponse d'un modèle, une
// réflexion avant l'image, un texte après), et la description désigne l'élément par ce qu'il dit de lui, jamais par sa place.
import { isJsonObject } from "../json"
import type { FileWithinStep } from "./file-output-type"
import { DOTTED_PATH } from "./probe-declaration"
import { valueAt } from "./value-at"

// Une seule classe répétée, jamais un groupe : un groupe répété déborde la pile sur un champ de plusieurs mégaoctets.
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const BASE64URL = /^[A-Za-z0-9_-]*={0,2}$/

/** Les octets d'un champ encodé, lu strictement (alphabet, longueur, remplissage) ; `null` s'il ne l'est pas. */
export function decoded(value: unknown, encoding: "base64" | "base64url"): Uint8Array | null {
  if (typeof value !== "string") return null
  if (encoding === "base64") return value.length % 4 === 0 && BASE64.test(value) ? new Uint8Array(Buffer.from(value, "base64")) : null
  const bare = value.replace(/=+$/, "")
  // Un remplissage, s'il y en a un, complète la longueur à un multiple de 4 ; un reste d'un caractère ne code rien.
  if (!BASE64URL.test(value) || bare.length % 4 === 1 || (bare.length !== value.length && value.length % 4 !== 0)) return null
  return new Uint8Array(Buffer.from(bare, "base64url"))
}

/** Le nombre d'étapes admis, celui du schéma des descriptions. */
const MAX_STEPS = 4
const isText = (value: unknown): value is string => typeof value === "string" && value !== ""

/** Le problème de `within` à la déclaration ; `null` : aucun. Avec `base64` et `base64url` seulement (`file_within_source`). */
export function withinProblem(at: string, file: Record<string, unknown>): string | null {
  const steps = file.within
  if (steps === undefined) return null
  if (file.from !== "base64" && file.from !== "base64url") return `${at} within is for base64 and base64url only (file_within_source).`
  const forms = `${at} within must be one to ${MAX_STEPS} steps { list, last }: a dotted path, and the texts of the element to take.`
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS) return forms
  for (const step of steps as readonly unknown[]) {
    if (!isJsonObject(step) || Object.keys(step).some((key) => key !== "list" && key !== "last")) return forms
    if (typeof step.list !== "string" || !DOTTED_PATH.test(step.list) || !isJsonObject(step.last)) return forms
    const wanted = Object.entries(step.last)
    if (wanted.length === 0 || !wanted.every(([key, text]) => key !== "" && isText(text))) return forms
  }
  return null
}

/**
 * L'élément désigné : à chaque étape, le dernier objet de la liste dont chaque clé de `last` vaut exactement son texte et
 * d'où les étapes suivantes mènent à un élément. `missing` dit l'étape sans liste ni élément, avec les seuls mots de la
 * description, jamais la réponse.
 */
export function elementWithin(answer: unknown, within: readonly FileWithinStep[]): { element: unknown } | { missing: string } {
  const [step, ...next] = within
  if (step === undefined) return { element: answer }
  const wanted = Object.entries(step.last)
  const found = valueAt(answer, step.list)
  let missing: { missing: string } | null = null
  for (const one of Array.isArray(found) ? found.toReversed() : []) {
    if (!isJsonObject(one) || !wanted.every(([key, text]) => Object.hasOwn(one, key) && one[key] === text)) continue
    const reached = elementWithin(one, next)
    if ("element" in reached) return reached
    missing ??= reached
  }
  return missing ?? { missing: `no ${wanted.map(([key, text]) => `${key} ${text}`).join(", ")} in ${step.list}` }
}
