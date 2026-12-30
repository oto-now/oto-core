// @vitest-environment node
// Les favoris de chacun (migration `20261229193100`), par la porte entière (`POST nodes/favorite`, puis `GET nodes/tree`) et
// en SQL direct : une personne garde et retire un contenu qu'elle lit, le retrouve dans son arbre, dans l'ordre d'ajout ;
// personne d'autre ne le voit, ni dans l'arbre, ni en base, ni dans le journal ; un contenu devenu illisible n'y est plus.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { NODE_FAVORITES_MAX, setNodeFavorite } from "@otomata_tech/oto_platform/server"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { visibleTree } from "../../packages/plateforme/server/nodes/tree"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, failureOf, seedWithAdmin, sqlConfigured, SQL_SKIP_REASON, type SeededData } from "../helpers/sql"

// Le client de la personne sur la base, que `createPlatformDb` rend pendant l'appel (comme `api-rail.test.ts`).
const gate = vi.hoisted(() => ({ token: "gate-token", db: null as PlatformDb | null }))

vi.mock("../../packages/plateforme/server/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/db")>()
  return { ...original, createPlatformDb: vi.fn((session: Parameters<typeof original.createPlatformDb>[0]) => gate.db ?? original.createPlatformDb(session)) }
})

const VERSION = "20261229193100"
const pending = (await pendingMigrations()).includes(VERSION)
const suite = !sqlConfigured ? `the favorites (${SQL_SKIP_REASON})` : pending ? `the favorites (${pendingReason([VERSION])})` : "the favorites of a person"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 60_000 }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed, { nodes: [{ path: "annonces", title: "Annonces" }, { path: "annonces/salons", title: "Salons" }] })
  }, 180_000)

  afterEach(async () => {
    vi.restoreAllMocks()
    await seed.admin`delete from platform.node_favorites where org_id = ${ref.org.id}`
  })

  afterAll(async () => {
    await seed?.cleanup()
  })

  async function call(person: Person, method: "GET" | "POST", resource: string, body?: unknown) {
    const { id, email } = ref.people[person]
    gate.db = await ref.db(person)
    try {
      const request = new Request(`https://${ref.org.host}/api/platform/${resource}`, {
        method,
        headers: { "x-forwarded-proto": "https", "content-type": "application/json", origin: `https://${ref.org.host}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const verifyToken = async () => ({ token: gate.token, clientId: "", scopes: [], extra: { sub: id, email } })
      const response = await handlePlateforme(request, { accessToken: gate.token, host: ref.org.host, verifyToken })
      return { status: response.status, body: await response.json() }
    } finally {
      gate.db = null
    }
  }

  const keep = (person: Person, path: string, favorite = true) => call(person, "POST", "nodes/favorite", { path, favorite })
  const favorites = async (person: Person) => (await call(person, "GET", "nodes/tree")).body.data.favorites

  it("should keep and drop a content, twice without harm, served in the order added, to her alone", async () => {
    expect(await keep("claire", "annonces/salons")).toEqual({ status: 200, body: { data: { path: "annonces/salons", favorite: true } } })
    await keep("claire", "annonces")
    await keep("claire", "annonces/salons")
    expect(await favorites("claire")).toEqual(["annonces/salons", "annonces"])
    // Ada administre l'organisation : les favoris de Claire ne lui sont pas servis.
    expect(await favorites("ada")).toEqual([])

    await keep("claire", "annonces/salons", false)
    expect((await keep("claire", "annonces/salons", false)).status).toBe(200)
    expect(await favorites("claire")).toEqual(["annonces"])
  })

  it("should not serve them with a subtree", async () => {
    await keep("claire", "annonces")
    expect((await call("claire", "GET", "nodes/tree?root=annonces")).body.data).not.toHaveProperty("favorites")
  })

  it("should answer a content she does not read as an unknown one, and refuse a malformed body", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    // Paul (Support) ne lit pas les devis de Ventes.
    expect((await keep("paul", "ventes/devis")).body.error.code).toBe("not_found")
    expect((await keep("paul", "inconnu")).body.error.code).toBe("not_found")
    expect(await call("paul", "POST", "nodes/favorite", { path: "annonces" })).toMatchObject({ status: 400, body: { error: { code: "invalid_arguments" } } })
    expect(await favorites("paul")).toEqual([])
  })

  it("should no longer serve a favorite in the bin, and serve it again once restored", async () => {
    await keep("claire", "annonces/salons")
    await seed.admin`update platform.nodes set deleted_at = now() where id = ${ref.nodeId("annonces/salons")}`
    expect(await favorites("claire")).toEqual([])
    await seed.admin`update platform.nodes set deleted_at = null where id = ${ref.nodeId("annonces/salons")}`
    expect(await favorites("claire")).toEqual(["annonces/salons"])
  })

  it("should write no line in the journal, kept or refused, that whoever administers reads", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const lines = async () => (await seed.admin<{ n: number }[]>`select count(*)::int as n from platform.journal where org_id = ${ref.org.id}`)[0].n
    const before = await lines()
    await keep("claire", "annonces")
    await keep("claire", "inconnu")
    await new Promise((done) => setTimeout(done, 300))
    expect(await lines()).toBe(before)
  })

  it(`should refuse one more than ${NODE_FAVORITES_MAX}, and still take a favorite again`, async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { id } = ref.people.claire
    await seed.admin`
      with made as (
        insert into platform.nodes (org_id, parent_id, path, title, summary, status, revision)
        select org_id, id, path || '/f' || n, 'F' || n, 'Une page.', 'published', 1 from platform.nodes, generate_series(1, ${NODE_FAVORITES_MAX}) as n where id = ${ref.nodeId("annonces")}
        returning id, org_id)
      insert into platform.node_favorites (org_id, user_id, node_id) select org_id, ${id}, id from made`
    expect(await keep("claire", "annonces")).toMatchObject({ status: 409, body: { error: { code: "conflict" } } })
    expect((await keep("claire", "annonces/f1")).status).toBe(200)
    await seed.admin`delete from platform.nodes where parent_id = ${ref.nodeId("annonces")} and path like 'annonces/f%'`
  })

  it.each([undefined, "server"] as const)("should let a person read, add and drop in the base her own rows only, of what she reads (session %s)", async (session) => {
    const { claire, paul } = ref.people
    await keep("claire", "annonces")
    const org = ref.org.id
    const attempt = async (who: { id: string; email: string }, query: Parameters<ReturnType<typeof asCaller>["tx"]>[0]) => {
      let rows = 0
      const failure = await failureOf(asCaller(who.id, who.email).tx(async (sql) => (rows = ((await query(sql)) as unknown[]).length), session))
      return failure ? failure.code : rows
    }
    const add = (user: string, path: string) => (sql: Parameters<Parameters<ReturnType<typeof asCaller>["tx"]>[0]>[0]) =>
      sql`insert into platform.node_favorites (org_id, user_id, node_id) values (${org}, ${user}, ${ref.nodeId(path)}) returning node_id`
    expect({
      reads: await attempt(paul, (sql) => sql`select node_id from platform.node_favorites where org_id = ${org}`),
      drops: await attempt(paul, (sql) => sql`delete from platform.node_favorites where org_id = ${org} returning node_id`),
      forClaire: await attempt(paul, add(claire.id, "annonces/salons")),
      hidden: await attempt(paul, add(paul.id, "ventes/devis")),
      changes: await attempt(claire, (sql) => sql`update platform.node_favorites set created_at = now() where org_id = ${org} returning node_id`),
      own: await attempt(paul, add(paul.id, "annonces")),
    }).toEqual({ reads: 0, drops: 0, forClaire: "42501", hidden: "42501", changes: "42501", own: 1 })
    expect(await favorites("claire")).toEqual(["annonces"])
  })

  it("should neither serve nor keep favorites for the platform team entered by an open access, who is no member", async () => {
    const identity = { ...ref.identityOf("ada"), viaGrant: true }
    const db = await ref.db("ada")
    expect(await visibleTree(db, identity)).not.toHaveProperty("favorites")
    await expect(setNodeFavorite(db, identity, { path: "annonces", favorite: true })).rejects.toMatchObject({ code: "forbidden" })
  })

  it("should leave with the person who leaves the organisation", async () => {
    const guest = seed.person()
    await seed.addMember(ref.org.id, guest)
    await seed.admin`insert into platform.node_favorites (org_id, user_id, node_id) values (${ref.org.id}, ${guest.id}, ${ref.nodeId("annonces")})`
    await seed.admin`delete from platform.members where org_id = ${ref.org.id} and user_id = ${guest.id}`
    expect(await seed.admin`select node_id from platform.node_favorites where user_id = ${guest.id}`).toHaveLength(0)
  })
})
