// @vitest-environment node
// L'espace d'arrivée et la validation à blanc d'un import d'arborescence (`transfert-d-arborescence.md` § Espace d'arrivée,
// § Validation à blanc), sur une vraie base : sans espace demandé, un arbre importé sous Tout le monde reste au Privé de
// son auteur, et la réponse le dit ; `space: "everyone"` l'ouvre, jamais hors de Tout le monde ; `check_only` n'écrit rien
// et dit qui verrait l'arbre, les chemins trop longs et les chemins pris ; les identifiants se relisent, l'arbre fût-il
// grand. Données inventées, aucun réseau.
import { strToU8 } from "fflate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { resolveIdentity, type Identity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import { formatResult } from "../../packages/plateforme/mcp/result"
import { treeImportArgsSchema } from "../../packages/plateforme/schemas/tree-transfer"
import { nodeLevel } from "../../packages/plateforme/server/access"
import { findNode } from "../../packages/plateforme/server/nodes/lookup"
import { writeNodeLazily } from "../../packages/plateforme/server/nodes/write-lazy"
import { nodeImportTree, setTreeFetchDeps } from "../../packages/plateforme/server/transfer/functions"
import { nodeTree } from "../../packages/plateforme/server/transfer/inspect"
import type { SourceAnswer } from "../../packages/plateforme/server/uploads-fetch"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const TIMEOUT = 180_000
const SUITE = "arrival space and dry run of a tree import"

type Session = { db: PlatformDb; identity: Identity }
type Page = { path: string; text?: string }

