// @vitest-environment node
// L'historique des versions d'un contenu sur une vraie base : la liste (de la plus récente à la plus ancienne, auteur,
// porte, ligne de résumé, portée d'un bloc, pages), l'écart d'une version à la précédente, et le retour à une version
// (`restoreRevision`), publié comme une révision de plus, refusé sans le droit d'écrire, sur un tableau, sur une
// révision périmée et sur un brouillon ouvert ; le retour d'un seul bloc, le reste de la page inchangé, sa place dite
// avant, sa clé reprise seulement si elle est libre, un second retour du même bloc refusé. Suite portable.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { nodesRoutes } from "../../packages/plateforme/api/nodes"
import type { Route } from "../../packages/plateforme/api/handler"
import { nodeHistory, nodeHistoryDiff } from "../../packages/plateforme/server/nodes/history"
import { restoreRevision } from "../../packages/plateforme/server/nodes/restore"
import { loadBlocks } from "../../packages/plateforme/server/nodes/store"
import { writeNode } from "../../packages/plateforme/server/nodes/write"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { portable, seedWithAdmin, spyDb, sqlConfigured, writesOf, type SeededData } from "../helpers/sql"

const TIMEOUT = 60_000

describe.skipIf(!sqlConfigured)(portable("the version history of a node"), { timeout: TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed, { rules: [{ node: "ventes", org: true, level: "read" }] })
  }, TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, TIMEOUT)

  const as = async (person: Person) => ({ db: await ref.db(person), identity: ref.identityOf(person) })
  const write = async (person: Person, input: Record<string, unknown>, origin: Parameters<typeof writeNode>[3] = { kind: "human" }) => {
    const { db, identity } = await as(person)
    return writeNode(db, identity, input, origin)
  }
  const published = async (path: string) => {
    const [node] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    const { db } = await as("claire")
    return (await loadBlocks(db, node.id, "published")).map((block) => ({ id: block.id, type: block.type, text: block.text }))
  }
  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: { code: string; message: string; details?: { reason?: unknown } }) => ({ code: error.code, message: error.message, reason: error.details?.reason }),
    )
  /** La référence d'un bloc dans une opération d'écriture, sans clé : les 8 premiers chiffres de son identifiant. */
  const refOf = (block: { id: string | null }) => (block.id ?? "").replace(/-/g, "").slice(0, 8)

  /** Trois versions : A et B (1), A changé (2), B retiré et C ajouté par un assistant (3). */
  async function threeVersions(path: string) {
    await write("claire", { path, title: "Historique", summary: "Trois versions.", ops: [{ op: "add_section", section: "A", text: "a1" }, { op: "add_section", section: "B", text: "b1" }] })
    await write("claire", { path, base_revision: 1, ops: [{ op: "replace_text", section: "A", find: "a1", text: "a2" }] })
    await write("claire", { path, base_revision: 2, ops: [{ op: "delete_section", section: "B" }, { op: "add_section", section: "C", text: "c1" }] }, { kind: "agent", ctx: null })
  }

  it("should restore a version as a new revision, keeping the ids of the blocks it still has and deleting those created after it", async () => {
    const path = "ventes/hist_restore"
    await threeVersions(path)
    const before = await published(path)
    const { db, identity } = await as("claire")
    const restored = await restoreRevision(db, identity, { path, revision: 1, base_revision: 3 })
    expect(restored.data).toEqual({ path, revision: 4, restored: 1 })
    const after = await published(path)
    expect(after.map(({ type, text }) => ({ type, text }))).toEqual([
      { type: "heading", text: "A" },
      { type: "paragraph", text: "a1" },
      { type: "heading", text: "B" },
      { type: "paragraph", text: "b1" },
    ])
    // A et son texte gardent leur identifiant ; C, créé après la version 1, est parti.
    expect(after.slice(0, 2).map((block) => block.id)).toEqual(before.slice(0, 2).map((block) => block.id))
    const created = before.filter((block) => block.text === "C" || block.text === "c1").map((block) => block.id)
    expect(after.filter((block) => created.includes(block.id))).toEqual([])
  })

  it("should restore one block alone as a new revision, the rest of the page unchanged, and bring back a block deleted since", async () => {
    const path = "ventes/hist_bloc"
    await write("claire", { path, title: "Historique", summary: "Trois versions.", ops: [{ op: "add_section", section: "A", text: "a1" }, { op: "add_section", section: "B", text: "b1" }] })
    await write("claire", { path, base_revision: 1, ops: [{ op: "replace_text", section: "A", find: "a1", text: "a2" }] })
    const second = await published(path)
    await write("claire", { path, base_revision: 2, ops: [{ op: "delete_section", section: "B" }, { op: "add_section", section: "C", text: "c1" }] })
    const third = await published(path)
    const { db, identity } = await as("claire")
    // Le texte de A revient à la version 1 ; la section C, ajoutée depuis, reste.
    const restored = await restoreRevision(db, identity, { path, revision: 1, base_revision: 3, block: second[1].id })
    expect(restored.data).toEqual({ path, revision: 4, restored: 1 })
    const fourth = await published(path)
    expect(fourth.map(({ text }) => text)).toEqual(["A", "a1", "C", "c1"])
    expect(fourth.map(({ id }) => id)).toEqual(third.map(({ id }) => id))
    // b1, retiré avec sa section B à la version 3 ; le bloc qui le précédait (B) n'existe plus : il revient en fin de page.
    const back = await restoreRevision(db, identity, { path, revision: 2, base_revision: 4, block: second[3].id })
    expect(back.data).toEqual({ path, revision: 5, restored: 2 })
    expect((await published(path)).map(({ text }) => text)).toEqual(["A", "a1", "C", "c1", "b1"])
  })

  it("should say in a block's history whether the block is still in the published page, even when the current revision has no snapshot", async () => {
    const path = "ventes/hist_bloc_retire"
    await write("claire", { path, title: "Historique", summary: "Trois versions.", ops: [{ op: "add_section", section: "A", text: "a1" }, { op: "add_section", section: "B", text: "b1" }] })
    const first = await published(path)
    await write("claire", { path, base_revision: 1, ops: [{ op: "delete_section", section: "B" }] })
    const { db, identity } = await as("claire")
    const deleted = async () =>
      [
        (await nodeHistory(db, identity, { path, block: first[3].id })).block_deleted,
        (await nodeHistory(db, identity, { path, block: first[1].id })).block_deleted,
        (await nodeHistory(db, identity, { path })).block_deleted,
      ]
    expect(await deleted()).toEqual([true, false, undefined])
    // Sans l'instantané de la révision courante, la présence se lit dans les blocs publiés.
    await seed.admin`delete from platform.node_versions v using platform.nodes n where v.node_id = n.id and n.org_id = ${ref.org.id} and n.path = ${path} and v.revision = 2`
    expect(await deleted()).toEqual([true, false, undefined])
  })

  it("should say in a deleted block's history where a restore of each version puts it back: after the block before it, first, or last", async () => {
    const path = "ventes/hist_bloc_place"
    await write("claire", { path, title: "Historique", summary: "Trois retraits.", ops: [{ op: "add_section", section: "A", text: "a1" }, { op: "add_section", section: "B", text: "b1" }] })
    const [headingA, , headingB, b1] = await published(path)
    await write("claire", { path, base_revision: 1, ops: [{ op: "delete_block", block: refOf(b1) }, { op: "delete_block", block: refOf(headingA) }] })
    const { db, identity } = await as("claire")
    const places = async (block: { id: string | null }) => (await nodeHistory(db, identity, { path, block: block.id ?? "" })).entries.map((entry) => [entry.revision, entry.block_place])
    // b1 suivait le titre B, encore là ; le titre A était le premier bloc.
    expect([await places(b1), await places(headingA)]).toEqual([
      [
        [2, undefined],
        [1, { at: "after", excerpt: "B" }],
      ],
      [
        [2, undefined],
        [1, { at: "start" }],
      ],
    ])
    // Le titre B retiré à son tour, b1 reviendrait en fin de page ; un bloc encore dans la page n'a pas de place à dire.
    await write("claire", { path, base_revision: 2, ops: [{ op: "delete_block", block: refOf(headingB) }] })
    expect((await places(b1)).at(-1)).toEqual([1, { at: "end" }])
    expect((await nodeHistory(db, identity, { path, block: (await published(path))[0].id ?? "" })).entries.every((entry) => entry.block_place === undefined)).toBe(true)
    // L'extrait se lit selon le type du bloc précédent : un lien par son libellé, sans libellé par son chemin, sans
    // marqueurs de titre ; le premier élément d'une liste, le résumé d'un repli, la légende d'une image ; un bloc sans
    // texte lisible par son type. Chaque bloc « x » suit le bloc lu ; `insert_after` sans ancre pose en tête.
    const lu = "ventes/hist_bloc_extrait"
    const bloc = (input: Record<string, unknown>) => ({ op: "insert_after", input })
    const x = (rang: number) => bloc({ type: "paragraph", text: `x${rang}` })
    const image = "https://example.com/plan.png"
    const lus = [
      bloc({ type: "paragraph", text: "## Voir [[ventes/guide|Le guide]] et [[ventes/tarifs]]" }),
      bloc({ type: "list", data: { items: ["Voir [[ventes/guide|Le guide]]", "Second point"] } }),
      bloc({ type: "toggle", text: "Le détail.", data: { summary: "Détails du tarif" } }),
      bloc({ type: "image", data: { src: image } }),
      bloc({ type: "divider" }),
      bloc({ type: "image", text: "Plan du site", data: { src: image } }),
      bloc({ type: "code", text: "const tarif = 120", data: { language: "ts" } }),
      bloc({ type: "callout", text: "" }),
    ]
    const ops = lus.flatMap((precedent, rang) => [precedent, x(rang)]).reverse()
    await write("claire", { path: lu, title: "Extrait", summary: "Un extrait lu.", ops })
    const suivants = (await published(lu)).filter((block) => /^x\d$/.test(block.text ?? ""))
    await write("claire", { path: lu, base_revision: 1, ops: suivants.map((block) => ({ op: "delete_block", block: refOf(block) })) })
    const placeDe = async (block: { id: string | null }) => (await nodeHistory(db, identity, { path: lu, block: block.id ?? "" })).entries.at(-1)?.block_place
    expect(await Promise.all(suivants.map(placeDe))).toEqual([
      { at: "after", excerpt: "Voir Le guide et ventes/tarifs" },
      { at: "after", excerpt: "Voir Le guide" },
      { at: "after", excerpt: "Détails du tarif" },
      { at: "after", kind: "image" },
      { at: "after", kind: "divider" },
      { at: "after", excerpt: "Plan du site" },
      { at: "after", kind: "code" },
      { at: "after", kind: "callout" },
    ])
  })

  it("should bring a deleted block back without its key when another block of the page holds it now, and refuse to bring it back a second time", async () => {
    const path = "ventes/hist_bloc_cle"
    const tarif = (text: string) => ({ op: "insert_after", input: { type: "paragraph", text, key: "tarif" } })
    await write("claire", { path, title: "Historique", summary: "Une clé reprise.", ops: [tarif("Tarif : 100 euros."), { op: "add_section", section: "A", text: "a1" }] })
    const [first] = await published(path)
    await write("claire", { path, base_revision: 1, ops: [{ op: "delete_block", block: "tarif" }] })
    await write("claire", { path, base_revision: 2, ops: [tarif("Tarif : 120 euros.")] })
    const { db, identity } = await as("claire")
    const back = await restoreRevision(db, identity, { path, revision: 1, base_revision: 3, block: first.id })
    expect(back.data).toEqual({ path, revision: 4, restored: 1 })
    const [node] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    const keys = await seed.admin<{ text: string; key: string | null }[]>`
      select text, key from platform.blocks where node_id = ${node.id} and state = 'published' and type = 'paragraph' order by position`
    expect(keys).toEqual([
      { text: "Tarif : 100 euros.", key: null },
      { text: "Tarif : 120 euros.", key: "tarif" },
      { text: "a1", key: null },
    ])
    // Relu sur la révision 4, l'ancien identifiant est toujours absent : un second retour en ferait un autre exemplaire.
    expect(await failure(restoreRevision(db, identity, { path, revision: 1, base_revision: 4, block: first.id }))).toMatchObject({ code: "conflict", reason: "already_in_page" })
    expect((await published(path)).filter((block) => block.text === "Tarif : 100 euros.")).toHaveLength(1)
    // Un titre du même texte n'est pas le paragraphe retiré, et un séparateur n'a pas de texte qui le reconnaisse : les
    // deux retours passent.
    const voisins = "ventes/hist_bloc_voisins"
    const debut = (input: Record<string, unknown>) => ({ op: "insert_after", input })
    await write("claire", {
      path: voisins,
      title: "Historique",
      summary: "Des voisins semblables.",
      ops: [{ op: "add_section", section: "Tarifs", text: "a1" }, debut({ type: "divider" }), debut({ type: "divider" }), debut({ type: "paragraph", text: "Tarifs" })],
    })
    const [paragraphe, separateur] = await published(voisins)
    await write("claire", { path: voisins, base_revision: 1, ops: [{ op: "delete_block", block: refOf(paragraphe) }, { op: "delete_block", block: refOf(separateur) }] })
    expect((await restoreRevision(db, identity, { path: voisins, revision: 1, base_revision: 2, block: paragraphe.id })).data.revision).toBe(3)
    expect((await restoreRevision(db, identity, { path: voisins, revision: 1, base_revision: 3, block: separateur.id })).data.revision).toBe(4)
    expect((await published(voisins)).map(({ type, text }) => [type, text])).toEqual([
      ["paragraph", "Tarifs"],
      ["divider", null],
      ["heading", "Tarifs"],
      ["paragraph", "a1"],
      // Son précédent, le paragraphe, est revenu sous un identifiant neuf : le séparateur revient en fin de page.
      ["divider", null],
    ])
  })

  it("should refuse to restore a block the version has not, or one that already has its content", async () => {
    const path = "ventes/hist_bloc_refus"
    await threeVersions(path)
    const [, a2, c] = await published(path)
    const { db, identity } = await as("claire")
    expect(await failure(restoreRevision(db, identity, { path, revision: 1, base_revision: 3, block: c.id }))).toMatchObject({ code: "invalid_arguments" })
    expect(await failure(restoreRevision(db, identity, { path, revision: 2, base_revision: 3, block: a2.id }))).toMatchObject({ code: "invalid_arguments" })
  })

  it("should refuse a restore without the right to write, before any write", async () => {
    const path = "ventes/hist_lecteur"
    await threeVersions(path)
    const [, a2] = await published(path)
    const { db, sent } = spyDb(await ref.db("paul"))
    expect(await failure(restoreRevision(db, ref.identityOf("paul"), { path, revision: 1, base_revision: 3 }))).toMatchObject({ code: "forbidden" })
    expect(await failure(restoreRevision(db, ref.identityOf("paul"), { path, revision: 1, base_revision: 3, block: a2.id }))).toMatchObject({ code: "forbidden" })
    expect(writesOf(sent)).toEqual([])
    expect(sent.some((query) => query.target === "open_draft")).toBe(false)
  })

  it("should refuse a restore on a table, on a stale revision, on the current revision and over an open draft", async () => {
    const path = "ventes/hist_refus"
    await threeVersions(path)
    const { db, identity } = await as("claire")
    expect(await failure(restoreRevision(db, identity, { path, revision: 1, base_revision: 2 }))).toMatchObject({ code: "stale_revision" })
    expect(await failure(restoreRevision(db, identity, { path, revision: 3, base_revision: 3 }))).toMatchObject({ code: "invalid_arguments" })
    const [, a2] = await published(path)
    await write("claire", { path, base_revision: 3, ops: [{ op: "append", section: "A", text: "en attente" }], publish: false })
    expect(await failure(restoreRevision(db, identity, { path, revision: 1, base_revision: 3 }))).toMatchObject({ code: "conflict", reason: "draft_open" })
    expect(await failure(restoreRevision(db, identity, { path, revision: 1, base_revision: 3, block: a2.id }))).toMatchObject({ code: "conflict", reason: "draft_open" })
    await write("claire", {
      path: "ventes/hist_tableau",
      title: "Tableau",
      summary: "Un tableau.",
      kind: "table",
      header: { key: "nom", columns: [{ name: "nom", type: "text" }] },
    })
    await write("claire", { path: "ventes/hist_tableau", base_revision: 1, title: "Tableau renommé" })
    expect(await failure(restoreRevision(db, identity, { path: "ventes/hist_tableau", revision: 1, base_revision: 2 }))).toMatchObject({ code: "invalid_arguments" })
  })

  it("should refuse a restore over a draft opened during the call, under the draft's lock, and keep that draft", async () => {
    // La course : un brouillon s'ouvre, dans une autre transaction (la connexion d'administration), juste avant que le
    // retour n'ouvre le sien (`before` de l'espion) ; lu hors du verrou, le brouillon absent laissait le retour le publier.
    const path = "ventes/hist_course"
    await threeVersions(path)
    const [node] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    let armed = true
    const { db } = spyDb(await ref.db("claire"), {
      before: async (query) => {
        if (!armed || query.target !== "open_draft") return
        armed = false
        await seed.admin`select created from platform.open_draft(${node.id})`
      },
    })
    expect(await failure(restoreRevision(db, ref.identityOf("claire"), { path, revision: 1, base_revision: 3 }))).toMatchObject({ code: "conflict" })
    const [after] = await seed.admin<{ revision: number; drafts: number }[]>`
      select n.revision, (select count(*)::int from platform.node_drafts d where d.node_id = n.id) as drafts from platform.nodes n where n.id = ${node.id}`
    expect(after).toEqual({ revision: 3, drafts: 1 })
  })

  it("should journal a restore as a write of its path, through POST nodes/restore", async () => {
    const path = "ventes/hist_journal"
    await threeVersions(path)
    const route = [nodesRoutes.POST ?? []].flat().find((one: Route) => one.fixed?.[0] === "restore")
    const { db, identity } = await as("claire")
    const request = new Request("https://acme.test/api/platform/nodes/restore", { method: "POST" })
    const body = { path, revision: 2, base_revision: 3 }
    const result = await route?.handle({ db, identity, request, params: ["restore"], body, origin: "https://acme.test", holder: "web", linkOrigin: "https://acme.test" })
    expect(result).toMatchObject({ status: 200, data: { path, revision: 4, restored: 2 }, journal: { target: path } })
  })

  it("should list the versions newest first, with their author and what they changed, a block's alone and by page", async () => {
    const path = "ventes/hist_liste"
    await threeVersions(path)
    const { db, identity } = await as("lea")
    const view = await nodeHistory(db, identity, { path })
    // La version écrite par l'assistant de Claire se lit à son nom, sans porte servie.
    expect(view.entries).toEqual([
      { revision: 3, at: expect.any(String), author: { name: "Claire Morel" }, summary: expect.objectContaining({ added: 2, deleted: 2, changed: 0 }) },
      { revision: 2, at: expect.any(String), author: { name: "Claire Morel" }, summary: expect.objectContaining({ changed: 1, section: null }) },
      { revision: 1, at: expect.any(String), author: { name: "Claire Morel" }, summary: expect.objectContaining({ created: true }) },
    ])
    expect(view.next).toBeNull()
    const blockA = (await published(path))[1].id ?? ""
    expect((await nodeHistory(db, identity, { path, block: blockA })).entries.map((entry) => entry.revision)).toEqual([2, 1])
    // Vingt et une versions : une page de vingt, puis la dernière sous son curseur.
    for (let revision = 3; revision < 21; revision++) await write("claire", { path, base_revision: revision, ops: [{ op: "replace_text", section: "A", find: `a${revision - 1}`, text: `a${revision}` }] })
    const page = await nodeHistory(db, identity, { path })
    expect([page.entries.length, page.next]).toEqual([20, 2])
    expect((await nodeHistory(db, identity, { path, cursor: "2" })).entries.map((entry) => entry.revision)).toEqual([1])
  })

  it("should serve what a version changed against the previous one, and refuse a node the person cannot read", async () => {
    const path = "ventes/hist_ecart"
    await threeVersions(path)
    const { db, identity } = await as("lea")
    const changed = await nodeHistoryDiff(db, identity, { path, revision: "2" })
    expect(changed).toMatchObject({ revision: 2, previous: 1, header: {}, total: 1, blocks: [{ change: "changed", section: "A", before: "a1", after: "a2" }] })
    const third = await nodeHistoryDiff(db, identity, { path, revision: "3" })
    expect(third.blocks.map(({ change, before, after }) => ({ change, before, after }))).toEqual([
      { change: "added", before: null, after: "## C" },
      { change: "added", before: null, after: "c1" },
      { change: "deleted", before: "## B", after: null },
      { change: "deleted", before: "b1", after: null },
    ])
    await write("claire", { path: "private/claire/hist_prive", title: "Privé", summary: "À moi.", ops: [{ op: "add_section", section: "S", text: "t" }] })
    const paul = spyDb(await ref.db("paul"))
    expect(await failure(nodeHistory(paul.db, ref.identityOf("paul"), { path: "private/claire/hist_prive" }))).toMatchObject({ code: "not_found" })
    expect(paul.sent.some((query) => query.target === "node_versions")).toBe(false)
  })
})
