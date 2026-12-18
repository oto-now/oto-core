// @vitest-environment node
// L'ordre des pages d'un dossier sur une vraie base (E05-S10, AC-b9 ; refonte demandée par Alexis le 18/12/2026,
// migration 20261218145820) : toute page a une position dès sa création. La base pose la fin de la liste de son dossier
// à une page créée sans position (service, plusieurs pages d'une même écriture), à une copie rangée dans un autre dossier
// et à une page qui change de parent (déplacement, restauration sous un autre parent, passage dans un autre espace par un
// déplacement) ; ses descendants gardent la leur. Ranger n'écrit que la page rangée ; seul un écart trop petit renumérote,
// et ce dossier seulement. Deux frères à la même position se servent par chemin. Le rattrapage de la migration donne une
// position à chaque page qui n'en avait pas sans changer l'ordre servi jusqu'ici. Organisation de référence jetable
// (H120). Suite portable.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  changeSpace,
  duplicateNode,
  moveNode,
  placeNode,
  resolveIdentity,
  restoreNode,
  trashNode,
  visibleTree,
  writeNode,
  type Identity,
  type PlatformDb,
} from "@otomata_tech/oto_platform/server"
import type { TreeNode } from "@otomata_tech/oto_platform/schemas"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"
import { privateFolderPending, privateFolderSuite } from "../helpers/pending-migrations"

const privatePending = await privateFolderPending()

const NETWORK_TIMEOUT = 60_000
const SETUP_TIMEOUT = 180_000
const SUITE = "order of the pages of a folder on a real database (E05-S10, AC-b9)"
const ready = sqlConfigured

/** Le rattrapage de la migration, tel qu'elle l'écrit, entre ses deux marques. */
const MIGRATION = join(import.meta.dirname, "../../packages/plateforme/migrations/20261218145820_platform_ordre_des_pages.sql")
const START = "-- >>> rattrapage des positions"
const END = "-- <<< fin du rattrapage des positions"

function catchUp(): string {
  const text = readFileSync(MIGRATION, "utf8")
  const start = text.indexOf(START)
  const end = text.indexOf(END)
  if (start === -1 || end === -1) throw new Error(`no catch-up between its marks in ${MIGRATION}`)
  return text.slice(text.indexOf("\n", start), end)
}

