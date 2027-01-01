// @vitest-environment node
// L'identifiant stable d'un nœud dans l'API HTTP du paquet, pour un hôte dont les écrans lisent par l'API : la page
// entière par `GET nodes/view?path=|id=`, les lectures d'un nœud par son identifiant (`nodes`, `nodes/links`,
// `nodes/export`, `nodes/revision`, `rules`, `trash/impact`), et le champ `id` dans ce que rendent l'arbre, la recherche,
// l'accueil, les liens et la duplication. Par la porte entière, `handlePlateforme`, sur la base réelle : seuls le client
// et la vérification du jeton sont remplacés ; identité, droits et services sont les vrais. Suite portable (`sqlConfigured`).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import type { TreeNode } from "../../packages/plateforme/schemas"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { ORG, PEOPLE, type Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { portable, seedWithAdmin, sqlConfigured, type SeededData } from "../helpers/sql"

// Le jeton que la porte reçoit, et le client que `createPlatformDb` lui rend pendant l'appel : celui de la personne.
const gate = vi.hoisted(() => ({ token: "gate-token", db: null as PlatformDb | null }))

vi.mock("../../packages/plateforme/server/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/db")>()
  return {
    ...original,
    createPlatformDb: vi.fn((session: Parameters<typeof original.createPlatformDb>[0]) => gate.db ?? original.createPlatformDb(session)),
  }
})

const NETWORK_TIMEOUT = 60_000
const SETUP_TIMEOUT = 180_000
/** Un identifiant bien formé qu'aucun nœud ne porte. */
const INCONNU = "0b7f3c2e-5d4a-4e8b-9c1f-2a6d8e4b7c90"

let seed: SeededData
let ref: ReferenceOrgSql

beforeAll(async () => {
  if (!sqlConfigured) return
  seed = seedWithAdmin()
  ref = await seedReferenceOrg(seed, { nodes: [{ path: "annonces", title: "Annonces", revision: 3 }] })
  await ref.addBlocks("annonces", "published", [{ type: "paragraph", text: "La grille des tarifs 2026" }])
  // « ventes/devis » cite « annonces » et un chemin sans nœud : un lien résolu, un lien sans cible.
  const [bloc] = await ref.addBlocks("ventes/devis", "published", [{ type: "paragraph", text: "Voir [[annonces]] et [[nulle_part]]." }])
  const source = ref.nodeId("ventes/devis")
  await seed.admin`
    insert into platform.links (org_id, source_node_id, source_block_id, target_path, target_node_id) values
      (${ref.org.id}, ${source}, ${bloc}, 'annonces', ${ref.nodeId("annonces")}),
      (${ref.org.id}, ${source}, ${bloc}, 'nulle_part', null)`
}, SETUP_TIMEOUT)

afterAll(async () => {
  await seed?.cleanup()
}, SETUP_TIMEOUT)

/** La porte appelée sous `person`, avec son client sur la base ; `corps` : une écriture en JSON. */
async function appel(person: Person, ressource: string, corps?: unknown) {
  gate.db = await ref.db(person)
  const origin = `https://${ref.org.host}`
  const headers: Record<string, string> = { "x-forwarded-proto": "https", origin, ...(corps === undefined ? {} : { "content-type": "application/json" }) }
  const request = new Request(`${origin}/api/platform/${ressource}`, { method: corps === undefined ? "GET" : "POST", headers, body: corps === undefined ? undefined : JSON.stringify(corps) })
  const verifyToken = async () => ({ token: gate.token, clientId: "", scopes: [], extra: { sub: ref.people[person].id, email: ref.people[person].email } })
  try {
    const response = await handlePlateforme(request, { accessToken: gate.token, host: ref.org.host, verifyToken })
    return { status: response.status, body: await response.json() }
  } finally {
    gate.db = null
  }
}

const lire = (person: Person, ressource: string) => appel(person, ressource)

/** Le refus d'un identifiant, sans l'identifiant lui-même : le même pour un nœud inconnu et pour un nœud illisible. */
function sansIdentifiant(reponse: { status: number; body: { error?: { code: string; message: string } } }, id: string) {
  return { status: reponse.status, code: reponse.body.error?.code, message: reponse.body.error?.message.replace(id, "<id>") }
}

