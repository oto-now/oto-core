// @vitest-environment node
// La lecture en lot par identifiants de l'API de l'écran (`GET nodes/describe?ids=`) : l'état de `node.describe` pour
// chaque identifiant, un nœud illisible rendu comme un inconnu (H68), et d'un nœud lu ce que sa page et l'arbre en servent
// déjà (`loadNode`, `visibleTree`) : genre, résumé, dernière modification, enfants lus, niveau, règles sans nom de
// personne, fichier ; et le nombre d'instructions SQL, qui ne dépend pas du nombre d'identifiants. Par la porte entière,
// `handlePlateforme`, sur la base réelle : seuls le client et la vérification du jeton sont remplacés. Suite portable.
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import type { NodeDescription, TreeNode } from "../../packages/plateforme/schemas"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { describeNodesForScreen } from "../../packages/plateforme/server/nodes/node-descriptions"
import { loadNode } from "../../packages/plateforme/server/nodes/read"
import { trashNode } from "../../packages/plateforme/server/nodes/trash"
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
const FICHIER = { id: "7c4e2a9b-1d3f-4b6a-8e5c-2f9d7a1b3e60", name: "Grille.pdf", mime: "application/pdf", size: 48_213 }

let seed: SeededData
let ref: ReferenceOrgSql

