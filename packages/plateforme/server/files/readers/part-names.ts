// Les noms des parties d'un texte (`lecture-des-fichiers.md` § Conception), communs aux lecteurs texte et au document
// Word : le début avant le premier titre, une suite de lignes, des titres coupés et rendus uniques. Module sans import des
// schémas du paquet : le worker des lecteurs le lit. Sans lui, deux lecteurs nommeraient la même chose de deux façons.

/** Caractères d'une suite de lignes : une page (`PAGE_FULL_MAX`, `nodes/limits.ts`), servie en entier par un appel. */
export const LINES_PART_CHARS = 12_000

/** Le nom de la partie qui précède le premier titre. */
export const START_PART = "(start of file)"

/** Longueur d'un nom de partie, sous celle de `section` (200), suffixe d'homonyme compris. */
export const PART_NAME_MAX = 190

/** Le nom des lignes `[start..end)`, comptées de 1. */
export const linesName = (start: number, end: number) => (end - start === 1 ? `line ${start + 1}` : `lines ${start + 1}-${end}`)

/** Les noms des parties, coupés à `PART_NAME_MAX` et rendus uniques par « (2) », « (3) »…, qu'un titre finisse ainsi ou non. */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const counts = new Map<string, number>()
  return names.map((raw) => {
    const base = raw.slice(0, PART_NAME_MAX)
    let count = counts.get(base) ?? 1
    let name = count === 1 ? base : `${base} (${count})`
    while (seen.has(name)) name = `${base} (${++count})`
    counts.set(base, count + 1)
    seen.add(name)
    return name
  })
}
