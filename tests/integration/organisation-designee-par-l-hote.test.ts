// @vitest-environment node
// L'organisation désignée par l'hôte (`identite-et-connexion.md` § Organisation et appartenance), sur une vraie base et
// par les vraies portes : à une adresse commune qu'aucune organisation n'a dans `org_domains`, l'hôte désigne
// l'organisation de chaque requête par son id (`servedOrg` de l'API, `org` du MCP) ; la bonne organisation est servie,
// une organisation dont la personne n'est pas membre est refusée (`not_member`), un id inconnu ou mal formé aussi
// (`unknown_org`) ; sans l'option, l'adresse désigne l'organisation comme avant ; `org_by_id` se lit sous `anon` ; la liste des
// organisations d'une personne porte le lien que l'hôte bâtit pour chacune. Données jetables (`t<hex>`).
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { handleMcpPost } from "../../packages/plateforme/mcp/handler"
import { resolveIdentity, type OrgLinks, type ServedOrg } from "../../packages/plateforme/server/identity"
import { listMyOrganisations } from "../../packages/plateforme/server/organisations"
import { withAnonSession } from "../../packages/plateforme/server/sql"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const VERSION = "20261217065217"
const pending = (await pendingMigrations()).includes(VERSION)
const PROTOCOL = "2025-06-18"

/** L'adresse commune de l'hôte : elle ne sert aucune organisation par `org_domains`. */
const SHARED = `desk-${hex(3)}.example.test`

