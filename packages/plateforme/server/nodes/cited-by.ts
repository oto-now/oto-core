// `citation.cited_by` (`docs/conception/sources-d-une-page.md` § Lire) : les pages publiées qui citent une page, un fichier ou une
// adresse comme source, derrière `call` et `read`, sans outil ajouté (ADR-002). La cible se juge d'abord : une page ou un
// fichier inconnu ou illisible répond de même. Puis les pages citantes, toutes en un lot (`nodeLevels`) avant de couper : la
// réponse ne porte que celles que l'appelant lit, et ne dit rien des autres. Sans lui, `read` n'en montre que vingt, et rien
// ne retrouve ce qui dépend d'un fichier ou d'une adresse. `nodeCitedBy` sert à l'écran la suite de la même liste, par la même lecture.
import * as z from "zod/v4"
import type { NodeCitedByView } from "../../schemas/node-gestures"
import { nodePathSchema } from "../../schemas/nodes"
import { addressTarget } from "../../schemas/sources"
import { nodeLevels } from "../access"
import { defineFunction, type FunctionContext, type FunctionOutput } from "../catalog/define"
import type { PlatformDb } from "../db"
import { inTransaction, invalidInput, PlatformError } from "../errors"
import { readableFile } from "../files/service"
import type { Identity } from "../identity"
import { pageOf } from "../transfer/inspect"
import { formatCount } from "./document"
import { LINKS_SHOWN } from "./limits"
import { readablePages } from "./link-lines"
import { findTarget, nodeAddress } from "./lookup"
import { orgFileOf, orgHosts } from "./sources"

const citedByArgsSchema = z
  .strictObject({
    path: nodePathSchema.optional().describe("The page cited, e.g. reunions/2026_12_10_comite."),
    file: z.string().trim().min(1).max(100).optional().describe("The id of the file cited: the end of its /f/<id> address."),
    url: z.string().trim().min(1).max(2_000).optional().describe("The https address cited, e.g. https://drive.example.com/d/abc."),
    continue_from: z.number().int().min(0).optional().describe("The value given by a previous answer that stopped before the end (default: from the start)."),
  })
  .superRefine(({ path, file, url }, context) => {
    if ([path, file, url].filter((one) => one !== undefined).length !== 1) context.addIssue({ code: "custom", message: "Give one of path, file or url.", path: ["path"] })
  })

type Args = z.infer<typeof citedByArgsSchema>

/** La cible lue pour l'appelant : la colonne qui la porte dans `citations`, et son nom dans la réponse. */
type Target = { nodeId?: string; fileId?: string; url?: string; name: string }

async function fileTarget(db: PlatformDb, identity: Identity, id: string): Promise<Target> {
  const file = await readableFile(db, identity, id)
  return { fileId: file.id, name: `the file ${file.name}` }
}

/**
 * La cible demandée, si l'appelant la lit ; sinon le refus d'une cible inconnue. Une adresse n'est jamais inconnue : elle se
 * cherche sous la forme gardée, sans être ouverte ; celle d'un fichier de l'organisation se lit comme ce fichier, comme à l'écriture.
 */
async function targetOf(db: PlatformDb, identity: Identity, { path, file, url }: Args): Promise<Target> {
  if (path !== undefined) {
    const { node } = await findTarget(db, identity, { path })
    return { nodeId: node.id, name: node.path }
  }
  if (file !== undefined) return fileTarget(db, identity, file)
  const read = addressTarget(url ?? "")
  if ("problem" in read) throw new PlatformError("invalid_arguments", "url is not an address a page can cite: https, 500 bytes at most, without a user name or a password.")
  if (read.kind === "file") return fileTarget(db, identity, read.id)
  const own = orgFileOf(read.url, await inTransaction(db, "citations: domains", (sql) => orgHosts(sql, identity.org.id)))
  return own ? fileTarget(db, identity, own) : { url: read.url, name: read.url }
}

/** Les pages publiées qui citent la cible et que l'appelant lit, chacune une fois, triées par chemin. */
async function citingPages(db: PlatformDb, identity: Identity, target: Target) {
  const org = identity.org.id
  return inTransaction(db, "citations: cited by", async (sql) => {
    const rows = await sql<{ node_id: string }[]>`
      select distinct node_id from platform.citations
       where org_id = ${org} and state = 'published'
         and (target_node_id = ${target.nodeId ?? null} or target_file_id = ${target.fileId ?? null} or target_url = ${target.url ?? null})`
    const ids = rows.map((row) => row.node_id)
    return readablePages(sql, org, ids, await nodeLevels(db, identity, ids))
  })
}

const screenPageSchema = z.object({ continue_from: z.coerce.number().int().min(0).default(0) })

/**
 * Une tranche des pages qui citent un nœud comme source, pour l'écran (`GET nodes/cited-by?path=|id=&continue_from=`) : aussi
 * longue que la première, que sert `GET nodes/links`, au même ordre et au même total. Un nœud inconnu ou illisible : `not_found`.
 */
export async function nodeCitedBy(db: PlatformDb, identity: Identity, input: unknown): Promise<NodeCitedByView> {
  const address = nodeAddress(input)
  const parsed = screenPageSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const from = parsed.data.continue_from
  return inTransaction(db, "nodes: cited by", async () => {
    const { node } = await findTarget(db, identity, address)
    const all = await citingPages(db, identity, { nodeId: node.id, name: node.path })
    const next = from + LINKS_SHOWN
    return { total: all.length, pages: all.slice(from, next), ...(next < all.length ? { continue_from: next } : {}) }
  })
}

async function runCitedBy({ db, identity }: FunctionContext, args: Args): Promise<FunctionOutput> {
  const target = await targetOf(db, identity, args)
  const all = (await citingPages(db, identity, target)).map(({ path, title }) => ({ path, title }))
  if (all.length === 0) return { text: `No page that you can read cites ${target.name} as a source.`, data: { total: 0, pages: [] } }
  const from = args.continue_from ?? 0
  const pages = pageOf(all, from, (page) => page)
  const next = from + pages.length < all.length ? from + pages.length : null
  const head = `Pages that you can read and that cite ${target.name} as a source (${formatCount(all.length)}${next === null ? "" : `, ${from + 1} to ${next} here`}):`
  const tail = next === null ? [] : [`Call citation.cited_by again with continue_from ${next} for the next ones.`]
  return { text: [head, ...pages.map((page) => `- ${page.path} — ${page.title}`), ...tail].join("\n"), data: { total: all.length, pages, ...(next === null ? {} : { continue_from: next }) } }
}

export const citationCitedBy = defineFunction({
  name: "citation.cited_by",
  connector: "citation",
  class: "read",
  origin: "paquet",
  description:
    "Lists the published pages that cite a page, a file or an https address as their source, among those you can read, sorted by path: 200 per answer at most, fewer when their paths are long, continue_from for the next ones. Use it to find what was written from a transcript, a file or a document before you change, replace or remove it. It follows the sources a page declares, not the links in its text: read shows those. In French: pages qui citent une source, ce qui dépend d'un fichier.",
  schema: citedByArgsSchema,
  examples: [{ path: "reunions/2026_12_10_comite" }, { url: "https://drive.example.com/d/abc" }],
  refusals: [
    "None of path, file and url, or more than one.",
    "An unknown page or file, or one you cannot read: the same refusal.",
    "An address that is not https, is over 500 bytes, or holds a user name or a password.",
  ],
  run: runCitedBy,
})
