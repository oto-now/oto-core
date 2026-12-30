// @vitest-environment node
// Les listes filtrées de l'API de l'écran, pour un hôte dont les écrans lisent par l'API : l'accueil (`GET home` : sous-arbre,
// genres, auteur, taille de page, et le nom de l'auteur de la dernière modification dans chaque ligne), les procédures
// utiles (`GET home/procedures`) et la recherche (`GET search` : genre, sous-arbre, nombre de nœuds). Une racine illisible
// ou inconnue est refusée comme un chemin inconnu (H68) ; aucun nœud illisible n'entre dans une liste ; sans les nouveaux
// paramètres, la réponse est celle d'avant, le nom de l'auteur en plus ; le nombre d'instructions SQL ne dépend pas de la
// taille de l'organisation. Par la porte entière, `handlePlateforme`, sur la base réelle : seuls le client et la
// vérification du jeton sont remplacés. Suite portable.
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import type { HomeContent, UsefulProcedure } from "../../packages/plateforme/schemas"
import type { SearchResults } from "../../packages/plateforme/schemas/search"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { homeContents } from "../../packages/plateforme/server/home-contents"
import { trashNode } from "../../packages/plateforme/server/nodes/trash"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { spyDb } from "../helpers/spy-t1-b"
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

beforeAll(async () => {
  if (!sqlConfigured) return
  seed = seedWithAdmin()
  ref = await seedReferenceOrg(seed, {
    nodes: [
      { path: "ventes/grille", title: "Grille des prix" },
      { path: "ventes/relance", kind: "procedure", title: "Relancer sur les prix" },
      { path: "ventes/devis/prix", title: "Prix du devis" },
      { path: "ventes/zone/prix", title: "Prix de la zone" },
      { path: "ventes/brouillon", kind: "procedure", title: "Procédure en brouillon", status: "draft" },
      { path: "ventes/jetee", title: "Jetée" },
      { path: "annonces/prix", title: "Prix annoncés" },
      { path: "support/prix", kind: "procedure", title: "Prix du support" },
    ],
  })
  // Les derniers auteurs, du plus ancien au plus récent (`updated_at` posé par la base à chaque mise à jour) : la zone et
  // le support (Paul, puis Claire), les annonces (Paul), la relance (Paul), le devis (Léa), la grille (Claire).
  const auteurs: [string, Person][] = [
    ["ventes/zone/prix", "paul"],
    ["support/prix", "claire"],
    ["annonces/prix", "paul"],
    ["ventes/relance", "paul"],
    ["ventes/devis/prix", "lea"],
    ["ventes/grille", "claire"],
  ]
  for (const [path, person] of auteurs) await seed.admin`update platform.nodes set updated_by = ${ref.people[person].id} where id = ${ref.nodeId(path)}`
  await trashNode(await ref.db("claire"), ref.identityOf("claire"), { path: "ventes/jetee" })
}, SETUP_TIMEOUT)

afterAll(async () => {
  await seed?.cleanup()
}, SETUP_TIMEOUT)

/** `GET /api/platform/<ressource>` par la porte, sous `person`, avec son client sur la base (ou `db`, un espion). */
async function lire(person: Person, ressource: string, db?: PlatformDb) {
  gate.db = db ?? (await ref.db(person))
  const origin = `https://${ref.org.host}`
  const request = new Request(`${origin}/api/platform/${ressource}`, { method: "GET", headers: { "x-forwarded-proto": "https", origin } })
  const verifyToken = async () => ({ token: gate.token, clientId: "", scopes: [], extra: { sub: ref.people[person].id, email: ref.people[person].email } })
  try {
    const response = await handlePlateforme(request, { accessToken: gate.token, host: ref.org.host, verifyToken })
    return { status: response.status, body: await response.json() }
  } finally {
    gate.db = null
  }
}

const accueil = async (person: Person, query: string): Promise<{ items: HomeContent[]; hasMore: boolean }> => (await lire(person, `home?${query}`)).body.data
const chemins = (items: { path: string }[]) => items.map((item) => item.path)
const sousVentes = (path: string) => path === "ventes" || path.startsWith("ventes/")
/** Ce que Léa ne lit pas : Support et sa zone dans Ventes. */
const illisiblePourLea = (path: string) => path.startsWith("support") || path.startsWith("ventes/zone")
const NON_TROUVE = { status: 404, body: { error: { code: "not_found" } } }
const REFUS = { status: 400, body: { error: { code: "invalid_arguments" } } }

