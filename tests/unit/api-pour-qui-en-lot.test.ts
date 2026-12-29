// @vitest-environment node
// Le « pour qui » de plusieurs nœuds d'un seul tenant : l'aperçu (`GET nodes/rules/impact`), qui n'écrit rien, compte
// les personnes sans les nommer et dit ce qui bloquerait ; l'écriture (`PATCH nodes/rules`), tout ou rien, qui rend les
// règles d'avant (« Annuler ») ; un nœud illisible rendu introuvable (H68) ; 100 nœuds au plus ; une ligne de journal ;
// et un nombre d'instructions SQL qui ne dépend pas du nombre de nœuds. Par la porte entière, `handlePlateforme`, sur la
// base réelle : seuls le client et la vérification du jeton sont remplacés. Suite portable.
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import type { NodeRulesImpact, NodeRulesWritten, RuleSetInput } from "../../packages/plateforme/schemas"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { setNodesRules } from "../../packages/plateforme/server/rule-sets"
import { nodeRulesImpact } from "../../packages/plateforme/server/rule-sets-impact"
import { TEAMS, type Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { isWrite, spyDb } from "../helpers/spy-t1-b"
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

let seed: SeededData
let ref: ReferenceOrgSql

// Sous « ventes » (l'équipe Ventes la possède : Claire la gère, Léa l'écrit) : « guide » et ses sous-pages, dont « d »
// qui porte sa propre règle ; « p1 », ouverte à toute l'organisation ; « p2 », sans règle.
const PAGES = ["ventes/guide", "ventes/guide/a", "ventes/guide/b", "ventes/guide/b/c", "ventes/guide/d", "ventes/guide/d/e", "ventes/p1", "ventes/p2"]

beforeAll(async () => {
  if (!sqlConfigured) return
  seed = seedWithAdmin()
  ref = await seedReferenceOrg(seed, {
    nodes: PAGES.map((path) => ({ path, title: path.split("/").at(-1) ?? path })),
    rules: [
      { node: "ventes/p1", org: true, level: "read" },
      { node: "ventes/guide/d", team: "ventes", level: "write" },
    ],
  })
}, SETUP_TIMEOUT)

afterAll(async () => {
  await seed?.cleanup()
}, SETUP_TIMEOUT)

/** Une requête par la porte, sous `person` ; `tasks` reçoit l'écriture du journal, que le test attend. */
async function appeler(person: Person, method: "GET" | "PATCH", ressource: string, body?: unknown) {
  gate.db = await ref.db(person)
  const origin = `https://${ref.org.host}`
  const headers = { "x-forwarded-proto": "https", origin, "content-type": "application/json" }
  const request = new Request(`${origin}/api/platform/${ressource}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const verifyToken = async () => ({ token: gate.token, clientId: "", scopes: [], extra: { sub: ref.people[person].id, email: ref.people[person].email } })
  const tasks: (() => Promise<void>)[] = []
  try {
    const response = await handlePlateforme(request, { accessToken: gate.token, host: ref.org.host, verifyToken, defer: (task) => tasks.push(task) })
    await Promise.all(tasks.map((task) => task()))
    return { status: response.status, body: await response.json() }
  } finally {
    gate.db = null
  }
}

const support = () => ref.id(TEAMS.support.id)
const fermeASupport = (): RuleSetInput => ({ general: "none", teams: [{ id: support(), level: "read" }] })

function apercu(person: Person, path: string, rules: RuleSetInput | null, align: readonly string[] = []) {
  const query = new URLSearchParams({ path, rules: JSON.stringify(rules), ...(align.length > 0 ? { align: align.join(",") } : {}) })
  return appeler(person, "GET", `nodes/rules/impact?${query}`)
}

/** Les règles propres des nœuds, lues par l'administration : sujet et niveau, triées. */
async function reglesDe(paths: readonly string[]): Promise<string[]> {
  const rows = await seed.admin<{ path: string; subject: string; level: string }[]>`
    select n.path, coalesce(r.subject_team_id::text, r.subject_user_id::text, 'org') as subject, r.level
      from platform.access_rules r join platform.nodes n on n.id = r.node_id
     where n.id = any(${paths.map((path) => ref.nodeId(path))}::uuid[])`
  return rows.map((row) => `${row.path} ${row.subject} ${row.level}`).sort()
}

describe.skipIf(!sqlConfigured)(portable("GET nodes/rules/impact"), { timeout: NETWORK_TIMEOUT }, () => {
  it("should write nothing", async () => {
    const avant = await reglesDe(PAGES)
    const espion = spyDb(await ref.db("claire"))
    await nodeRulesImpact(espion.db, ref.identityOf("claire"), { path: "ventes/p1", rules: JSON.stringify(null), align: [ref.nodeId("ventes/p2")].join(",") })

    expect(espion.calls.filter(isWrite)).toEqual([])
    expect(await reglesDe(PAGES)).toEqual(avant)
  })

  it("should count who gains and who loses access, teams named, people never named", async () => {
    // Ouvrir « guide » à Support, le fermer à l'organisation : Paul gagne l'accès ; Ventes le garde.
    const ouvert = await apercu("claire", "ventes/guide", fermeASupport())
    const impact = ouvert.body.data as NodeRulesImpact

    expect(ouvert.status).toBe(200)
    expect(impact).toMatchObject({ changes: true, teams: { gained: [{ id: support(), name: "Support" }], lost: [] }, people: { gained: 1, lost: 0 }, blocked: [] })
    expect(impact.nodes).toEqual([{ id: ref.nodeId("ventes/guide"), path: "ventes/guide", title: "guide", rules: null }])
    // « a », « b » et « b/c » le suivent ; « d » a sa règle, et « d/e » suit « d ».
    expect(impact.inheriting.map((node) => node.path)).toEqual(["ventes/guide/a", "ventes/guide/b", "ventes/guide/b/c"])
    expect(impact.inheritingTotal).toBe(3)

    // Retirer la règle d'organisation de « p1 » : Paul, Marc et Théo (membre sans équipe) la perdent ; Ada (administratrice)
    // et Ventes la gardent.
    const ferme = (await apercu("claire", "ventes/p1", null)).body.data as NodeRulesImpact
    expect(ferme).toMatchObject({ changes: true, organisation: { gained: false, lost: true }, people: { gained: 0, lost: 3 } })
    expect(ferme.nodes[0].rules).toEqual({ general: "read", teams: [], people: 0 })

    const texte = JSON.stringify([impact, ferme])
    for (const person of ["ada", "claire", "lea", "paul", "marc", "t"] as const) {
      expect([person, texte.includes(ref.people[person].name), texte.includes(ref.people[person].id)]).toEqual([person, false, false])
    }
  })

  it("should list the nodes that would block, an unreadable one as unknown", async () => {
    const [annonces, faq] = [ref.nodeId("annonces"), ref.nodeId("support/faq")]
    const impact = (await apercu("claire", "ventes/p2", fermeASupport(), [ref.nodeId("ventes/p1"), annonces, faq])).body.data as NodeRulesImpact

    expect(impact.nodes.map((node) => node.path)).toEqual(["ventes/p2", "ventes/p1", "annonces"])
    expect(impact.blocked).toEqual([
      { id: annonces, path: "annonces", code: "forbidden", message: expect.stringContaining("Sharing annonces is reserved to") },
      { id: faq, path: null, code: "not_found", message: `Unknown id ${faq}.` },
    ])
    expect(JSON.stringify(impact)).not.toContain("support/")
    // Le nœud lui-même, illisible : introuvable, comme un chemin inconnu.
    expect(await apercu("claire", "support/faq", null)).toMatchObject({ status: 404, body: { error: { code: "not_found", message: "Unknown path support/faq." } } })
  })
})

describe.skipIf(!sqlConfigured)(portable("PATCH nodes/rules"), { timeout: NETWORK_TIMEOUT }, () => {
  const ALIGNES = ["ventes/p1", "ventes/p2", "ventes/guide/a"]

  it("should align N nodes, give the rules before, and write one journal line", async () => {
    const corps = { nodes: ALIGNES.map((path, rang) => (rang === 1 ? { id: ref.nodeId(path), rules: fermeASupport() } : { path, rules: fermeASupport() })) }
    const ecrit = await appeler("claire", "PATCH", "nodes/rules", corps)
    const { nodes } = ecrit.body.data as NodeRulesWritten

    expect(ecrit.status).toBe(200)
    expect(nodes.map(({ path, before, changed }) => ({ path, before, changed }))).toEqual([
      { path: "ventes/p1", before: { general: "read", teams: [], people: [] }, changed: true },
      { path: "ventes/p2", before: null, changed: true },
      { path: "ventes/guide/a", before: null, changed: true },
    ])
    expect(nodes.every((node) => JSON.stringify(node.rules) === JSON.stringify({ general: "none", teams: [{ id: support(), level: "read" }], people: [] }))).toBe(true)
    expect(await reglesDe(ALIGNES)).toEqual(ALIGNES.flatMap((path) => [`${path} ${support()} read`, `${path} org none`]).sort())
    const journal = await seed.admin<{ tool: string; target: string; is_error: boolean; args: { nodes: { path: string }[] } }[]>`
      select tool, target, is_error, args from platform.journal where org_id = ${ref.org.id} and method = 'api' and tool = 'PATCH nodes/rules' and not is_error`
    expect(journal).toHaveLength(1)
    expect(journal[0]).toMatchObject({ target: "ventes/p1", args: { nodes: ALIGNES.map((path) => ({ path })) } })

    // « Annuler » : les règles d'avant, par le même PATCH, rétablissent exactement l'état d'avant.
    const annule = await appeler("claire", "PATCH", "nodes/rules", { nodes: nodes.map(({ id, before }) => ({ id, rules: before })) })
    expect(annule.status).toBe(200)
    expect(await reglesDe(ALIGNES)).toEqual(["ventes/p1 org read"])
    // Rien à changer : rien n'est écrit.
    const encore = (await appeler("claire", "PATCH", "nodes/rules", { nodes: nodes.map(({ id, before }) => ({ id, rules: before })) })).body.data as NodeRulesWritten
    expect(encore.nodes.map((node) => node.changed)).toEqual([false, false, false])
  })

  it("should write nothing when one node cannot be managed, and name each node that blocks", async () => {
    const avant = await reglesDe([...ALIGNES, "annonces"])
    const faq = ref.nodeId("support/faq")
    const refuse = await appeler("claire", "PATCH", "nodes/rules", {
      nodes: [...ALIGNES.map((path) => ({ path, rules: fermeASupport() })), { path: "annonces", rules: fermeASupport() }, { id: faq, rules: null }],
    })

    expect(refuse.status).toBe(403)
    expect(refuse.body.error).toMatchObject({ code: "forbidden", details: { reason: "blocked" } })
    expect(refuse.body.error.details.blocked).toEqual([
      { id: ref.nodeId("annonces"), path: "annonces", code: "forbidden", message: expect.stringContaining("Sharing annonces is reserved to") },
      { id: faq, path: null, code: "not_found", message: `Unknown id ${faq}.` },
    ])
    expect(JSON.stringify(refuse.body)).not.toContain("support/")
    expect(await reglesDe([...ALIGNES, "annonces"])).toEqual(avant)
  })

  it("should refuse a manage rule from a non-administrator, and a node given twice", async () => {
    const gerer = await appeler("claire", "PATCH", "nodes/rules", { nodes: [{ path: "ventes/p2", rules: { general: null, teams: [{ id: support(), level: "manage" }] } }] })
    expect(gerer).toMatchObject({ status: 403, body: { error: { details: { blocked: [{ path: "ventes/p2", code: "forbidden" }] } } } })

    const deuxFois = await appeler("claire", "PATCH", "nodes/rules", { nodes: [{ path: "ventes/p2", rules: null }, { id: ref.nodeId("ventes/p2"), rules: null }] })
    expect(deuxFois).toMatchObject({ status: 400, body: { error: { code: "invalid_arguments", details: { blocked: [{ path: "ventes/p2", code: "invalid_arguments" }] } } } })
  })

  it("should accept 100 nodes and refuse 101", async () => {
    const cent = Array.from({ length: 100 }, () => ({ id: randomUUID(), rules: null }))
    // Cent nœuds inconnus : le schéma les admet, le plan les dit introuvables.
    expect(await appeler("claire", "PATCH", "nodes/rules", { nodes: cent })).toMatchObject({ status: 404, body: { error: { code: "not_found" } } })
    expect(await appeler("claire", "PATCH", "nodes/rules", { nodes: [...cent, { id: randomUUID(), rules: null }] })).toMatchObject({
      status: 400,
      body: { error: { code: "invalid_arguments" } },
    })
    const align = Array.from({ length: 100 }, () => randomUUID())
    expect(await apercu("claire", "ventes/p2", null, align)).toMatchObject({ status: 400, body: { error: { code: "invalid_arguments" } } })
  })
})

describe.skipIf(!sqlConfigured)(portable("nodes/rules: SQL statements"), { timeout: NETWORK_TIMEOUT }, () => {
  it("should preview and write in as many statements whatever the number of nodes", async () => {
    const pages = Array.from({ length: 60 }, (_, rang) => `ventes/p2/q${String(rang).padStart(2, "0")}`)
    // Une sous-page qui suit, dans les deux lots : la lecture de ses faits compte des deux côtés.
    await ref.addNodes([...pages, "ventes/p2/q00/r"].map((path) => ({ path })))
    const peu = ["ventes/p2/q00", "ventes/p2/q01", "ventes/p2/q02"]

    async function instructions(paths: readonly string[]): Promise<{ apercu: number; ecriture: number; ecritures: number }> {
      const lecture = spyDb(await ref.db("claire"))
      await nodeRulesImpact(lecture.db, ref.identityOf("claire"), { path: paths[0], rules: JSON.stringify(fermeASupport()), align: paths.slice(1).map((path) => ref.nodeId(path)).join(",") })
      const ecriture = spyDb(await ref.db("claire"))
      await setNodesRules(ecriture.db, ref.identityOf("claire"), { nodes: paths.map((path) => ({ path, rules: fermeASupport() })) })
      return { apercu: lecture.calls.length, ecriture: ecriture.calls.length, ecritures: ecriture.calls.filter(isWrite).length }
    }

    const [trois, soixante] = [await instructions(peu), await instructions(pages)]
    expect(soixante).toEqual(trois)
    // Aperçu : les lignes, les faits, les membres et leurs équipes, les noms des équipes, les descendants et leurs faits.
    // Écriture : les lignes, les faits, les noms des équipes, les règles relues, puis une seule écriture. Une lecture de
    // plus, des deux côtés, si une chaîne est incomplète (`node_owner`), et pour l'écriture si le lot nomme une personne.
    expect(trois).toEqual({ apercu: 7, ecriture: 5, ecritures: 1 })
  })
})