/** Un pivot de pages, chacune à son chemin relatif. */
const pivotOf = (pages: readonly Page[]) => ({
  format: "oto-tree",
  version: 1,
  exported_at: "2026-12-24T00:00:00Z",
  source: { org: "source" },
  roots: [{ path: pages[0].path, name: pages[0].path }],
  nodes: pages.map(({ path, text }) => ({ path, kind: "page", title: `Page ${path.slice(-40)}`, summary: "Une page inventée.", blocks: text ? [{ type: "paragraph", text, data: {}, key: null }] : [] })),
})

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let ada: Session
  let claire: Session
  let source = ""
  const shared = `annonces_${hex(3)}`

  const context = () => ({ db: ada.db, identity: ada.identity, ctx: null, origin: `https://${o.host}` })
  const write = (input: Record<string, unknown>) => writeNodeLazily(ada.db, ada.identity, input, { kind: "agent", ctx: null })
  async function importing(pages: readonly Page[], args: Record<string, unknown>) {
    source = JSON.stringify(pivotOf(pages))
    return nodeImportTree.run(context(), treeImportArgsSchema.parse({ source_url: "https://exemple.test/arbre.json", parent: shared, ...args }) as never)
  }
  const countUnder = async (path: string) => Number((await fx.admin`select count(*)::int as n from platform.nodes where org_id = ${o.org.id} and starts_with(path, ${`${path}/`})`)[0].n)

  /** Le niveau de Claire, simple membre, sur un nœud qu'Ada voit. */
  async function claireOn(path: string) {
    const found = await findNode(ada.db, ada.identity, path)
    if (!found) throw new Error(`no node ${path}`)
    return nodeLevel(claire.db, claire.identity, found.node.id)
  }

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    const session = async (person: "ada" | "claire"): Promise<Session> => {
      const user = o.people[person]
      return { db: fx.as(user), identity: await resolveIdentity(fx.as(user), o.host, { userId: user.id, email: user.email }) }
    }
    ada = await session("ada")
    claire = await session("claire")
    await write({ path: shared, kind: "page", title: "Annonces", summary: "Un dossier de Tout le monde.", space: "everyone" })
    setTreeFetchDeps({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async (): Promise<SourceAnswer> => {
        const bytes = strToU8(source)
        return { status: 200, location: null, length: bytes.byteLength, type: "application/json", body: (async function* () { yield bytes })(), discard: () => {} }
      },
    })
  }, TIMEOUT)

  afterAll(async () => {
    setTreeFetchDeps({})
    await fx?.cleanup()
  }, TIMEOUT)

  it("should keep a tree private to its author when no space is asked, and say so", async () => {
    const output = await importing([{ path: "prive", text: "Un." }, { path: "prive/note", text: "Deux." }], {})
    expect(await claireOn(`${shared}/prive/note`)).toBe(0)
    expect(output.data?.spaces).toEqual([{ path: `${shared}/prive`, space: "private" }])
    expect(output.text).toContain(`${shared}/prive: Space: your private space: only you see it.`)
    expect(output.text).toContain("No space was named")
  })

  it("should open the whole tree to the organisation when space is everyone, children included", async () => {
    const output = await importing([{ path: "ouvert", text: "Un." }, { path: "ouvert/note", text: "Deux." }], { space: "everyone" })
    expect([await claireOn(`${shared}/ouvert`), await claireOn(`${shared}/ouvert/note`)]).toEqual([1, 1])
    expect(output.data?.spaces).toEqual([{ path: `${shared}/ouvert`, space: "everyone" }])
    expect(output.text).not.toContain("No space was named")
  })

  it("should refuse space everyone under a parent outside the shared space, before writing anything", async () => {
    const own = `${shared}/prive`
    const before = await countUnder(own)
    await expect(importing([{ path: "refuse", text: "Un." }], { parent: own, space: "everyone" })).rejects.toMatchObject({ code: "invalid_arguments" })
    expect(await countUnder(own)).toBe(before)
  })

  it("should not open a private page already there, nor what it receives, when space is everyone", async () => {
    const output = await importing([{ path: "prive" }, { path: "prive/ajout", text: "Trois." }], { space: "everyone" })
    expect(output.data?.refused).toEqual([{ path: `${shared}/prive/ajout`, reason: expect.stringContaining("space everyone creates in the shared space") }])
    expect(await claireOn(`${shared}/prive`)).toBe(0)
  })

  it("should write nothing with check_only, and tell who would see the tree and the paths taken", async () => {
    const pages = [{ path: "ouvert", text: "Autre." }, { path: "ouvert/neuf", text: "Neuf." }, { path: "ouvert/neuf/sous", text: "Sous." }]
    const before = await countUnder(shared)
    const unnamed = await importing(pages, { check_only: true })
    const everyone = await importing(pages, { check_only: true, space: "everyone", collision: "overwrite" })
    expect(await countUnder(shared)).toBe(before)
    expect(unnamed.data).toMatchObject({ check_only: true, created: [`${shared}/ouvert/neuf`, `${shared}/ouvert/neuf/sous`], skipped: [{ path: `${shared}/ouvert`, reason: "already there, with content" }] })
    expect(unnamed.text).toContain("only you would see it. No space was named")
    expect(everyone.data).toMatchObject({ updated: [`${shared}/ouvert`], skipped: [] })
    expect(everyone.text).toContain("every member can read it")
  })

  it("should name every arrival path over 200 characters, parent included, the same in the dry run and in the import", async () => {
    const long = `${"a".repeat(60)}/${"b".repeat(60)}/${"c".repeat(60)}`
    const pages = [{ path: "a".repeat(60) }, { path: long.slice(0, 121) }, { path: long, text: "Trop loin." }, { path: `${long}/fin`, text: "Dessous." }]
    const checked = await importing(pages, { check_only: true })
    const done = await importing(pages, {})
    const refused = checked.data?.refused as { path: string; reason: string }[]
    // Dans la source, ces chemins tiennent : c'est le parent d'arrivée qui les fait dépasser.
    expect(refused.map(({ path }) => path)).toEqual([`${shared}/${long}`, `${shared}/${long}/fin`].filter((path) => path.length > 200))
    expect(refused[0].reason).toMatch(/^path of \d+ characters once under its parent, 200 at most/)
    expect(done.data?.refused).toEqual(refused)
    expect(done.data?.created).toEqual(checked.data?.created)
  })

  it("should give the ids of a small import, and keep the refusals and node.tree ids of a large one within what an answer carries", async () => {
    const small = await importing([{ path: "petit", text: "Un." }], {})
    const node = await findNode(ada.db, ada.identity, `${shared}/petit`)
    expect(small.data?.ids).toEqual([{ path: `${shared}/petit`, id: node?.node.id }])

    const pages = [{ path: "grand" }, ...Array.from({ length: 260 }, (_, rank) => ({ path: `grand/une_page_au_nom_plutot_long_pour_remplir_la_reponse_${rank}` }))]
    const large = await importing(pages, {})
    expect(formatResult(large, () => false).structuredContent).toMatchObject({ cut: { created: 261, ids: 261 } })
    expect(large.text).toContain(`node.tree on ${shared}/grand lists every node with its id`)
    const ids = new Set<string>()
    let from: number | undefined
    do {
      const page = await nodeTree.run(context(), { path: `${shared}/grand`, ...(from === undefined ? {} : { continue_from: from }) } as never)
      const served = formatResult(page, () => false).structuredContent as { nodes?: { id: string }[]; continue_from?: number }
      for (const { id } of served.nodes ?? []) ids.add(id)
      from = served.continue_from
    } while (from !== undefined)
    expect(ids.size).toBe(261)
  })
})
