// Ce que la méthode d'un appel impose à la classe d'une fonction (`connecteurs-prives.md` § Validation) : DELETE détruit,
// donc se confirme ; PUT et PATCH écrivent ; un POST peut lire (une recherche). Jugé à l'écriture d'une version, quelle que
// soit la porte, jamais quand une version déjà enregistrée se sert (`served.ts`). Sans ce module, la définition choisirait
// seule ce qui part sans l'accord de la personne.
import { isJsonObject } from "../json"

export type ClassProblem = { code: string; path: string; message: string }

const text = (value: unknown): string => (typeof value === "string" ? value : "")

/** La méthode d'une fonction, en capitales, et son appel écrit (« DELETE /orders/{id} »). */
export function callOf(fn: Record<string, unknown>): { method: string; written: string } {
  const call = isJsonObject(fn.call) ? fn.call : {}
  const method = text(call.method).toUpperCase()
  return { method, written: `${method} ${text(call.path)}` }
}

/** L'opération d'une fonction ; le nom d'un argument de chemin peut différer d'une version à l'autre, sa place non. */
export const callKey = (fn: Record<string, unknown>): string => callOf(fn).written.replace(/\{[^{}]*\}/g, "{}")

/** Le problème de classe d'une fonction, sa place comptée depuis elle ; `null` : aucun. */
export function classProblem(fn: Record<string, unknown>): ClassProblem | null {
  const { method, written } = callOf(fn)
  if (method === "DELETE" && (fn.class !== "sensitive" || fn.effect !== "destroy")) {
    return { code: "private_connector_class_destroy", path: "class", message: `${written} deletes: write class: sensitive, effect: destroy and a confirm.summary` }
  }
  if ((method === "PUT" || method === "PATCH") && fn.class === "read") {
    return { code: "private_connector_class_write", path: "class", message: `${written} writes: its class is write or sensitive, never read` }
  }
  return null
}

/** Ceux de toutes les fonctions d'une définition, même refusée par ailleurs. */
export function classProblems(document: unknown): ClassProblem[] {
  const functions: unknown = isJsonObject(document) ? document.functions : undefined
  if (!Array.isArray(functions)) return []
  return functions.flatMap((fn: unknown, i) => {
    const found = isJsonObject(fn) ? classProblem(fn) : null
    return found ? [{ ...found, path: `functions.${i}.${found.path}` }] : []
  })
}
