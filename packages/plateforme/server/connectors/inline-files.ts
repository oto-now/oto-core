// Les fichiers qu'une fonction décrite encode dans son corps JSON (`connecteurs-et-comptes.md` § Fichiers dans un corps
// JSON) : chaque identifiant d'un argument de `request.inlineFiles` devient l'objet de son gabarit, ses octets en base64
// standard (RFC 4648 § 4, avec remplissage), dans l'ordre donné, après l'objet de `first` quand il est déclaré. Les
// fichiers se lisent sous une borne, avant tout envoi (`bounded-files.ts`), et se consomment comme ceux d'un corps
// multipart (`consumeSent`). Leur contenu n'est jamais rendu, journalisé ni cité dans une erreur.
import type { CallerBytes } from "../files/caller-file"
import { boundedFiles, transitIds } from "./bounded-files"
import type { ConnectorFunctionDefinition } from "./definition"
import type { InlineItem } from "./inline-files-type"
import type { TransitFiles } from "./multipart"

/** Les valeurs qui prennent la place des arguments au corps, et les fichiers en transit qu'un envoi réussi consommera. */
export type InlineSent = { values: Record<string, unknown>; sent: string[] }

/** Le gabarit rempli : un marqueur entier devient sa valeur, toute autre valeur est une constante. */
function filled(item: InlineItem, markers: ReadonlyMap<unknown, string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, markers.get(value) ?? value]))
}

const fileMarkers = (file: CallerBytes): ReadonlyMap<unknown, string> =>
  new Map([
    ["{name}", file.name],
    ["{type}", file.mime],
    ["{base64}", Buffer.from(file.bytes).toString("base64")],
  ])

/** Les fichiers encodés d'un appel, lus et refusés avant tout envoi ; `null` pour une fonction qui n'en déclare pas. Un argument absent ne part pas. */
export async function inlineFilesFor(fn: ConnectorFunctionDefinition, files: TransitFiles | undefined, args: Record<string, unknown>): Promise<InlineSent | null> {
  const declared = fn.request.inlineFiles
  if (declared === undefined) return null
  const values: Record<string, unknown> = {}
  const sent: string[] = []
  for (const [argument, { item, first, types, maxBytes }] of Object.entries(declared)) {
    const given = args[argument]
    if (given === undefined) continue
    const ids: unknown[] = Array.isArray(given) ? given : [given]
    const read = await boundedFiles(fn, { argument, named: `the files of ${argument}`, bound: maxBytes, types }, ids, files)
    const objects = read.map((file) => filled(item, fileMarkers(file)))
    const before = first ? [filled(first.item, new Map([["{value}", String(args[first.argument])]]))] : []
    values[argument] = Array.isArray(given) ? [...before, ...objects] : objects[0]
    sent.push(...transitIds(read))
  }
  return { values, sent: [...new Set(sent)] }
}