describe.skipIf(!sqlConfigured)(portable("node reads by stable id through the HTTP API"), { timeout: NETWORK_TIMEOUT }, () => {
  it("should serve the whole page of a node by its id as by its path, each child with its id", async () => {
    const parChemin = await lire("ada", "nodes/view?path=ventes")
    const parId = await lire("ada", `nodes/view?id=${ref.nodeId("ventes")}`)

    expect(parChemin.status).toBe(200)
    expect(parId).toEqual(parChemin)
    expect(parId.body.data).toMatchObject({ id: ref.nodeId("ventes"), path: "ventes", level: 3 })
    expect(parId.body.data.children.length).toBeGreaterThan(0)
    for (const enfant of parId.body.data.children) expect(enfant.id).toBe(ref.nodeId(enfant.path))
  })

  it("should read the head, links, export, revision, rules and trash impact of a node by its id as by its path", async () => {
    const lectures: [Person, string, string][] = [
      ["claire", "nodes", "annonces"],
      ["claire", "nodes/links", "ventes/devis"],
      ["claire", "nodes/cited-by", "ventes/devis"],
      ["claire", "nodes/export", "annonces"],
      ["claire", "nodes/revision", "annonces"],
      ["claire", "rules", "ventes/devis"],
      ["ada", "trash/impact", "ventes/devis"],
    ]
    for (const [person, ressource, path] of lectures) {
      const parChemin = await lire(person, `${ressource}?path=${encodeURIComponent(path)}`)
      expect([ressource, parChemin.status]).toEqual([ressource, 200])
      expect([ressource, await lire(person, `${ressource}?id=${ref.nodeId(path)}`)]).toEqual([ressource, parChemin])
    }
  })

  it("should refuse an id the caller cannot read exactly as an unknown id, with the code of an unknown path, on every read", async () => {
    // Paul (Support) ne lit pas « ventes/devis » : son identifiant répond comme un identifiant que rien ne porte.
    const illisible = ref.nodeId("ventes/devis")
    for (const ressource of ["nodes", "nodes/view", "nodes/links", "nodes/cited-by", "nodes/export", "nodes/revision", "rules", "trash/impact"]) {
      const cache = await lire("paul", `${ressource}?id=${illisible}`)
      expect([ressource, sansIdentifiant(cache, illisible)]).toEqual([ressource, sansIdentifiant(await lire("paul", `${ressource}?id=${INCONNU}`), INCONNU)])
      expect([ressource, cache.status, cache.body.error.code]).toEqual([ressource, 404, "not_found"])
      expect([ressource, (await lire("paul", `${ressource}?path=ventes/devis`)).body.error.code]).toEqual([ressource, "not_found"])
    }
  })

  it("should require exactly one of path and id, and a well-formed id", async () => {
    for (const ressource of ["nodes", "nodes/view", "nodes/links", "nodes/cited-by", "nodes/export", "nodes/revision", "rules", "trash/impact"]) {
      expect([ressource, (await lire("ada", `${ressource}?path=annonces&id=${ref.nodeId("annonces")}`)).status]).toEqual([ressource, 400])
      expect([ressource, (await lire("ada", `${ressource}?id=pas-un-uuid`)).status]).toEqual([ressource, 400])
      expect([ressource, (await lire("ada", ressource)).status]).toEqual([ressource, 400])
    }
  })
})

describe.skipIf(!sqlConfigured)(portable("stable id in what the HTTP API lists"), { timeout: NETWORK_TIMEOUT }, () => {
  const aplatir = (noeuds: TreeNode[]): TreeNode[] => noeuds.flatMap((noeud) => [noeud, ...aplatir(noeud.children)])

  it("should give each node of the tree its id", async () => {
    const arbre = aplatir((await lire("paul", "nodes/tree")).body.data.tree)

    expect(arbre.length).toBeGreaterThan(0)
    for (const noeud of arbre) expect(noeud.id).toBe(ref.nodeId(noeud.path))
  })

  it("should give each search match and each recent content its id", async () => {
    const trouve = await lire("claire", "search?q=grille")
    expect(trouve.body.data.matches).toEqual([{ id: ref.nodeId("annonces"), path: "annonces", kind: "page", title: "Annonces", snippet: "**grille** des tarifs 2026" }])

    const lu = { org_id: ORG.id, user_id: PEOPLE.paul.id, tool: `${ref.org.prefix}_read`, target: "annonces", ts: new Date().toISOString() }
    await ref.write({ journal: [lu] })
    const recents = await lire("paul", "search/recent")
    expect(recents.body.data.matches).toContainEqual({ id: ref.nodeId("annonces"), path: "annonces", kind: "page", title: "Annonces", snippet: null })
  })

  it("should give each line of the home its id", async () => {
    const accueil = await lire("ada", "home?tab=recent&scope=org")

    expect(accueil.body.data.items.length).toBeGreaterThan(0)
    for (const ligne of accueil.body.data.items) expect(ligne.id).toBe(ref.nodeId(ligne.path))
  })

  it("should give each outgoing and incoming link the id and kind of the linked node, null for a link without target", async () => {
    const sortants = (await lire("claire", "nodes/links?path=ventes/devis")).body.data.links_out
    expect(sortants).toEqual([
      { path: "annonces", title: "Annonces", status: "ok", id: ref.nodeId("annonces"), kind: "page" },
      { path: "nulle_part", status: "missing", id: null, kind: null },
    ])

    const entrants = (await lire("claire", "nodes/links?path=annonces")).body.data.links_in
    expect(entrants).toEqual([{ path: "ventes/devis", title: "ventes/devis", id: ref.nodeId("ventes/devis"), kind: "page" }])
  })

  it("should answer a duplication with the id of the copy", async () => {
    const copie = await appel("ada", "nodes/duplicate", { path: "annonces" })

    expect(copie.status).toBe(201)
    const [ligne] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = ${copie.body.data.path}`
    expect(copie.body.data).toMatchObject({ id: ligne.id, from: "annonces", count: 1 })
  })
})