/** L'ordre servi avant la migration (`compareSiblings` d'alors) : les positions, puis les pages sans position, puis le chemin. */
function servedBefore(a: { path: string; position: number | null }, b: { path: string; position: number | null }): number {
  if (a.position !== b.position) {
    if (a.position === null) return 1
    if (b.position === null) return -1
    return a.position - b.position
  }
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

type Person = "ada" | "claire" | "lea" | "paul" | "marc"
type Session = { db: PlatformDb; identity: Identity }
type Placed = { path: string; position: number }

describe.skipIf(!ready || privatePending)(privateFolderSuite(ready ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, privatePending), { timeout: NETWORK_TIMEOUT }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  const sessions = new Map<Person, Session>()

  beforeAll(async () => {
    fx = createSqlFixtures()
    o = await fx.buildReferenceOrg()
    for (const person of ["ada", "claire", "lea", "paul", "marc"] as const) {
      const user = o.people[person]
      const db = fx.as(user)
      sessions.set(person, { db, identity: await resolveIdentity(db, o.host, { userId: user.id, email: user.email }) })
    }
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  const as = (person: Person): Session => {
    const session = sessions.get(person)
    if (!session) throw new Error(`no session for ${person}`)
    return session
  }

  /** Un nœud sous son parent, créé par la connexion d'administration ; rend son id. */
  async function page(path: string, options: { owner?: Person } = {}): Promise<string> {
    const parentId = await fx.nodeId(o.org.id, path.slice(0, path.lastIndexOf("/")))
    const owner = options.owner ? { ownerKind: "user" as const, ownerUserId: o.people[options.owner].id } : {}
    return fx.createNode(o.org.id, { parentId, path, title: path.slice(path.lastIndexOf("/") + 1), ...owner })
  }

  /** Les pages vivantes sous `parent`, dans l'ordre de leur position, puis de leur chemin. */
  async function children(parent: string): Promise<Placed[]> {
    return [
      ...(await fx.admin<Placed[]>`
        select n.path, n.position from platform.nodes n join platform.nodes p on p.id = n.parent_id
         where p.org_id = ${o.org.id} and p.path = ${parent} and n.deleted_at is null order by n.position, n.path collate "C"`),
    ]
  }

  async function positionOf(path: string): Promise<number> {
    const [row] = await fx.admin<{ position: number }[]>`select position from platform.nodes where org_id = ${o.org.id} and path = ${path}`
    if (!row) throw new Error(`no node ${path}`)
    return row.position
  }

  /** La plus grande position des pages sous `parent`, corbeille comprise, hors de `except`. */
  async function lastUnder(parent: string, except: string): Promise<number> {
    const [row] = await fx.admin<{ last: number }[]>`
      select max(n.position) as last from platform.nodes n join platform.nodes p on p.id = n.parent_id
       where p.org_id = ${o.org.id} and p.path = ${parent} and n.path <> ${except}`
    if (!row) throw new Error(`nothing under ${parent}`)
    return row.last
  }

  /** La position de chaque page de l'organisation, par id. */
  async function snapshot(): Promise<Map<string, number>> {
    const rows = await fx.admin<{ id: string; position: number }[]>`select id, position from platform.nodes where org_id = ${o.org.id}`
    return new Map(rows.map((row) => [row.id, row.position]))
  }

  function changed(before: Map<string, number>, after: Map<string, number>): string[] {
    return [...after].filter(([id, position]) => before.get(id) !== position).map(([id]) => id)
  }

  function childrenOf(tree: readonly TreeNode[], path: string): string[] | null {
    for (const node of tree) {
      if (node.path === path) return node.children.map((child) => child.path)
      const found = childrenOf(node.children, path)
      if (found) return found
    }
    return null
  }

  async function served(person: Person, parent: string): Promise<string[]> {
    const { db, identity } = as(person)
    return childrenOf((await visibleTree(db, identity)).tree, parent) ?? []
  }

  describe("a position from the start", () => {
    it("should give a page created by the service the end of its folder, each page of a row of writes after the previous one", async () => {
      await page("ventes/cr")
      await page("ventes/cr/deja")
      const lea = as("lea")
      for (const path of ["ventes/cr/un", "ventes/cr/deux"]) {
        await writeNode(lea.db, lea.identity, { path, title: path, summary: "Une page." }, { kind: "human" })
      }
      expect(await children("ventes/cr")).toEqual([
        { path: "ventes/cr/deja", position: 1024 },
        { path: "ventes/cr/un", position: 2048 },
        { path: "ventes/cr/deux", position: 3072 },
      ])
      expect(await served("lea", "ventes/cr")).toEqual(["ventes/cr/deja", "ventes/cr/un", "ventes/cr/deux"])
    })

    it("should give each page of one insert of several rows the end of its folder, in the order of the rows", async () => {
      const parentId = await page("ventes/lot")
      await fx.admin`
        insert into platform.nodes (org_id, parent_id, path, title, summary) values
          (${o.org.id}, ${parentId}, 'ventes/lot/z', 'Z', 'Z.'),
          (${o.org.id}, ${parentId}, 'ventes/lot/a', 'A', 'A.'),
          (${o.org.id}, ${parentId}, 'ventes/lot/m', 'M', 'M.')`
      expect(await children("ventes/lot")).toEqual([
        { path: "ventes/lot/z", position: 1024 },
        { path: "ventes/lot/a", position: 2048 },
        { path: "ventes/lot/m", position: 3072 },
      ])
    })

    it("should place a copy just after its original, its descendants keeping their positions, and a copy into the private space of who copies at its end", async () => {
      await page("ventes/cp")
      await page("ventes/cp/orig")
      await page("ventes/cp/orig/b")
      await page("ventes/cp/orig/a")
      await page("ventes/cp/suite")
      const lea = as("lea")
      expect((await duplicateNode(lea.db, lea.identity, { path: "ventes/cp/orig" })).data.path).toBe("ventes/cp/orig_copie")
      expect((await children("ventes/cp")).map((child) => child.path)).toEqual(["ventes/cp/orig", "ventes/cp/orig_copie", "ventes/cp/suite"])
      expect(await children("ventes/cp/orig_copie")).toEqual([
        { path: "ventes/cp/orig_copie/b", position: await positionOf("ventes/cp/orig/b") },
        { path: "ventes/cp/orig_copie/a", position: await positionOf("ventes/cp/orig/a") },
      ])

      // Une page du Privé de Claire que Léa lit se copie dans le Privé de Léa, en fin de liste.
      const shared = await page("private/claire/partagee", { owner: "claire" })
      await fx.addRule({ orgId: o.org.id, nodeId: shared, userId: o.people.lea.id, level: "read" })
      await page("private/lea/avant", { owner: "lea" })
      const copy = await duplicateNode(lea.db, lea.identity, { path: "private/claire/partagee" })
      expect(copy.data.path).toBe("private/lea/partagee_copie")
      expect(await positionOf(copy.data.path)).toBe((await lastUnder("private/lea", copy.data.path)) + 1024)
      expect((await served("lea", "private/lea")).at(-1)).toBe(copy.data.path)
    })

    it("should give a moved page the end of its destination, its descendants keeping theirs, and keep it when only its path changes", async () => {
      await page("ventes/dep")
      await page("ventes/dep/fils")
      await page("ventes/devis/deja")
      const fils = await positionOf("ventes/dep/fils")
      const claire = as("claire")
      await moveNode(claire.db, claire.identity, { path: "ventes/dep", new_path: "ventes/devis/dep" })
      expect(await positionOf("ventes/devis/dep")).toBe((await lastUnder("ventes/devis", "ventes/devis/dep")) + 1024)
      expect(await positionOf("ventes/devis/dep/fils")).toBe(fils)
      expect((await served("claire", "ventes/devis")).at(-1)).toBe("ventes/devis/dep")

      const before = await positionOf("ventes/devis/dep")
      await moveNode(claire.db, claire.identity, { path: "ventes/devis/dep", new_path: "ventes/devis/depart" })
      expect(await positionOf("ventes/devis/depart")).toBe(before)
    })

    it("should give a page restored under another parent the end of it, and a page restored in place its own position", async () => {
      await page("ventes/rs")
      await page("ventes/rs/fils")
      await page("ventes/rs/frere")
      const claire = as("claire")
      const frere = await positionOf("ventes/rs/frere")
      await trashNode(claire.db, claire.identity, { path: "ventes/rs/frere" })
      // Créée pendant que `frere` est à la corbeille : après lui, qui retrouve sa place sans partager sa position.
      await page("ventes/rs/apres")
      await restoreNode(claire.db, claire.identity, { path: "ventes/rs/frere" })
      expect(await children("ventes/rs")).toEqual([
        { path: "ventes/rs/fils", position: frere - 1024 },
        { path: "ventes/rs/frere", position: frere },
        { path: "ventes/rs/apres", position: frere + 1024 },
      ])

      await trashNode(claire.db, claire.identity, { path: "ventes/rs/fils" })
      await trashNode(claire.db, claire.identity, { path: "ventes/rs" })
      expect((await restoreNode(claire.db, claire.identity, { path: "ventes/rs/fils" })).data.path).toBe("ventes/fils")
      expect(await positionOf("ventes/fils")).toBe((await lastUnder("ventes", "ventes/fils")) + 1024)
      expect((await served("claire", "ventes")).at(-1)).toBe("ventes/fils")
    })

    it("should give a page passed to another space by a move the end of its destination, and keep it when only its space changes", async () => {
      await page("ventes/esp")
      await page("private/claire/deja", { owner: "claire" })
      const claire = as("claire")
      await moveNode(claire.db, claire.identity, { path: "ventes/esp", new_path: "private/claire/esp", space: "destination" })
      const [moved] = await fx.admin<{ owner_kind: string; position: number }[]>`
        select owner_kind, position from platform.nodes where org_id = ${o.org.id} and path = 'private/claire/esp'`
      expect(moved).toEqual({ owner_kind: "user", position: (await lastUnder("private/claire", "private/claire/esp")) + 1024 })

      await page("ventes/sur_place")
      const before = await snapshot()
      await changeSpace(claire.db, claire.identity, { path: "ventes/sur_place", space: "private" })
      expect(changed(before, await snapshot())).toEqual([])
    })
  })

  describe("placing a page", () => {
    it("should write the position of the placed page alone, between its two new neighbours", async () => {
      await page("ventes/rg")
      for (const name of ["a", "b", "c", "d"]) await page(`ventes/rg/${name}`)
      const before = await snapshot()
      const claire = as("claire")
      await placeNode(claire.db, claire.identity, { path: "ventes/rg/d", after: "ventes/rg/a" })
      expect(changed(before, await snapshot())).toEqual([await fx.nodeId(o.org.id, "ventes/rg/d")])
      expect(await children("ventes/rg")).toEqual([
        { path: "ventes/rg/a", position: 1024 },
        { path: "ventes/rg/d", position: 1536 },
        { path: "ventes/rg/b", position: 2048 },
        { path: "ventes/rg/c", position: 3072 },
      ])

      await placeNode(claire.db, claire.identity, { path: "ventes/rg/c", after: null })
      expect(await children("ventes/rg")).toEqual([
        { path: "ventes/rg/c", position: 0 },
        { path: "ventes/rg/a", position: 1024 },
        { path: "ventes/rg/d", position: 1536 },
        { path: "ventes/rg/b", position: 2048 },
      ])
    })

    it("should renumber the folder alone when the gap between the two neighbours is too small", async () => {
      await page("ventes/serre")
      await page("ventes/voisin")
      for (const name of ["a", "b", "c"]) await page(`ventes/serre/${name}`)
      for (const name of ["x", "y"]) await page(`ventes/voisin/${name}`)
      await fx.admin`update platform.nodes set position = 1 + 1e-7 where org_id = ${o.org.id} and path = 'ventes/serre/b'`
      await fx.admin`update platform.nodes set position = 1 where org_id = ${o.org.id} and path = 'ventes/serre/a'`
      const before = await snapshot()
      const claire = as("claire")
      await placeNode(claire.db, claire.identity, { path: "ventes/serre/c", after: "ventes/serre/a" })
      expect(await children("ventes/serre")).toEqual([
        { path: "ventes/serre/a", position: 1024 },
        { path: "ventes/serre/c", position: 1536 },
        { path: "ventes/serre/b", position: 2048 },
      ])
      const serre = new Set(await Promise.all(["a", "b", "c"].map((name) => fx.nodeId(o.org.id, `ventes/serre/${name}`))))
      expect(changed(before, await snapshot()).filter((id) => !serre.has(id))).toEqual([])
    })

    it("should serve two siblings at the same position in the order of their paths", async () => {
      await page("ventes/egal")
      for (const name of ["z", "y", "x"]) await page(`ventes/egal/${name}`)
      await fx.admin`update platform.nodes set position = 500 where org_id = ${o.org.id} and path in ('ventes/egal/z', 'ventes/egal/y')`
      expect(await served("lea", "ventes/egal")).toEqual(["ventes/egal/y", "ventes/egal/z", "ventes/egal/x"])
    })
  })

  describe("catch-up of the migration", () => {
    it("should give a position to each page without one, keeping the served order, and leave the placed pages and their dates alone", async () => {
      const rollback = new Error("rollback")
      // Lu avant la transaction : elle verrouille `nodes`, qu'aucune autre connexion ne lit avant son retour en arrière.
      const ventes = await fx.nodeId(o.org.id, "ventes")
      const outcome = await fx.admin
        .begin(async (sql) => {
          // L'état d'avant la migration, le temps de la transaction : la position facultative, rien ne la pose.
          await sql`alter table platform.nodes alter column position drop not null`
          await sql`alter table platform.nodes disable trigger nodes_position_at_end`
          const insert = async (parentId: string, path: string, position: number | null, trashed = false) => {
            const [row] = await sql<{ id: string }[]>`
              insert into platform.nodes (org_id, parent_id, path, title, summary, position, deleted_at)
              values (${o.org.id}, ${parentId}, ${path}, ${path}, 'Une page.', ${position}, ${trashed ? sql`now()` : null}) returning id`
            return row.id
          }
          const mixte = await insert(ventes, "ventes/mixte", null)
          await insert(mixte, "ventes/mixte/sans_b", null)
          await insert(mixte, "ventes/mixte/place_2", 2048)
          await insert(mixte, "ventes/mixte/sans_a", null)
          await insert(mixte, "ventes/mixte/place_1", 1024)
          await insert(mixte, "ventes/mixte/egal_b", -10)
          await insert(mixte, "ventes/mixte/egal_a", -10)
          await insert(mixte, "ventes/mixte/jete_sans", null, true)
          await insert(mixte, "ventes/mixte/jete_loin", 99_999, true)
          const vide = await insert(mixte, "ventes/mixte/sans_c", null)
          for (const path of ["ventes/mixte/sans_c/z", "ventes/mixte/sans_c/a", "ventes/mixte/sans_c/m"]) await insert(vide, path, null)

          type Row = { id: string; parent_id: string; path: string; position: number | null; updated_at: string; deleted_at: string | null }
          const read = () => sql<Row[]>`
            select id, parent_id, path, position, updated_at::text, deleted_at::text from platform.nodes
             where org_id = ${o.org.id} and (path = 'ventes/mixte' or starts_with(path, 'ventes/mixte/'))`
          const order = (rows: readonly Row[], compare: (a: Row, b: Row) => number) => {
            const parents = [...new Set(rows.map((row) => row.parent_id))].sort()
            return parents.map((parent) => rows.filter((row) => row.parent_id === parent && row.deleted_at === null).sort(compare).map((row) => row.path))
          }
          const before = await read()
          const servedOrder = order(before, servedBefore)

          await sql.unsafe(catchUp())
          const after = await read()
          const byId = new Map(after.map((row) => [row.id, row]))
          const result = {
            nulls: after.filter((row) => row.position === null).map((row) => row.path),
            order: order(after, (a, b) => Number(a.position) - Number(b.position) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
            placedMoved: before.filter((row) => row.position !== null && byId.get(row.id)?.position !== row.position).map((row) => row.path),
            datesMoved: before.filter((row) => byId.get(row.id)?.updated_at !== row.updated_at).map((row) => row.path),
            mixte: Object.fromEntries(after.filter((row) => row.parent_id !== ventes).map((row) => [row.path, row.position])),
            served: servedOrder,
          }
          throw Object.assign(rollback, { result })
        })
        .then(
          () => null,
          (error: unknown) => {
            if (error !== rollback) throw error
            return (rollback as Error & { result: unknown }).result
          },
        )
      const result = outcome as { nulls: string[]; order: string[][]; served: string[][]; placedMoved: string[]; datesMoved: string[]; mixte: Record<string, number> }
      expect(result.nulls).toEqual([])
      expect(result.order).toEqual(result.served)
      expect(result.placedMoved).toEqual([])
      expect(result.datesMoved).toEqual([])
      // À la suite de la plus grande position du dossier, corbeille comprise (99 999), par chemin.
      expect(result.mixte).toMatchObject({
        "ventes/mixte/egal_a": -10,
        "ventes/mixte/egal_b": -10,
        "ventes/mixte/place_1": 1024,
        "ventes/mixte/place_2": 2048,
        "ventes/mixte/jete_loin": 99_999,
        "ventes/mixte/jete_sans": 99_999 + 1024,
        "ventes/mixte/sans_a": 99_999 + 2048,
        "ventes/mixte/sans_b": 99_999 + 3072,
        "ventes/mixte/sans_c": 99_999 + 4096,
        "ventes/mixte/sans_c/a": 1024,
        "ventes/mixte/sans_c/m": 2048,
        "ventes/mixte/sans_c/z": 3072,
      })
      // Après le retour en arrière : la colonne obligatoire, le déclencheur actif.
      const [column] = await fx.admin<{ is_nullable: string }[]>`
        select is_nullable from information_schema.columns where table_schema = 'platform' and table_name = 'nodes' and column_name = 'position'`
      expect(column).toEqual({ is_nullable: "NO" })
    })
  })
})