beforeAll(async () => {
  if (!sqlConfigured) return
  seed = seedWithAdmin()
  ref = await seedReferenceOrg(seed, {
    nodes: [
      { path: "ventes/grille", title: "Grille", summary: "La grille des prix." },
      { path: "ventes/dossier", title: "Dossier" },
      { path: "ventes/regles", title: "Règles" },
      { path: "ventes/carte", title: "Carte" },
      { path: "ventes/carte/ouverte", title: "Ouverte" },
      { path: "ventes/carte/fermee", title: "Fermée", owner: { kind: "team", teamId: TEAMS.support.id, userId: null } },
      { path: "ventes/carte/jetee", title: "Jetée" },
      { path: "ventes/jetee", title: "Jetée" },
      { path: "support/jetee", title: "Jetée de Support" },
    ],
    // Sur « ventes/regles » : toute l'organisation en lecture, Support en écriture, Marc nommé en lecture.
    rules: [
      { node: "ventes/regles", org: true, level: "read" },
      { node: "ventes/regles", team: "support", level: "write" },
      { node: "ventes/regles", user: "marc", level: "read" },
    ],
  })
  const fichier = { type: "file" as const, data: { file_id: FICHIER.id, name: FICHIER.name, size: FICHIER.size, mime: FICHIER.mime } }
  await ref.addBlocks("ventes/grille", "published", [fichier])
  await ref.addBlocks("ventes/dossier", "published", [fichier, { type: "paragraph", text: "Lire la grille." }])
  // La dernière modification de « ventes/grille » est de Claire.
  await seed.admin`update platform.nodes set updated_by = ${ref.people.claire.id} where id = ${ref.nodeId("ventes/grille")}`
  for (const [person, path] of [["claire", "ventes/carte/jetee"], ["claire", "ventes/jetee"], ["paul", "support/jetee"]] as const) {
    await trashNode(await ref.db(person), ref.identityOf(person), { path })
  }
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

const decrire = async (person: Person, ids: readonly string[]): Promise<NodeDescription[]> => (await lire(person, `nodes/describe?ids=${ids.join(",")}`)).body.data.nodes
const aplatir = (noeuds: TreeNode[]): TreeNode[] => noeuds.flatMap((noeud) => [noeud, ...aplatir(noeud.children)])

describe.skipIf(!sqlConfigured)(portable("GET nodes/describe: state of each id"), { timeout: NETWORK_TIMEOUT }, () => {
  it("should tell present, trashed and missing as node.describe does, each id once, in the order asked", async () => {
    const [grille, jetee] = [ref.nodeId("ventes/grille"), ref.nodeId("ventes/jetee")]
    const inconnu = randomUUID()
    const lea = await decrire("lea", [grille, jetee, inconnu, grille.toUpperCase()])

    expect(lea.map(({ id, state, can_read }) => ({ id, state, can_read }))).toEqual([
      { id: grille, state: "present", can_read: true },
      { id: jetee, state: "trashed", can_read: false },
      { id: inconnu, state: "missing", can_read: false },
    ])
    expect(lea[1]).toEqual({ id: jetee, state: "trashed", can_read: false })
  })

  it("should answer an unreadable node exactly as an unknown id, trashed or not", async () => {
    // Léa n'est pas de Support : « support/faq » et « support/jetee » lui sont fermés.
    const [faq, jetee, inconnu] = [ref.nodeId("support/faq"), ref.nodeId("support/jetee"), randomUUID()]
    const lea = await decrire("lea", [faq, jetee, inconnu])

    expect(lea).toEqual([faq, jetee, inconnu].map((id) => ({ id, state: "missing", can_read: false })))
    expect(JSON.stringify(lea)).not.toContain("support/")
    // Paul, de Support, les lit.
    expect((await decrire("paul", [faq, jetee])).map((noeud) => noeud.state)).toEqual(["present", "trashed"])
  })
})

describe.skipIf(!sqlConfigured)(portable("GET nodes/describe: what a present node carries"), { timeout: NETWORK_TIMEOUT }, () => {
  it("should serve what the page and the tree of the person already serve of each node", async () => {
    for (const person of ["lea", "claire", "paul", "ada"] as const) {
      const db = await ref.db(person)
      const identity = ref.identityOf(person)
      const paths = ["guide", "annonces", "ventes", "ventes/grille", "ventes/regles", "ventes/carte", "support/faq", `private/${person}`]
      const arbre = new Map(aplatir((await visibleTree(db, identity, { include: "rules,file" })).tree).map((noeud) => [noeud.id, noeud]))
      for (const noeud of await decrire(person, paths.map((path) => ref.nodeId(path)))) {
        if (noeud.state !== "present") continue
        const page = await loadNode(db, identity, { id: noeud.id })
        const attendu = { kind: page.kind, path: page.path, title: page.title, summary: page.summary, updatedAt: page.updatedAt, updatedByName: page.updatedByName }
        expect([person, noeud]).toEqual([person, { id: page.id, state: "present", can_read: true, ...attendu, childrenCount: page.childrenTotal, level: page.level, rules: noeud.rules, file: noeud.file }])
        // Les parties de l'arbre, pour un nœud que l'arbre de membre montre.
        const dansArbre = arbre.get(noeud.id)
        if (dansArbre) expect([person, noeud.path, noeud.rules, noeud.file]).toEqual([person, noeud.path, dansArbre.rules, dansArbre.file])
      }
    }
  })

  it("should give the last author, the kind, the summary and the file of a page reduced to it", async () => {
    const [grille, dossier] = await decrire("lea", [ref.nodeId("ventes/grille"), ref.nodeId("ventes/dossier")])

    expect(grille).toMatchObject({ kind: "page", title: "Grille", summary: "La grille des prix.", updatedByName: ref.people.claire.name, file: FICHIER, rules: null })
    expect(dossier).toMatchObject({ updatedByName: null, file: null })
  })

  it("should count the children the person reads, never a trashed one", async () => {
    const carte = [ref.nodeId("ventes/carte")]
    // Trois enfants, dont un à la corbeille et un que Support possède : Léa en lit un, Ada, qui administre, deux.
    expect((await decrire("lea", carte))[0]).toMatchObject({ childrenCount: 1, level: 2 })
    expect((await decrire("ada", carte))[0]).toMatchObject({ childrenCount: 2, level: 3 })
    expect((await decrire("claire", carte))[0]).toMatchObject({ level: 3 })
  })

  it("should give the own rules, teams named and people counted, never a person's name", async () => {
    const lu = await lire("lea", `nodes/describe?ids=${ref.nodeId("ventes/regles")},${ref.nodeId("ventes/carte")}`)
    const [regles, carte] = lu.body.data.nodes as NodeDescription[]

    expect(regles).toMatchObject({ rules: { general: "read", teams: [{ id: ref.id(TEAMS.support.id), name: "Support", level: "write" }], people: 1 } })
    expect(carte).toMatchObject({ rules: null })
    const texte = JSON.stringify(lu.body)
    for (const person of ["ada", "claire", "lea", "paul", "marc"] as const) {
      expect([person, texte.includes(ref.people[person].name), texte.includes(ref.people[person].id)]).toEqual([person, false, false])
    }
  })
})

describe.skipIf(!sqlConfigured)(portable("GET nodes/describe: ids accepted"), { timeout: NETWORK_TIMEOUT }, () => {
  it("should accept 100 ids and refuse 101", async () => {
    const cent = Array.from({ length: 100 }, () => randomUUID())
    const accepte = await lire("lea", `nodes/describe?ids=${cent.join(",")}`)

    expect(accepte.status).toBe(200)
    expect(accepte.body.data.nodes).toHaveLength(100)
    expect(await lire("lea", `nodes/describe?ids=${[...cent, randomUUID()].join(",")}`)).toMatchObject({ status: 400, body: { error: { code: "invalid_arguments" } } })
  })

  it("should refuse a malformed id, an empty list and a missing parameter", async () => {
    for (const ressource of [`nodes/describe?ids=${ref.nodeId("ventes/grille")},ventes/grille`, "nodes/describe?ids=", "nodes/describe"]) {
      expect([ressource, await lire("lea", ressource)]).toMatchObject([ressource, { status: 400, body: { error: { code: "invalid_arguments" } } }])
    }
  })
})

describe.skipIf(!sqlConfigured)(portable("GET nodes/describe: SQL statements"), { timeout: NETWORK_TIMEOUT }, () => {
  /** Les instructions SQL envoyées pour décrire `ids` sous Léa, sans les fragments qui ne partent jamais seuls. */
  async function instructions(ids: readonly string[]): Promise<number> {
    const espion = spyDb(await ref.db("lea"))
    await describeNodesForScreen(espion.db, ref.identityOf("lea"), { ids: ids.join(",") })
    return espion.calls.filter((call) => /^\s*(select|with)\b/i.test(call.text)).length
  }

  it("should describe in as many statements whatever the number of ids", async () => {
    // Un nœud de chaque sorte : règles d'équipe, fichier, auteur nommé, enfants, corbeille, illisible.
    const sortes = ["ventes/regles", "ventes/grille", "ventes/carte", "ventes/jetee", "support/faq"].map((path) => ref.nodeId(path))
    const pages = Array.from({ length: 95 }, (_, rang) => ({ path: `ventes/carte/p${String(rang).padStart(2, "0")}` }))
    await ref.addNodes(pages)
    const peu = await instructions(sortes)
    const cent = await instructions([...sortes, ...pages.map((page) => ref.nodeId(page.path))])

    expect(cent).toBe(peu)
    // Les lignes, les faits des niveaux, les noms des équipes, les fichiers, l'annuaire.
    expect(peu).toBe(5)
  })
})