describe.skipIf(!sqlConfigured)(portable("GET home: the line and the page without the new parameters"), { timeout: NETWORK_TIMEOUT }, () => {
  it("should add to each line the name its page already shows, and nothing else", async () => {
    const { items } = await accueil("lea", "tab=recent&scope=org")
    for (const item of items) expect(Object.keys(item).sort()).toEqual(["at", "id", "kind", "path", "space", "title", "updatedByName"])
    const grille = items.find((item) => item.path === "ventes/grille")
    expect(grille?.updatedByName).toBe("Claire Morel")
    expect((await lire("lea", "nodes/view?path=ventes/grille")).body.data.updatedByName).toBe(grille?.updatedByName)
    expect(items.find((item) => item.path === "annonces")?.updatedByName).toBeNull()
  })

  it("should serve the same page as with the defaults written out", async () => {
    for (const tab of ["recent", "viewed"]) {
      expect(await accueil("lea", `tab=${tab}&scope=org&offset=0`)).toEqual(await accueil("lea", `tab=${tab}&scope=org&offset=0&limit=20`))
    }
  })
})

describe.skipIf(!sqlConfigured)(portable("GET home?root=&kinds=&author=&limit="), { timeout: NETWORK_TIMEOUT }, () => {
  it("should keep the subtree of a node she reads, that node included, never what she cannot read under it", async () => {
    const { items } = await accueil("lea", "tab=recent&scope=org&root=ventes")
    expect(chemins(items).every(sousVentes)).toBe(true)
    expect(chemins(items)).toEqual(expect.arrayContaining(["ventes", "ventes/grille", "ventes/devis/prix", "ventes/relance"]))
    expect(chemins(items).some(illisiblePourLea)).toBe(false)
    // La racine `guide` vaut tout l'arbre.
    expect(await accueil("lea", "tab=recent&scope=org&root=guide")).toEqual(await accueil("lea", "tab=recent&scope=org"))
  })

  it("should refuse a root she cannot read, an unknown one and a trashed one alike, as an unknown path", async () => {
    const reponses = await Promise.all(["support", "inconnu", "ventes/jetee"].map((root) => lire("lea", `home?tab=recent&root=${root}`)))
    for (const reponse of reponses) expect(reponse).toMatchObject(NON_TROUVE)
    expect(reponses.map((reponse) => reponse.body.error.message)).toEqual(["Unknown path support.", "Unknown path inconnu.", "Unknown path ventes/jetee."])
    // Paul, de Support, la lit.
    expect(chemins((await accueil("paul", "tab=recent&scope=org&root=support")).items)).toContain("support/prix")
    expect(await lire("lea", "home?tab=recent&root=Pas%20un%20chemin")).toMatchObject(REFUS)
  })

  it("should keep the kinds asked, and refuse an unknown one", async () => {
    const procedures = (await accueil("lea", "tab=recent&scope=org&kinds=procedure")).items
    expect(chemins(procedures)).toEqual(["ventes/relance", "ventes/brouillon"])
    const deux = (await accueil("lea", "tab=recent&scope=org&kinds=page,procedure")).items
    expect(new Set(deux.map((item) => item.kind))).toEqual(new Set(["page", "procedure"]))
    expect(await lire("lea", "home?tab=recent&kinds=page,dossier")).toMatchObject(REFUS)
  })

  it("should keep the contents last changed by a person, only among those she reads", async () => {
    const claire = (await accueil("lea", `tab=recent&scope=org&author=${ref.people.claire.id}`)).items
    expect(chemins(claire)).toEqual(["ventes/grille"])
    expect(claire.every((item) => item.updatedByName === "Claire Morel")).toBe(true)
    // Ada, qui administre, lit aussi le support : la même demande lui rend ce que Claire y a changé ; Paul ne lit pas Ventes.
    expect(chemins((await accueil("ada", `tab=recent&scope=org&author=${ref.people.claire.id}`)).items)).toEqual(["ventes/grille", "support/prix"])
    expect(chemins((await accueil("paul", `tab=recent&scope=org&author=${ref.people.claire.id}`)).items)).toEqual(["support/prix"])
    expect((await accueil("lea", `tab=recent&scope=org&author=${randomUUID()}`)).items).toEqual([])
    expect(await lire("lea", "home?tab=recent&author=claire")).toMatchObject(REFUS)
  })

  it("should give pages of the size asked, 20 at most, and combine every filter", async () => {
    const tout = (await accueil("lea", "tab=recent&scope=org&root=ventes")).items
    const premiere = await accueil("lea", "tab=recent&scope=org&root=ventes&limit=2")
    const suivante = await accueil("lea", "tab=recent&scope=org&root=ventes&limit=2&offset=2")
    expect([premiere.items, premiere.hasMore]).toEqual([tout.slice(0, 2), true])
    expect(suivante.items).toEqual(tout.slice(2, 4))
    for (const limit of [0, 21]) expect(await lire("lea", `home?tab=recent&limit=${limit}`)).toMatchObject(REFUS)
    const combine = await accueil("lea", `tab=recent&scope=org&root=ventes&kinds=page&author=${ref.people.lea.id}&limit=1`)
    expect(chemins(combine.items)).toEqual(["ventes/devis/prix"])
  })

  it("should filter the most viewed alike", async () => {
    await seed.admin`
      insert into platform.node_views (org_id, node_id, user_id, views) values
        (${ref.org.id}, ${ref.nodeId("annonces/prix")}, ${ref.people.lea.id}, 4),
        (${ref.org.id}, ${ref.nodeId("ventes/relance")}, ${ref.people.lea.id}, 2),
        (${ref.org.id}, ${ref.nodeId("ventes/grille")}, ${ref.people.lea.id}, 1),
        (${ref.org.id}, ${ref.nodeId("ventes/zone/prix")}, ${ref.people.paul.id}, 9)`
    expect(chemins((await accueil("lea", "tab=viewed&scope=org")).items)).toEqual(["annonces/prix", "ventes/relance", "ventes/grille"])
    expect(chemins((await accueil("lea", "tab=viewed&scope=org&root=ventes")).items)).toEqual(["ventes/relance", "ventes/grille"])
    expect(chemins((await accueil("lea", "tab=viewed&scope=org&kinds=page")).items)).toEqual(["annonces/prix", "ventes/grille"])
    expect(chemins((await accueil("lea", `tab=viewed&scope=org&author=${ref.people.paul.id}`)).items)).toEqual(["annonces/prix", "ventes/relance"])
  })
})

