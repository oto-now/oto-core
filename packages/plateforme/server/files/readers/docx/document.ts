// Un document Word lu en un passage (`lecture-des-fichiers.md` § Le lecteur Word), sous une seule borne de décompression :
// ses styles, ses listes, son corps, puis les notes que le corps cite. Le texte se garde jusqu'à la borne de caractères :
// le plan et chaque partie en viennent. Code pur, sans worker : `worker/entry.ts` le court dans un worker. Sans lui, le
// worker n'aurait pas de document à lire.
import { damaged, ZipArchive, type InflateBudget } from "../archive"
import { countedAll } from "../counted"
import { removedText } from "../invisible"
import { coreTitle, relationships, targetOf, type OfficeFile, type OfficeLimits, type OfficeOutline } from "../opc"
import { ReaderStatusError } from "../status"
import { Numbering } from "./numbering"
import { TextParts } from "./parts"
import { Story, type StoryContext } from "./story"
import { Styles } from "./styles"
import { unreadText } from "./unread"
import { oneLine, visible } from "./visible"
import { notWord, type PartSource } from "./walk"

const TITLE_MAX = 200
const SUMMARY_MAX = 300

/** Le résumé sous sa borne ; la dernière ligne du texte dit en entier ce qui n'est pas lu. */
export const shortSummary = (summary: string) => (summary.length <= SUMMARY_MAX ? summary : `${summary.slice(0, SUMMARY_MAX - 1)}…`)

type Read = { outline: OfficeOutline; text: (index: number) => string }

export class WordDocument implements OfficeFile {
  private readonly zip: ZipArchive
  private known: Read | null = null

  constructor(
    bytes: Uint8Array,
    private readonly name: string,
    private readonly limits: OfficeLimits,
  ) {
    this.zip = new ZipArchive(bytes)
    // Deux parties du même nom : Word et ce lecteur pourraient ne pas lire la même.
    if (this.zip.repeated) throw damaged("two of its parts have the same name")
  }

  outline(): OfficeOutline {
    return this.read().outline
  }

  /** Le texte d'une partie du plan. */
  text(part: string): string {
    const { outline, text } = this.read()
    const index = outline.parts.findIndex((one) => one.name === part)
    if (index < 0) throw new ReaderStatusError({ status: "failed" })
    return text(index)
  }

  private read(): Read {
    this.known ??= this.readAll({ left: this.limits.decompressedBytes, total: this.limits.decompressedBytes })
    return this.known
  }

  private readAll(budget: InflateBudget): Read {
    const { zip } = this
    const root = relationships(zip, "", budget)
    const main = targetOf(root, "officeDocument")
    if (main === null || !zip.has(main)) throw notWord()
    const related = relationships(zip, main, budget)
    const source = (type: string): PartSource | null => {
      const part = targetOf(related, type)
      return part !== null && zip.has(part) ? { zip, part, budget } : null
    }
    const parts = new TextParts(this.limits.textChars)
    const context: StoryContext = { styles: new Styles(source("styles")), numbering: new Numbering(source("numbering")), parts, maxChars: this.limits.textChars, notes: new Map(), tables: 0, images: 0, comments: 0, deletions: 0 }
    new Story(context).read({ zip, part: main, budget }, "document")
    this.readNotes(context, source)
    const unread = unreadText(zip, related, context)
    const unsaid = unread === "" ? "" : `; not read: ${unread}`
    if (parts.empty) throw new ReaderStatusError({ status: "empty", detail: `${parts.removed.passages > 0 ? "all its text is hidden" : "it holds no text"}${unsaid}` })
    const title = visible(coreTitle(zip, targetOf(root, "core-properties"), budget) ?? "")
    const { parts: outlined, text } = parts.finish(unread)
    const removed = removedText({ ...parts.removed, characters: parts.removed.characters + title.removed })
    const held = countedAll([[parts.headings, "heading"], [context.tables, "table"], [context.images, "image"], [context.notes.size, "note"]])
    return {
      outline: {
        title: oneLine(title.text, TITLE_MAX) || parts.firstHeading || oneLine(visible(this.name).text, TITLE_MAX),
        summary: shortSummary(`${held.length > 0 ? held.join(", ") : "text only"}${removed === "" ? "" : `; removed: ${removed}`}${unsaid}`),
        parts: outlined,
      },
      text,
    }
  }

  private readNotes(context: StoryContext, source: (type: string) => PartSource | null): void {
    if (context.notes.size === 0) return
    context.parts.notes()
    for (const note of ["footnote", "endnote"] as const) {
      const part = source(`${note}s`)
      if (part !== null) new Story(context, note).read(part, `${note}s`)
    }
  }
}
