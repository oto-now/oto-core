// Les lignes d'un contenu lu avant l'accord (`confirm-read.ts`) : une valeur du service sur une seule ligne, un texte entier
// dans sa clôture, et l'erreur de ce qui ne peut pas être montré. Module feuille, commun au message (`confirm-mail.ts`), au
// HTML (`confirm-html.ts`) et aux champs simples : sans lui, chacun aurait sa façon de tenir un contenu à sa place.
import { fenceFor } from "../../schemas/blocks-render"
import { withoutInvisible } from "../files/readers/invisible"

/** Un contenu qui ne peut pas être montré : ce qui manque, dit après « could not be shown whole: ». */
export class Unreadable extends Error {}

/** Une valeur du service sur une seule ligne : un saut de ligne ne peut pas imiter une ligne du récapitulatif. */
export function oneLine(value: string): string {
  const { text, removed } = withoutInvisible(value)
  const line = text.split(/[\n\r\u0085\u2028\u2029]+/).map((part) => part.trim()).filter((part) => part !== "").join(" / ")
  return `${line}${removed > 0 ? ` (${removed} invisible characters not shown)` : ""}`
}

/** Un texte entier dans sa clôture, que son contenu ne peut pas fermer. */
export function block(title: string, text: string): string[] {
  const { text: visible, removed } = withoutInvisible(text.replace(/\r\n?/g, "\n"))
  const fence = fenceFor(visible)
  return [`${title}${removed > 0 ? `, ${removed} invisible characters not shown` : ""}:`, `${fence}text`, visible, fence]
}