describe.skipIf(!sqlConfigured)(portable("GET home/procedures?limit="), { timeout: NETWORK_TIMEOUT }, () => {
  const procedures = async (person: Person, query = ""): Promise<UsefulProcedure[]> => (await lire(person, `home/procedures${query}`)).body.data.procedures

  it("should serve the published procedures she reads, with their id, as many as asked, 20 at most", async () => {
    const lea = await procedures("lea")
    expect(lea).toEqual([{ id: ref.nodeId("ventes/relance"), path: "ventes/relance", title: "Relancer sur les prix" }])
    // Ada lit tout : les deux procédures publiées, sans usage, par chemin ; ni le brouillon, ni ce que personne ne lance.
    expect(chemins(await procedures("ada"))).toEqual(["support/prix", "ventes/relance"])
    expect(chemins(await procedures("ada", "?limit=1"))).toEqual(["support/prix"])
    expect(chemins(await procedures("paul"))).toEqual(["support/prix"])
    for (const limit of [0, 21, "dix"]) expect(await lire("lea", `home/procedures?limit=${limit}`)).toMatchObject(REFUS)
    expect(await lire("lea", "home/procedures?kinds=page")).toMatchObject(REFUS)
  })
})

describe.skipIf(!sqlConfigured)(portable("GET search?kind=&root=&limit="), { timeout: NETWORK_TIMEOUT }, () => {
  const chercher = async (person: Person, query: string): Promise<SearchResults> => (await lire(person, `search?q=prix${query}`)).body.data

  it("should serve without the new parameters the three nodes of find in detail and the count of the others", async () => {
    const [defaut, tous] = [await chercher("lea", ""), await chercher("lea", "&limit=20")]
    expect(defaut).toEqual(await chercher("lea", "&limit=3"))
    expect(defaut.matches).toHaveLength(3)
    expect(defaut.matches.every((match) => match.snippet !== null)).toBe(true)
    // `more` reste le `more_nodes` de `find` : les nœuds trouvés au-delà des trois.
    expect(defaut.more).toBe(tous.matches.length - 3)
    expect(defaut.matches).toEqual(tous.matches.slice(0, 3))
  })

  it("should serve the following nodes up to the limit, without a snippet, never one she cannot read", async () => {
    const tous = await chercher("lea", "&limit=20")
    expect(chemins(tous.matches)).toEqual(expect.arrayContaining(["annonces/prix", "ventes/devis/prix", "ventes/grille", "ventes/relance"]))
    expect(chemins(tous.matches).some(illisiblePourLea)).toBe(false)
    expect(tous.more).toBe(0)
    expect(tous.matches.slice(3).every((match) => match.snippet === null)).toBe(true)
    expect(await chercher("lea", "&limit=1")).toEqual({ matches: tous.matches.slice(0, 1), more: tous.matches.length - 1 })
    for (const limit of [0, 21]) expect(await lire("lea", `search?q=prix&limit=${limit}`)).toMatchObject(REFUS)
  })

  it("should name the words that no node found holds, those of the subtree alone with a root, and nothing otherwise", async () => {
    // « annoncés » n'est que dans le titre d'« annonces/prix », trouvé même quand la limite le coupe.
    for (const limit of [1, 20]) expect(await chercher("lea", `%20devis%20annoncés&limit=${limit}`)).not.toHaveProperty("absent")
    const sousLesVentes = await chercher("lea", "%20annoncés&root=ventes")
    expect(sousLesVentes.matches).not.toEqual([])
    expect(sousLesVentes.absent).toEqual(["annoncés"])
    expect((await chercher("lea", "%20wxwxwxwxwx")).absent).toEqual(["wxwxwxwxwx"])
  })

  it("should keep a kind, as the type of find", async () => {
    const { matches } = await chercher("lea", "&kind=procedure&limit=20")
    expect(new Set(matches.map((match) => match.kind))).toEqual(new Set(["procedure"]))
    expect(chemins(matches)).toContain("ventes/relance")
    expect(await lire("lea", "search?q=prix&kind=function")).toMatchObject(REFUS)
  })

  it("should keep the subtree of a node she reads among the nodes found, and refuse a root she cannot read as unknown", async () => {
    const { matches, more } = await chercher("lea", "&root=ventes&limit=20")
    expect(chemins(matches).every(sousVentes)).toBe(true)
    expect(chemins(matches)).toEqual(expect.arrayContaining(["ventes/grille", "ventes/devis/prix", "ventes/relance"]))
    expect(more).toBe(0)
    expect((await chercher("lea", "&root=ventes&limit=1")).more).toBe(chemins(matches).length - 1)
    for (const root of ["support", "inconnu", "ventes/jetee"]) expect(await lire("lea", `search?q=prix&root=${root}`)).toMatchObject(NON_TROUVE)
    expect(chemins((await chercher("paul", "&root=support")).matches)).toEqual(["support/prix"])
  })
})

