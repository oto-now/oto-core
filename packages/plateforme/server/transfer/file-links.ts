// Les liens entre les fichiers d'un ZIP importé (`node.import_tree`) : `[texte](dossier/note.md)`, la forme des exports de
// Notion, et `[[Ma note]]`, celle d'Obsidian, deviennent le `[[chemin|texte]]` d'une page du plan, que `links.ts` recolle
// ensuite à l'arrivée. Un texte importé vient d'un inconnu : chaque ligne se lit en temps linéaire, sans expression à retour
// arrière. Sans lui, un dossier de notes perd ses liens à l'import, sans que rien ne le dise.
import { closesFence, codeSpans, escaped, LABEL_MAX, openingFence, type Fence } from "../../schemas/link-syntax"
import { NODE_PATH_PATTERN } from "../../schemas/nodes"

/**
 * Un lien d'une ligne : ses bornes, sa cible décodée et sans ancre, son texte ; `wiki` pour un `[[…]]`, et `rest` ce qui y
 * suit un chemin d'oto (`#clé|texte`), gardé tel qu'écrit : la clé d'une ligne de tableau survit à l'import.
 */
type FileLink = { start: number; end: number; target: string; label: string; wiki: boolean; rest?: string }

/** Le chemin d'un nœud du plan pour la cible d'un lien, `null` sans fichier de ce nom. */
export type ResolveFile = (target: string, wiki: boolean) => string | null

/** Un code en ligne, blanchi par ce caractère qu'aucune cible ne porte : les positions ne bougent pas. */
const CODE = "\u0001"
const FILE = /\.(?:md|markdown|csv)$/i
const PAGE = /\.(?:md|markdown)$/i
const SCHEME = /^[a-z][a-z0-9+.-]*:/i

const keyOf = (name: string) => name.normalize("NFC").toLowerCase()

function withoutCode(line: string): string {
  const out: string[] = []
  let at = 0
  for (const { start, end } of codeSpans(line)) {
    out.push(line.slice(at, start), CODE.repeat(end - start))
    at = end
  }
  out.push(line.slice(at))
  return out.join("")
}

/** Le `]` de chaque `[` d'une ligne, crochets emboîtés et échappés compris. */
function closings(line: string): Map<number, number> {
  const close = new Map<number, number>()
  const open: number[] = []
  for (let at = 0; at < line.length; at++) {
    if (line[at] === "\\") at++
    else if (line[at] === "[") open.push(at)
    else if (line[at] === "]" && open.length > 0) close.set(open.pop() ?? 0, at)
  }
  return close
}

/**
 * La cible d'un `(…)` et la position qui suit sa parenthèse : `<cible>`, ou une cible sans blanc aux parenthèses
 * équilibrées, puis un titre facultatif entre guillemets. Une cible sans chevrons s'arrête au crochet suivant, ouvrant ou
 * fermant, une cible entre chevrons au `<` suivant, un titre à son guillemet : une suite n'est relue que par un nombre fixe
 * de liens. Un nom de fichier à crochets s'écrit entre chevrons ou encodé.
 */
function destination(line: string, from: number): { end: number; raw: string } | null {
  let at = from
  let raw: string
  if (line[at] === "<") {
    for (at++; at < line.length && line[at] !== ">" && line[at] !== "<"; ) at++
    if (line[at] !== ">") return null
    raw = line.slice(from + 1, at++)
  } else {
    for (let depth = 0; at < line.length && line[at] !== "[" && line[at] !== "]" && !/\s/.test(line[at]); at++) {
      if (line[at] === "(") depth++
      else if (line[at] === ")" && depth-- === 0) break
    }
    raw = line.slice(from, at)
  }
  const blank = at
  while (at < line.length && /\s/.test(line[at])) at++
  if (at > blank && (line[at] === '"' || line[at] === "'")) {
    const quote = line[at]
    for (at++; at < line.length && line[at] !== quote; ) at++
    for (at++; at < line.length && /\s/.test(line[at]); ) at++
  }
  return line[at] === ")" ? { end: at + 1, raw } : null
}

