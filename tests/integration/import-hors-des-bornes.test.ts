// @vitest-environment node
// L'import d'une arborescence dont un fichier passe ce qu'une page ou un tableau peut porter, sur une vraie base : il est
// refusé au rapport avec quoi faire, sans rien laisser à sa place, et les autres s'importent. Sans lui, un fichier trop
// grand pourrait arrêter tout l'import, ou laisser une page vide.
import { strToU8, zipSync } from "fflate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { resolveIdentity, type Identity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import { findNode } from "../../packages/plateforme/server/nodes/lookup"
import { loadBlocks } from "../../packages/plateforme/server/nodes/store"
import { writeNodeLazily } from "../../packages/plateforme/server/nodes/write-lazy"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import { runImport } from "../../packages/plateforme/server/transfer/import"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const SUITE = "node.import_tree on files over the bounds of a page or a table"
const TOO_LONG = "too_large: too many lines; a page holds at most 300,000 characters: split it into several files"
const TOO_MANY_LINES = "too_large: 5,001 lines; 5,000 at most per import: split it into several files, each starting with the header line"

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let ada: { db: PlatformDb; identity: Identity }
  let host = ""
  const parent = `support/bornes_${hex(3)}`
  const long = strToU8("# Long\n\n" + "a\n".repeat(100_000))
  const csv = strToU8("nom;ville\n" + Array.from({ length: 5_001 }, (_, index) => `n${index};Valbrune`).join("\n"))
  const zip = zipSync({ "Base/Long.md": long, "Base/Dossier.md": long, "Base/Dossier/Note.md": strToU8("# Note\n\nUn texte."), "Base/Clients.csv": csv, "Base/Villes.csv": strToU8("ville;pays\nValbrune;France\n") })

  const context = () => ({ db: ada.db, identity: ada.identity, ctx: null, origin: `https://${host}` })
  const run = async (args: Record<string, unknown> = {}) => runImport(context() as never, await importPlan("zip", zip, "base.zip"), { source_url: "https://exemple.test/base.zip", parent, source: "base.zip", ...args } as never)
  const kindAt = async (path: string) => (await findNode(ada.db, ada.identity, `${parent}/${path}`))?.node.kind ?? null

  beforeAll(async () => {
    fx = createLocalFixtures()
    const o = await fx.buildReferenceOrg()
    host = o.host
    const user = o.people.ada
    ada = { db: fx.as(user), identity: await resolveIdentity(fx.as(user), o.host, { userId: user.id, email: user.email }) }
    await writeNodeLazily(ada.db, ada.identity, { path: parent, kind: "page", title: "Bornes", summary: "Les bornes." }, { kind: "agent", ctx: null })
  }, 180_000)

  afterAll(async () => {
    await fx?.cleanup()
  }, 120_000)

  it("should name them in a check, writing nothing", async () => {
    const { report } = await run({ check_only: true })
    expect(report.refused).toEqual([
      { path: `${parent}/base/clients`, reason: TOO_MANY_LINES },
      { path: `${parent}/base/long`, reason: TOO_LONG },
      { path: `${parent}/base/dossier`, reason: `${TOO_LONG} (its page is there for what goes under it)` },
    ])
    expect(await kindAt("base")).toBeNull()
  })

  it("should refuse them alone, leaving nothing in their place but the page that holds others", async () => {
    const { report } = await run()
    expect(report.refused.map(({ path }) => path)).toEqual([`${parent}/base/clients`, `${parent}/base/long`, `${parent}/base/dossier`])
    expect(report.created).toEqual([`${parent}/base`, `${parent}/base/dossier`, `${parent}/base/villes`, `${parent}/base/dossier/note`])
    expect(await Promise.all(["base/clients", "base/long", "base/dossier", "base/villes", "base/dossier/note"].map(kindAt))).toEqual([null, null, "page", "table", "page"])
    const dossier = await findNode(ada.db, ada.identity, `${parent}/base/dossier`)
    expect([dossier?.node.title, await loadBlocks(ada.db, dossier!.node.id, "published")]).toEqual(["Long", []])
  })

  it("should refuse a page whose links make it too long, and list a bounded number of links left as they are", async () => {
    const page = (path: string, text: string) => ({ path, kind: "page", title: path, summary: "Des liens.", blocks: Array.from({ length: 10 }, () => ({ type: "paragraph", text, data: {}, key: null })) })
    const roots = ["liens", "ailleurs", "autres"].map((name) => ({ path: name, name }))
    const outside = "[[hors/x]] ".repeat(600).trim()
    const pivot = { format: "oto-tree", version: 1, exported_at: "2026-12-01T00:00:00.000Z", source: { org: "Source", prefix: "" }, roots, nodes: [page("liens", "[[liens]] ".repeat(6_000).trim()), page("ailleurs", outside), page("autres", outside)] }
    const { report } = await runImport(context() as never, await importPlan("json", strToU8(JSON.stringify(pivot)), "liens.json"), { source_url: "https://exemple.test/liens.json", parent, source: "liens.json" } as never)
    expect(report.refused).toEqual([{ path: `${parent}/liens`, reason: expect.stringContaining("too_large: more than 1,000,000 characters; a page holds at most 300,000 characters") }])
    expect([report.orphans.length, report.notes]).toEqual([10_000, expect.arrayContaining([expect.stringContaining("More than 10,000 links point outside")])])
  })
})
