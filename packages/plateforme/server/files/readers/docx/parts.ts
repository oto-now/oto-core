// Le texte d'un document Word en parties (`lecture-des-fichiers.md` § Le lecteur Word), bâti ligne à ligne : une partie par
// titre, et en même temps des suites de lignes d'au plus une page, qui servent quand le document n'a aucun titre. Au-delà
// de la borne de caractères, les lignes se comptent encore (le plan dit la vraie taille) et ne se gardent plus. Sans lui,
// un document immense tiendrait deux fois en mémoire, ou mentirait sur sa taille.
import { removedText, type Removed } from "../invisible"
import { LINES_PART_CHARS, linesName, START_PART, uniqueNames } from "../part-names"
import { oneLine } from "./visible"

/** Titres qui ouvrent une partie, au plus ; les suivants restent des lignes de la dernière. */
const PARTS_MAX = 2_000

/** Le nom de la partie des notes de bas de page et de fin. */
export const NOTES_PART = "(notes)"

/** Des lignes contiguës `[from, to)` et leurs caractères, sauts de ligne compris. */
type Run = { from: number; to: number; chars: number }

/** Une sorte de bloc : deux éléments de liste, ou deux rangées d'un tableau, se suivent sans ligne vide. */
type Kind = "text" | "item" | "row"

export class TextParts {
  private readonly lines: string[] = []
  private kept = 0
  private count = 0
  private last: Kind | null = null
  private readonly sections: (Run & { name: string })[] = [{ name: START_PART, from: 0, to: 0, chars: 0 }]
  private readonly pages: Run[] = [{ from: 0, to: 0, chars: 0 }]
  private here: Removed = { passages: 0, characters: 0 }
  readonly removed: Removed = { passages: 0, characters: 0 }
  /** Les titres du document, ceux d'après `PARTS_MAX` compris. */
  headings = 0
  /** Le premier titre, `""` sans titre. */
  firstHeading = ""

  constructor(private readonly maxChars: number) {}

  /** Un titre : une partie neuve, nommée par lui. */
  heading(level: number, name: string): void {
    this.headings++
    this.firstHeading ||= oneLine(name, 200)
    if (this.sections.length <= PARTS_MAX) this.start(name)
    this.block("text", `${"#".repeat(Math.min(level + 1, 6))} ${name}`)
  }

  /** La partie des notes ; sans titre dans le document, elles suivent le texte. */
  notes(): void {
    if (this.headings > 0) this.start(NOTES_PART)
    this.last = null
  }

  /** Un bloc d'une ou plusieurs lignes, séparé du précédent par une ligne vide, sauf dans une liste ou un tableau. */
  block(kind: Kind, text: string): void {
    const section = this.sections[this.sections.length - 1]
    if (section.to > section.from && !(kind === this.last && kind !== "text")) this.push("")
    for (const line of text.split("\n")) this.push(line)
    this.last = kind
  }

  /** Des caractères que la lecture n'a pas gardés, la borne passée : comptés avec la dernière ligne. */
  lost(chars: number): void {
    this.sections[this.sections.length - 1].chars += chars
    this.pages[this.pages.length - 1].chars += chars
  }

  /** Compte ce qui a été retiré du passage en cours ; la partie le dit à sa fin. */
  remove(passages: number, characters: number): void {
    this.here.passages += passages
    this.here.characters += characters
    this.removed.passages += passages
    this.removed.characters += characters
  }

  /** Termine le texte, `unread` (`unread.ts`) dit à sa fin : les parties, et de quoi lire chacune. */
  finish(unread: string): { parts: { name: string; chars: number }[]; text: (index: number) => string } {
    this.sayRemoved()
    if (unread !== "") this.block("text", `(Not read: ${unread}.)`)
    const runs: (Run & { name: string })[] =
      this.headings > 0 ? this.sections.filter((one) => one.to > one.from) : this.pages.map((page) => ({ ...page, name: linesName(page.from, page.to) }))
    const names = uniqueNames(runs.map((run) => run.name))
    return {
      parts: runs.map((run, index) => ({ name: names[index], chars: run.chars })),
      text: (index) => this.lines.slice(runs[index].from, runs[index].to).join("\n"),
    }
  }

  /** Aucune ligne de texte : tout était vide, ou masqué. */
  get empty(): boolean {
    return this.count === 0
  }

  private start(name: string): void {
    this.sayRemoved()
    this.sections.push({ name, from: this.count, to: this.count, chars: 0 })
    this.last = null
  }

  /** Dit ce que la partie a perdu ; avant toute ligne de texte, la partie suivante le dira. */
  private sayRemoved(): void {
    const said = removedText(this.here)
    if (said === "" || this.empty) return
    this.here = { passages: 0, characters: 0 }
    this.block("text", `(Removed here: ${said}.)`)
  }

  private push(line: string): void {
    if (this.kept < this.maxChars) this.lines.push(line)
    this.kept += Math.max(line.length, 1)
    const section = this.sections[this.sections.length - 1]
    const page = this.pages[this.pages.length - 1]
    if (page.to > page.from && page.chars + 1 + line.length > LINES_PART_CHARS) this.pages.push({ from: this.count, to: this.count, chars: 0 })
    for (const run of [section, this.pages[this.pages.length - 1]]) {
      run.chars += line.length + (run.to > run.from ? 1 : 0)
      run.to++
    }
    this.count++
  }
}