/** La cible sans son ancre, sa requête ni son encodage ; `null` quand elle ne désigne pas un fichier voisin. */
function fileTarget(raw: string): string | null {
  if (raw.includes(CODE) || SCHEME.test(raw)) return null
  try {
    const target = decodeURIComponent(raw.split(/[#?]/, 1)[0]).trim()
    return target === "" || target.startsWith("/") || SCHEME.test(target) ? null : target
  } catch {
    return null
  }
}

/** Les liens d'une ligne vers un fichier, hors du code ; ni image, ni contenu inclus (`![[…]]`). */
function fileLinksIn(line: string): FileLink[] {
  const text = withoutCode(line)
  const close = closings(text)
  const found: FileLink[] = []
  for (let at = text.indexOf("["); at !== -1; ) {
    const end = close.get(at)
    const image = at > 0 && text[at - 1] === "!" && !escaped(text, at - 1)
    let next = at + 1
    if (end !== undefined && text[at + 1] === "[" && close.get(at + 1) === end - 1) {
      const inner = text.slice(at + 2, end - 1)
      const bar = inner.indexOf("|")
      const target = (bar === -1 ? inner : inner.slice(0, bar)).replace(/\\$/, "").split("#", 1)[0].trim()
      const rest = NODE_PATH_PATTERN.test(target) ? { rest: line.slice(at + 2 + inner.indexOf(target) + target.length, end - 1) } : {}
      if (!image && target !== "" && !target.includes(CODE)) found.push({ start: at, end: end + 1, target, label: bar === -1 ? inner : line.slice(at + 3 + bar, end - 1), wiki: true, ...rest })
      next = end + 1
    } else if (end !== undefined && text[end + 1] === "(") {
      const read = destination(text, end + 2)
      const target = read && fileTarget(read.raw)
      if (read && (target || image)) next = read.end
      if (read && target && !image) found.push({ start: at, end: read.end, target, label: line.slice(at + 1, end), wiki: false })
    }
    at = text.indexOf("[", next)
  }
  return found
}

/** Le texte d'un lien dans la forme `[[chemin|texte]]`, qui n'admet ni crochet ni barre. */
const labelOf = (label: string) => [...label.replace(/\\?[[\]|]/g, " ").trim()].slice(0, LABEL_MAX).join("")

/**
 * Le markdown d'un fichier, ses liens vers d'autres fichiers écrits `[[chemin|texte]]` ; rien ne change dans du code.
 * `missing` reçoit la cible d'un lien laissé tel quel : un nom de fichier, ou un `[[…]]` qui n'est pas un chemin, que
 * l'écriture ne verrait pas (un chemin, elle le dit elle-même).
 */
export function rewriteFileLinks(markdown: string, resolve: ResolveFile, missing: (target: string) => void): string {
  let fence: Fence | null = null
  return markdown
    .split("\n")
    .map((line) => {
      if (fence) {
        if (closesFence(line, fence)) fence = null
        return line
      }
      fence = openingFence(line, 3)
      if (fence) return line
      const out: string[] = []
      let at = 0
      for (const { start, end, target, label, wiki, rest } of fileLinksIn(line)) {
        const path = resolve(target, wiki)
        if (path === null) {
          if (wiki ? rest === undefined : FILE.test(target)) missing(target)
          continue
        }
        const shown = labelOf(label)
        out.push(line.slice(at, start), `[[${path}${rest ?? (shown === "" ? "" : `|${shown}`)}]]`)
        at = end
      }
      out.push(line.slice(at))
      return out.join("")
    })
    .join("\n")
}

/** Les fichiers que nomment encore les liens Markdown d'un texte de page, chacun une fois (`node.check`). */
export function fileLinkTargets(texts: readonly string[]): string[] {
  const targets = new Map<string, string>()
  const seen = (target: string, wiki: boolean) => {
    if (!wiki && FILE.test(target) && !targets.has(keyOf(target))) targets.set(keyOf(target), target)
    return null
  }
  for (const text of texts) rewriteFileLinks(text, seen, () => {})
  return [...targets.values()]
}

/** `target` vu du dossier `folder` ; `null` s'il sort du ZIP. */
function from(folder: readonly string[], target: string): string | null {
  const parts = [...folder]
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue
    if (part !== "..") parts.push(part)
    else if (parts.pop() === undefined) return null
  }
  return parts.join("/")
}

/**
 * Les fichiers d'un ZIP par nom, casse et forme Unicode ignorées : un fichier avec ou sans son extension, un dossier par son
 * nom ou son `index`. `files` et `folders` donnent le chemin de leur nœud.
 * Un lien se lit depuis le dossier de sa page, puis depuis la racine ; un `[[Ma note]]` trouve aussi le seul fichier du ZIP
 * qui porte ce nom, où qu'il soit.
 */
export function fileResolver(files: ReadonlyMap<string, string>, folders: ReadonlyMap<string, string>): (source: string) => ResolveFile {
  const paths = new Map<string, string>()
  const alone = new Map<string, string | null>()
  const put = (name: string, path: string) => void (paths.has(keyOf(name)) || paths.set(keyOf(name), path))
  for (const [name, path] of files) {
    put(name, path)
    if (!PAGE.test(name)) continue
    put(name.replace(PAGE, ""), path)
    const base = keyOf(name.slice(name.lastIndexOf("/") + 1).replace(PAGE, ""))
    alone.set(base, alone.has(base) && alone.get(base) !== path ? null : path)
  }
  // Un tableau sans son extension, quand aucune page ne porte ce nom.
  for (const [name, path] of files) put(name.replace(FILE, ""), path)
  for (const [name, path] of folders) for (const known of [name, `${name}/index`, `${name}/index.md`]) put(known, path)
  return (source) => {
    const folder = source.split("/").slice(0, -1)
    return (target, wiki) => {
      for (const start of [folder, []]) {
        const name = from(start, target)
        const path = name ? paths.get(keyOf(name)) : undefined
        if (path !== undefined) return path
      }
      return wiki ? (alone.get(keyOf(target.replace(PAGE, ""))) ?? null) : null
    }
  }
}
