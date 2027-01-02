// Un nombre et son mot, dits en anglais dans le résumé d'un fichier Office et dans les lignes que son lecteur y ajoute. Sans
// lui, le résumé et le texte compteraient chacun à leur façon.

/** « 1 heading », « 2,000 headings ». */
export const counted = (value: number, word: string) => `${value.toLocaleString("en-US")} ${word}${value === 1 ? "" : "s"}`

/** Ce qui compte au moins un, dans l'ordre. */
export const countedAll = (counts: readonly (readonly [number, string])[]) => counts.filter(([value]) => value > 0).map(([value, word]) => counted(value, word))