const suite = !sqlConfigured
  ? `organisation designated by the host (${SQL_SKIP_REASON})`
  : pending
    ? `organisation designated by the host (${pendingReason([VERSION])})`
    : "organisation designated by the host at a shared address"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let a: SqlReferenceOrg
  let b: SqlReferenceOrg
  let elsewhere: SqlReferenceOrg
  let leaToken: string

  /** Les liens que l'hôte donne : l'adresse commune, et l'organisation en paramètre. */
  const links: OrgLinks = ({ id }) => ({ origin: `https://${SHARED}`, params: { espace: id } })
  const designate = (id: string): ServedOrg => () => ({ id })

  /** La porte de l'API, sous la session de lea, à `host` ; l'organisation désignée par l'hôte quand `id` est donné. */
  function gate(path: string, options: { host?: string; id?: string | null } = {}): Promise<Response> {
    const host = options.host ?? SHARED
    const request = new Request(`https://${host}/api/platform/${path}`, { headers: { "x-forwarded-proto": "https", "x-forwarded-host": host } })
    const { id } = options
    const designated = id === undefined ? {} : { servedOrg: id === null ? () => null : designate(id), links }
    return handlePlateforme(request, { accessToken: leaToken, host, verifyToken: fx.verifyToken, defer: () => {}, ...designated })
  }

  /** Le panneau de l'équipe « ventes » : l'identifiant de l'équipe dit l'organisation servie. */
  async function servedTeam(options: { host?: string; id?: string | null }): Promise<{ status: number; team?: string; code?: string }> {
    const response = await gate("teams/ventes", options)
    const body = (await response.json()) as { data?: { team: { id: string } }; error?: { code: string } }
    return { status: response.status, team: body.data?.team.id, code: body.error?.code }
  }

  beforeAll(async () => {
    fx = createLocalFixtures()
    a = await fx.buildReferenceOrg()
    b = await fx.buildReferenceOrg(a.people)
    elsewhere = await fx.buildReferenceOrg()
    leaToken = (await fx.sessionFor(a.people.lea)).accessToken
  }, 180_000)

  afterAll(async () => {
    await fx?.cleanup()
  }, 180_000)

  it("should read an organisation by its id under anon, with the columns of org_by_host, and no row for an unknown or null id", async () => {
    const byId = (id: string | null) => withAnonSession((sql) => sql`select id, slug, name, prefix from platform.org_by_id(${id}::uuid)`)
    expect(await byId(b.org.id)).toEqual([{ id: b.org.id, slug: b.org.slug, name: b.org.name, prefix: b.org.prefix }])
    expect(await byId(randomUUID())).toEqual([])
    expect(await byId(null)).toEqual([])
  })

  it("should serve, at the shared address, the organisation the host designates, each by its id", async () => {
    expect(await servedTeam({ id: a.org.id })).toEqual({ status: 200, team: a.teams.ventes, code: undefined })
    expect(await servedTeam({ id: b.org.id })).toEqual({ status: 200, team: b.teams.ventes, code: undefined })
  })

  it("should refuse an organisation the person is not a member of (not_member, 403), an unknown or malformed id and no organisation (unknown_org, 404)", async () => {
    expect(await servedTeam({ id: elsewhere.org.id })).toMatchObject({ status: 403, code: "not_member" })
    expect(await servedTeam({ id: randomUUID() })).toMatchObject({ status: 404, code: "unknown_org" })
    // Un slug n'est pas un id : refusé sans lecture, aucun repli sur le slug.
    expect(await servedTeam({ id: a.org.slug })).toMatchObject({ status: 404, code: "unknown_org" })
    expect(await servedTeam({ id: null })).toMatchObject({ status: 404, code: "unknown_org" })
  })

  it("should keep reading the organisation by the address without the option, the shared address serving none", async () => {
    expect(await servedTeam({ host: a.host })).toEqual({ status: 200, team: a.teams.ventes, code: undefined })
    expect(await servedTeam({ host: SHARED })).toMatchObject({ status: 404, code: "unknown_org" })
  })

  it("should serve the MCP of the organisation the host designates at the shared address, and no organisation for an unknown id", async () => {
    const call = (id: string, body: object) =>
      handleMcpPost(
        new Request(`https://${SHARED}/api/mcp`, {
          method: "POST",
          body: JSON.stringify(body),
          headers: {
            "x-forwarded-host": SHARED,
            "x-forwarded-proto": "https",
            authorization: `Bearer ${leaToken}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": PROTOCOL,
          },
        }),
        { verifyToken: fx.verifyToken, defer: () => {}, org: designate(id) },
      )
    const tools = async (id: string) => {
      const response = await call(id, { jsonrpc: "2.0", id: 1, method: "tools/list" })
      const text = await response.text()
      const data = text.split("\n").find((line) => line.startsWith("data: "))
      const message = JSON.parse(data ? data.slice("data: ".length) : text) as { result?: { tools: { name: string }[] } }
      return { status: response.status, names: message.result?.tools.map((tool) => tool.name) ?? [] }
    }
    const served = await tools(b.org.id)
    expect(served.status).toBe(200)
    expect(served.names).toContain(`${b.org.prefix}_context`)
    expect(served.names.some((name) => name.startsWith(`${a.org.prefix}_`))).toBe(false)
    // Un id inconnu : aucune organisation, le 404 d'une adresse inconnue.
    expect((await call(randomUUID(), { jsonrpc: "2.0", id: 2, method: "tools/list" })).status).toBe(404)
  })

  it("should list the organisations of the person with the link the host builds for each", async () => {
    const lea = a.people.lea
    const identity = await resolveIdentity(fx.as(lea), { id: a.org.id }, { userId: lea.id, email: lea.email })
    const listed = await listMyOrganisations(fx.as(lea), identity, null, { links })
    const mine = listed.filter((organisation) => [a.org.id, b.org.id].includes(organisation.id))
    expect(mine.map(({ id, href, current }) => ({ id, href, current })).sort((x, y) => x.id.localeCompare(y.id))).toEqual(
      [
        { id: a.org.id, href: `https://${SHARED}/?espace=${a.org.id}`, current: true },
        { id: b.org.id, href: `https://${SHARED}/?espace=${b.org.id}`, current: false },
      ].sort((x, y) => x.id.localeCompare(y.id)),
    )
    // Sans les liens de l'hôte, la liste ne change pas : aucune `href`.
    expect((await listMyOrganisations(fx.as(lea), identity)).every((organisation) => !("href" in organisation))).toBe(true)
  })
})
