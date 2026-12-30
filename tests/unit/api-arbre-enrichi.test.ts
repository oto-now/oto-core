// @vitest-environment node
// L'arbre des écrans enrichi, pour un hôte dont les écrans lisent par l'API (`GET nodes/tree`) : le niveau de la personne
// sur chaque nœud (`level`), un sous-arbre (`root`) et les parties à la demande (`include=rules,file,links`), sans
// rien servir qu'un lecteur ne lise déjà nœud par nœud ; et le nombre d'instructions SQL, qui ne dépend pas de la taille
// de l'arbre. Par la porte entière, `handlePlateforme`, sur la base réelle : seuls le client et la vérification du jeton
// sont remplacés ; identité, droits et services sont les vrais. Suite portable (`sqlConfigured`).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import type { TreeNode } from "../../packages/plateforme/schemas"
import { nodeLevel } from "../../packages/plateforme/server/access"
import { nodeOwner, nodeOwners } from "../../packages/plateforme/server/access-facts"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { visibleTree } from "../../packages/plateforme/server/nodes/tree"
import { TEAMS, type Person } from "../helpers/reference-org"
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
const FICHIER = { id: "3f2a6c1e-8b4d-4e7a-9c2f-5d1b8e6a4c70", name: "Grille.pdf", mime: "application/pdf", size: 48_213 }
const fichier = { type: "file" as const, data: { file_id: FICHIER.id, name: FICHIER.name, size: FICHIER.size, mime: FICHIER.mime } }

let seed: SeededData
let ref: ReferenceOrgSql

beforeAll(async () => {
  if (!sqlConfigured) return
  seed = seedWithAdmin()
  ref = await seedReferenceOrg(seed, {
    nodes: [
      { path: "ventes/grille", title: "Grille" },
      { path: "ventes/dossier", title: "Dossier" },
      { path: "ventes/brouillon", title: "Brouillon" },
      { path: "ventes/relance", title: "Relance", kind: "procedure" },
      { path: "ventes/regles", title: "Règles" },
    ],
    // Sur « ventes/regles » : toute l'organisation en lecture, Support en écriture, Marc nommé en lecture.
    rules: [
      { node: "ventes/regles", org: true, level: "read" },
      { node: "ventes/regles", team: "support", level: "write" },
      { node: "ventes/regles", user: "marc", level: "read" },
    ],
  })
  // « ventes/grille » n'a qu'un bloc publié, un fichier ; « ventes/dossier » en a deux ; « ventes/brouillon » n'a son fichier
  // qu'en brouillon.
  await ref.addBlocks("ventes/grille", "published", [fichier])
  await ref.addBlocks("ventes/dossier", "published", [fichier, { type: "paragraph", text: "Lire la grille." }])
  await ref.addBlocks("ventes/brouillon", "draft", [fichier])
  // La procédure cite « annonces » (lue de tous), « support/faq » (de Support seul) et un chemin sans nœud.
  const [bloc] = await ref.addBlocks("ventes/relance", "published", [{ type: "paragraph", text: "Voir [[annonces]], [[support/faq]] et [[nulle_part]]." }])
  const source = ref.nodeId("ventes/relance")
  await seed.admin`
    insert into platform.links (org_id, source_node_id, source_block_id, target_path, target_node_id) values
      (${ref.org.id}, ${source}, ${bloc}, 'annonces', ${ref.nodeId("annonces")}),
      (${ref.org.id}, ${source}, ${bloc}, 'support/faq', ${ref.nodeId("support/faq")}),
      (${ref.org.id}, ${source}, ${bloc}, 'nulle_part', null)`
}, SETUP_TIMEOUT)

afterAll(async () => {
  await seed?.cleanup()
}, SETUP_TIMEOUT)

