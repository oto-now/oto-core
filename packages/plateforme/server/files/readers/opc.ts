// Le paquet OPC d'un fichier Office (ECMA-376 partie 2), commun au tableur et au document Word : une partie XML lue sous
// la borne de décompression du passage, les relations d'une partie et le titre des propriétés du document. Une relation
// externe (`TargetMode="External"`) n'est jamais gardée, donc jamais suivie ; une cible, `../` compris, ne se cherche que
// parmi les entrées de l'archive. Sans lui, chaque format relirait ses relations à sa façon.
import { type InflateBudget, type ZipArchive } from "./archive"
import { scanXml, XmlScanner, type XmlHandler } from "./xml"

/** Les relations internes d'une partie, par identifiant : la fin d'URI de leur type et la partie qu'elles désignent. */
export type Relationships = Map<string, { type: string; target: string }>

/** Les bornes d'une lecture, passées par le fil principal : le worker n'importe pas celles du paquet. */
export type OfficeLimits = { decompressedBytes: number; textChars: number }

/** Le plan d'un fichier Office : ce que rend le lecteur avant toute partie. */
export type OfficeOutline = { title: string; summary: string; parts: { name: string; chars: number }[] }

/** Un fichier Office ouvert dans le worker : son plan, puis le texte d'une partie à la demande. */
export type OfficeFile = { outline: () => OfficeOutline; text: (part: string) => string }

/** Lit une partie XML entière ; le handler reçoit de quoi arrêter la lecture quand il a ce qu'il lui faut. */
export function scanPart(zip: ZipArchive, part: string, budget: InflateBudget, handlerOf: (stop: () => void) => XmlHandler): void {
  let scanner: XmlScanner | null = null
  const handler = handlerOf(() => scanner?.stop())
  scanner = new XmlScanner(handler)
  scanXml((sink) => zip.stream(part, budget, sink), scanner)
}

/** Le chemin d'une cible de relation, relative au dossier de la partie source (ou absolue, `/xl/…`). */
function resolveTarget(source: string, target: string): string {
  const base = target.startsWith("/") ? [] : source.split("/").slice(0, -1)
  for (const segment of target.split("/")) {
    if (segment === "..") base.pop()
    else if (segment !== "." && segment !== "") base.push(segment)
  }
  return base.join("/")
}

/** Les relations d'une partie (`xl/_rels/workbook.xml.rels` pour `xl/workbook.xml`), par identifiant ; vides sans fichier. */
export function relationships(zip: ZipArchive, source: string, budget: InflateBudget): Relationships {
  const slash = source.lastIndexOf("/")
  const rels = `${source.slice(0, slash + 1)}_rels/${source.slice(slash + 1)}.rels`
  const found: Relationships = new Map()
  if (!zip.has(rels)) return found
  scanPart(zip, rels, budget, () => ({
    open: (name, attributes) => {
      if (name !== "Relationship" || attributes.TargetMode === "External" || !attributes.Id || !attributes.Target) return
      found.set(attributes.Id, { type: attributes.Type ?? "", target: resolveTarget(source, attributes.Target) })
    },
  }))
  return found
}

/** La cible de la première relation d'un type (`…/officeDocument`, `…/sharedStrings`), comparé à sa fin d'URI. */
export const targetOf = (rels: Relationships, type: string) => [...rels.values()].find((rel) => rel.type.endsWith(`/${type}`))?.target ?? null

/** Les parties de l'archive que désignent les relations de ces types, chacune comptée une fois. */
export const countOf = (zip: ZipArchive, rels: Relationships, types: readonly string[]): number =>
  new Set([...rels.values()].filter((rel) => types.some((type) => rel.type.endsWith(`/${type}`)) && zip.has(rel.target)).map((rel) => rel.target)).size

/** Le titre des propriétés du document (`docProps/core.xml`, `dc:title`), sans blancs autour ; `null` sans titre. */
export function coreTitle(zip: ZipArchive, part: string | null, budget: InflateBudget): string | null {
  if (part === null || !zip.has(part)) return null
  let title = ""
  let inTitle = false
  scanPart(zip, part, budget, (stop) => ({
    open: (name) => {
      inTitle = name === "title"
    },
    text: (text) => {
      if (inTitle) title += text
    },
    close: (name) => {
      if (name === "title") stop()
    },
  }))
  return title.trim() || null
}