describe.skipIf(!sqlConfigured)(portable("GET home, home/procedures and search: SQL statements"), { timeout: NETWORK_TIMEOUT }, () => {
  /** Les instructions SQL envoyées, sans les fragments qui ne partent jamais seuls. */
  const envoyees = (calls: { text: string }[]) => calls.filter((call) => /^\s*(select|with)\b/i.test(call.text)).length

  async function instructions(): Promise<Record<string, number>> {
    const mesures: Record<string, number> = {}
    const espion = spyDb(await ref.db("lea"))
    await homeContents(espion.db, ref.identityOf("lea"), { tab: "recent", scope: "org" })
    mesures.home = envoyees(espion.calls)
    const filtre = spyDb(await ref.db("lea"))
    await homeContents(filtre.db, ref.identityOf("lea"), { tab: "recent", scope: "org", root: "ventes", kinds: "page,procedure", author: ref.people.lea.id, limit: "5" })
    mesures.homeFiltre = envoyees(filtre.calls)
    for (const [nom, ressource] of [["procedures", "home/procedures?limit=20"], ["search", "search?q=prix&limit=20"], ["searchFiltre", "search?q=prix&kind=page&root=ventes&limit=20"]]) {
      const porte = spyDb(await ref.db("lea"))
      expect((await lire("lea", ressource, porte.db)).status).toBe(200)
      mesures[nom] = envoyees(porte.calls)
    }
    return mesures
  }

  it("should read each list in as many statements whatever the size of the organisation", async () => {
    const petit = await instructions()
    // 300 pages et 60 procédures de plus sous Ventes, toutes de Léa et cherchées par « prix ».
    const lot = Array.from({ length: 360 }, (_, rang) => ({ path: `ventes/lot_${String(rang).padStart(3, "0")}`, kind: rang % 6 === 0 ? ("procedure" as const) : ("page" as const), title: `Prix du lot ${rang}` }))
    await ref.addNodes(lot)
    await seed.admin`update platform.nodes set updated_by = ${ref.people.lea.id} where org_id = ${ref.org.id} and path like 'ventes/lot_%'`
    const grand = await instructions()

    expect(grand).toEqual(petit)
    // L'accueil : les candidats, les faits des niveaux, l'annuaire ; avec une racine, sa ligne et ses faits en plus. Par la
    // porte, la résolution de l'identité comprise : les procédures, la recherche, et sa racine (deux de plus) ;
    // la recherche lit une fois les mots absents des nœuds rendus, et une fois de plus ceux du sous-arbre.
    expect(petit).toEqual({ home: 3, homeFiltre: 5, procedures: 9, search: 12, searchFiltre: 15 })
  })
})