/** `GET /api/platform/<ressource>` par la porte, sous `person`, avec son client sur la base. */
async function lire(person: Person, ressource: string) {
  gate.db = await ref.db(person)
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

const aplatir = (noeuds: TreeNode[]): TreeNode[] => noeuds.flatMap((noeud) => [noeud, ...aplatir(noeud.children)])
const arbreDe = async (person: Person, parametres = "") => aplatir((await lire(person, `nodes/tree${parametres}`)).body.data.tree)
const noeudDe = (arbre: TreeNode[], path: string) => arbre.find((noeud) => noeud.path === path)

describe.skipIf(!sqlConfigured)(portable("GET nodes/tree: level of the person on each node"), { timeout: NETWORK_TIMEOUT }, () => {
  it("should give a reader 1, a writer 2 and a manager 3, each as the node decision says", async () => {
    // Léa (Ventes) lit « annonces » et écrit les pages de Ventes ; Claire mène Ventes et les gère.
    const lea = await arbreDe("lea")
    const claire = await arbreDe("claire")
    expect([noeudDe(lea, "annonces")?.level, noeudDe(lea, "ventes/grille")?.level, noeudDe(claire, "ventes/grille")?.level]).toEqual([1, 2, 3])

    for (const person of ["lea", "claire", "paul", "marc"] as const) {
      const db = await ref.db(person)
      for (const noeud of await arbreDe(person)) expect([person, noeud.path, noeud.level]).toEqual([person, noeud.path, await nodeLevel(db, ref.identityOf(person), noeud.id)])
    }
  })

  it("should keep an administrator at 3 on the nodes of her tree, still built as a member's", async () => {
    // Ada administre O sans être d'une équipe : son arbre reste celui d'un membre, sans les pages de Ventes.
    const ada = await arbreDe("ada")
    expect(noeudDe(ada, "ventes/grille")).toBeUndefined()
    expect([noeudDe(ada, "annonces")?.level, noeudDe(ada, "guide")?.level]).toEqual([3, 3])
    // Son espace personnel : la gestion, à elle comme à toute personne chez soi.
    expect(noeudDe(ada, "private/ada")?.level).toBe(3)
  })
})

describe.skipIf(!sqlConfigured)(portable("nodeOwners: the owners of incomplete chains in one read"), { timeout: NETWORK_TIMEOUT }, () => {
  it("should give for each node the owner that node_owner gives it alone", async () => {
    const db = await ref.db("claire")
    const ids = ["ventes/grille", "ventes/zone/doc", "private/claire/notes", "annonces", "guide"].map((path) => ref.nodeId(path))
    const seuls = new Map((await Promise.all(ids.map(async (id) => [id, await nodeOwner(db, id)] as const))).filter(([, owner]) => owner !== null))

    expect(seuls.size).toBe(ids.length)
    expect(await nodeOwners(db, ids)).toEqual(seuls)
    expect(await nodeOwners(db, [])).toEqual(new Map())
  })
})

describe.skipIf(!sqlConfigured)(portable("GET nodes/tree?root="), { timeout: NETWORK_TIMEOUT }, () => {
  it("should serve the subtree of a visible node, the node alone at the top", async () => {
    const lu = await lire("lea", "nodes/tree?root=ventes")

    expect(lu.status).toBe(200)
    expect(lu.body.data.tree.map((noeud: TreeNode) => noeud.path)).toEqual(["ventes"])
    const chemins = aplatir(lu.body.data.tree).map((noeud) => noeud.path)
    expect(chemins).toContain("ventes/grille")
    expect(chemins.every((chemin) => chemin === "ventes" || chemin.startsWith("ventes/"))).toBe(true)
    // Le sous-arbre est celui de l'arbre entier, nœud pour nœud.
    const entier = await lire("lea", "nodes/tree")
    expect(lu.body.data.tree[0]).toEqual(entier.body.data.tree[0].children.find((noeud: TreeNode) => noeud.path === "ventes"))
  })

  it("should serve the whole tree under the root path, without the favorites the menu reads with the whole tree", async () => {
    const entier = await lire("lea", "nodes/tree")
    const { favorites, ...sansFavoris } = entier.body.data
    expect(favorites).toEqual([])
    expect(await lire("lea", "nodes/tree?root=guide")).toEqual({ status: entier.status, body: { data: sansFavoris } })
  })

  it("should refuse an unreadable root exactly as an unknown one, and a malformed one as invalid", async () => {
    // Paul (Support) ne lit pas « ventes/grille ».
    const illisible = await lire("paul", "nodes/tree?root=ventes/grille")
    const inconnu = await lire("paul", "nodes/tree?root=nulle_part")

    expect([illisible.status, illisible.body.error.code]).toEqual([404, "not_found"])
    expect(illisible.body.error.message.replace("ventes/grille", "<root>")).toBe(inconnu.body.error.message.replace("nulle_part", "<root>"))
    expect([inconnu.status, inconnu.body.error.code]).toEqual([404, "not_found"])
    expect((await lire("paul", "nodes/tree?root=Ventes")).status).toBe(400)
  })
})

describe.skipIf(!sqlConfigured)(portable("GET nodes/tree?include="), { timeout: NETWORK_TIMEOUT }, () => {
  it("should serve without include the tree of the rail, the level added and nothing else", async () => {
    const lu = await lire("lea", "nodes/tree")

    expect(lu.body).toEqual({ data: await visibleTree(await ref.db("lea"), ref.identityOf("lea")) })
    for (const noeud of aplatir(lu.body.data.tree)) expect(Object.keys(noeud).sort()).toEqual(["children", "id", "kind", "level", "path", "status", "title"])
  })

  it("should serve the own rules of a node, its teams named and its people counted, null without own rule", async () => {
    const arbre = await arbreDe("lea", "?include=rules")

    expect(noeudDe(arbre, "ventes/regles")?.rules).toEqual({ general: "read", teams: [{ id: ref.id(TEAMS.support.id), name: "Support", level: "write" }], people: 1 })
    expect(noeudDe(arbre, "ventes/grille")?.rules).toBeNull()
    for (const noeud of arbre) expect(noeud).not.toHaveProperty("file")
  })

  it("should name no person in the rules of the tree", async () => {
    const texte = JSON.stringify((await lire("lea", "nodes/tree?include=rules")).body)

    for (const person of ["ada", "claire", "lea", "paul", "marc"] as const) {
      expect([person, texte.includes(ref.people[person].name)]).toEqual([person, false])
      expect([person, texte.includes(ref.people[person].id)]).toEqual([person, false])
    }
  })

  it("should serve the file of a page reduced to one published file block, null otherwise", async () => {
    const arbre = await arbreDe("lea", "?include=file")

    expect(noeudDe(arbre, "ventes/grille")?.file).toEqual(FICHIER)
    expect([noeudDe(arbre, "ventes/dossier")?.file, noeudDe(arbre, "ventes/brouillon")?.file, noeudDe(arbre, "annonces")?.file]).toEqual([null, null, null])
  })

  it("should serve the published links of a procedure to the nodes the person reads, null on other kinds", async () => {
    const lea = await arbreDe("lea", "?include=links")
    const paul = await arbreDe("paul", "?include=links")

    expect(noeudDe(lea, "ventes/relance")?.links).toEqual([{ id: ref.nodeId("annonces"), path: "annonces" }])
    expect(noeudDe(lea, "ventes/grille")?.links).toBeNull()
    // Claire mène Ventes sans être de Support : « support/faq » lui reste fermé ; Paul ne lit pas la procédure.
    expect(noeudDe(await arbreDe("claire", "?include=links"), "ventes/relance")?.links).toEqual([{ id: ref.nodeId("annonces"), path: "annonces" }])
    expect(noeudDe(paul, "ventes/relance")).toBeUndefined()
  })

  it("should follow a link written to an old path to the node now holding it", async () => {
    const source = ref.nodeId("ventes/relance")
    const cible = ref.nodeId("ventes/grille")
    const [bloc] = await seed.admin<{ source_block_id: string }[]>`select source_block_id from platform.links where source_node_id = ${source} limit 1`
    await seed.admin`insert into platform.node_aliases (org_id, old_path, node_id) values (${ref.org.id}, 'ventes/ancienne_grille', ${cible})`
    await seed.admin`insert into platform.links (org_id, source_node_id, source_block_id, target_path, target_node_id)
                     values (${ref.org.id}, ${source}, ${bloc.source_block_id}, 'ventes/ancienne_grille', ${cible})`
    try {
      expect(noeudDe(await arbreDe("lea", "?include=links"), "ventes/relance")?.links).toEqual([
        { id: ref.nodeId("annonces"), path: "annonces" },
        { id: cible, path: "ventes/grille" },
      ])
    } finally {
      await seed.admin`delete from platform.links where org_id = ${ref.org.id} and target_path = 'ventes/ancienne_grille'`
      await seed.admin`delete from platform.node_aliases where org_id = ${ref.org.id} and old_path = 'ventes/ancienne_grille'`
    }
  })

  it("should serve the three parts together, and no node the person does not read", async () => {
    const paul = await arbreDe("paul", "?include=rules,file,links")
    const chemins = paul.map((noeud) => noeud.path)

    // « ventes/regles » ouvre l'écriture à Support : Paul la lit ; les pages de Ventes, non.
    expect(chemins).toContain("ventes/regles")
    for (const chemin of ["ventes", "ventes/grille", "ventes/relance"]) expect([chemin, chemins.includes(chemin)]).toEqual([chemin, false])
    expect(noeudDe(paul, "ventes/regles")).toMatchObject({ level: 2, file: null, links: null, rules: { general: "read", people: 1 } })
    expect(JSON.stringify(paul)).not.toContain(ref.nodeId("ventes/grille"))
  })

  it("should refuse an unknown part", async () => {
    expect(await lire("lea", "nodes/tree?include=rules,owners")).toMatchObject({ status: 400, body: { error: { code: "invalid_arguments" } } })
  })
})

describe.skipIf(!sqlConfigured)(portable("GET nodes/tree: SQL statements"), { timeout: NETWORK_TIMEOUT }, () => {
  /** Les instructions SQL d'une lecture de l'arbre de Léa, avec et sans les trois parties. */
  async function instructions(): Promise<{ sans: number; avec: number }> {
    const sans = spyDb(await ref.db("lea"))
    await visibleTree(sans.db, ref.identityOf("lea"))
    const avec = spyDb(await ref.db("lea"))
    await visibleTree(avec.db, ref.identityOf("lea"), { include: "rules,file,links" })
    // Les instructions envoyées, sans les fragments (`sql\`\``) qui ne partent jamais seuls.
    const envoyees = (calls: { text: string }[]) => calls.filter((call) => /^\s*(select|with)\b/i.test(call.text)).length
    return { sans: envoyees(sans.calls), avec: envoyees(avec.calls) }
  }

  it("should read the tree in as many statements whatever its size, the parts one statement each at most", async () => {
    const petit = await instructions()
    // 600 pages de plus sous Ventes, dont 100 procédures, chacune avec son bloc et un lien vers « annonces ».
    const pages = Array.from({ length: 600 }, (_, rang) => ({ path: `ventes/p${String(rang).padStart(3, "0")}`, kind: rang % 6 === 0 ? ("procedure" as const) : ("page" as const) }))
    await ref.addNodes(pages)
    for (const page of pages.filter((page) => page.kind === "procedure")) {
      const [bloc] = await ref.addBlocks(page.path, "published", [{ type: "paragraph", text: "Voir [[annonces]]." }])
      await seed.admin`insert into platform.links (org_id, source_node_id, source_block_id, target_path, target_node_id)
                       values (${ref.org.id}, ${ref.nodeId(page.path)}, ${bloc}, 'annonces', ${ref.nodeId("annonces")})`
    }
    const grand = await instructions()

    expect(grand).toEqual(petit)
    // Sans partie : les nœuds, avec les favoris de la personne, puis les faits des niveaux. Les parties : les équipes nommées, les fichiers, les liens.
    expect(petit).toEqual({ sans: 2, avec: 5 })
  })
})
