// @vitest-environment node
// `GET` et `POST nodes/team` (« Transformer en équipe », #445) par la porte de l'API, avec les vrais services sur une vraie
// base : la case de l'adresse redevient un booléen, l'aperçu n'écrit rien, un membre et un contenu qui ne peut pas être une
// équipe sont refusés, le geste rend 201 et tient au journal sur le dossier et l'équipe.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

// Le client que la porte construit : celui de l'appelant que le vérificateur lui a rendu, face SQL seule.
vi.mock("../../packages/plateforme/server/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/db")>()
  const { asCaller } = await import("../helpers/sql")
  return {
    ...original,
    createPlatformDb: vi.fn((session: Parameters<typeof original.createPlatformDb>[0]) =>
      asCaller(session.caller && "userId" in session.caller ? session.caller.userId : "", session.caller?.email ?? undefined),
    ),
  }
})

const SETUP_TIMEOUT = 180_000
const SUITE = "nodes/team routes on a real database"

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: SETUP_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_TEAM_FROM_FOLDER", "1")
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed, { nodes: ["commun", "commun/atelier", "commun/atelier/plans"].map((path) => ({ path, title: path.split("/").at(-1) ?? path })) })
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  /** La porte sous la session d'une personne, puis sa tâche différée (la ligne de journal). */
  async function call(person: Person, method: "GET" | "POST", path: string, body?: unknown) {
    const { id, email } = ref.people[person]
    const tasks: (() => Promise<void>)[] = []
    const request = new Request(`https://${ref.org.host}/api/platform/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "x-forwarded-proto": "https", origin: `https://${ref.org.host}`, "content-type": "application/json" },
    })
    const verifyToken = async () => ({ token: "token", clientId: "", scopes: [], extra: { sub: id, email } })
    const response = await handlePlateforme(request, { accessToken: "token", host: ref.org.host, defer: (task) => tasks.push(task), verifyToken })
    for (const task of tasks) await task()
    return { status: response.status, body: await response.json() }
  }

  // Les issues seules : un geste inscrit aussi, avant de partir, une ligne « commencé » (`api:started`).
  const journal = () => seed.admin<{ tool: string; target: string | null; team_id: string | null; is_error: boolean }[]>`
    select tool, target, team_id, is_error from platform.journal where org_id = ${ref.org.id} and method = 'api' and tool like '%nodes/team' order by id`
  const teams = () => seed.admin<{ slug: string }[]>`select slug from platform.teams where org_id = ${ref.org.id} order by slug`

  it("should preview the team for each value of organisation_reads, refuse any other value, and write neither a team nor a journal line", async () => {
    const before = await teams()
    const kept = await call("ada", "GET", "nodes/team?folder=commun/atelier&name=Atelier&organisation_reads=true")
    expect(kept).toMatchObject({ status: 200, body: { data: { team: { name: "Atelier", slug: "atelier" }, contents: 1, organisationReads: true, totals: { lost: 0 } } } })
    const closed = await call("ada", "GET", "nodes/team?folder=commun/atelier&organisation_reads=false")
    expect(closed).toMatchObject({ status: 200, body: { data: { team: { name: "atelier" }, organisationReads: false } } })
    expect(closed.body.data.totals.lost).toBeGreaterThan(0)
    expect((await call("ada", "GET", "nodes/team?folder=commun/atelier")).body.data.organisationReads).toBe(true)
    for (const reads of ["1", "", "False"]) {
      expect(await call("ada", "GET", `nodes/team?folder=commun/atelier&organisation_reads=${reads}`), reads).toMatchObject({ status: 400, body: { error: { code: "invalid_arguments" } } })
    }
    expect(await teams()).toEqual(before)
    expect(await journal()).toEqual([])
  })

  it("should refuse a member who is not an administrator, at the preview and at the gesture, and a content which cannot be a team, with its reason", async () => {
    expect(await call("lea", "GET", "nodes/team?folder=commun/atelier")).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } })
    expect(await call("lea", "POST", "nodes/team", { folder: "commun/atelier" })).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } })
    expect(await call("ada", "GET", "nodes/team?folder=contexte")).toMatchObject({ status: 400, body: { error: { code: "invalid_arguments", details: { reason: "context" } } } })
    expect(await journal()).toEqual([{ tool: "POST nodes/team", target: "commun/atelier", team_id: null, is_error: true }])
  })

  it("should turn the folder into a team with 201, its path unchanged, journal it on the folder and the team, then refuse it a second time", async () => {
    const { status, body } = await call("ada", "POST", "nodes/team", { folder: "commun/atelier", name: "Atelier", organisation_reads: false })
    expect({ status, team: body.data.team }).toMatchObject({ status: 201, team: { slug: "atelier", name: "Atelier", folder: "commun/atelier" } })
    expect((await journal()).at(-1)).toEqual({ tool: "POST nodes/team", target: "commun/atelier", team_id: body.data.team.id, is_error: false })
    // Ce que relit le rail : l'équipe, avec le chemin de son dossier.
    const tree = await call("ada", "GET", "nodes/tree?include=teams")
    expect(tree.body.data.teams).toContainEqual({ slug: "atelier", name: "Atelier", folder: "commun/atelier" })
    expect(await call("ada", "GET", "nodes/team?folder=commun/atelier")).toMatchObject({ status: 400, body: { error: { details: { reason: "team_folder" } } } })
  })
})
