// @vitest-environment node
// L'organisation désignée par l'hôte (`identite-et-connexion.md` § Organisation et appartenance), sur une vraie base et
// par les vraies portes : à une adresse commune qu'aucune organisation n'a dans `org_domains`, l'hôte désigne
// l'organisation de chaque requête par son slug (`servedOrg` de l'API, `org` du MCP) ; la bonne organisation est servie,
// une organisation dont la personne n'est pas membre est refusée (`not_member`), un slug inconnu aussi (`unknown_org`) ;
// sans l'option, l'adresse désigne l'organisation comme avant ; `org_by_slug` se lit sous `anon` ; la liste des
// organisations d'une personne porte le lien que l'hôte bâtit pour chacune. Données jetables (`t<hex>`).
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

const VERSION = "20261217052816"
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
  const links: OrgLinks = ({ slug }) => ({ origin: `https://${SHARED}`, params: { espace: slug } })
  const designate = (slug: string): ServedOrg => () => ({ slug })

  /** La porte de l'API, sous la session de lea, à `host` ; l'organisation désignée par l'hôte quand `slug` est donné. */
  function gate(path: string, options: { host?: string; slug?: string | null } = {}): Promise<Response> {
    const host = options.host ?? SHARED
    const request = new Request(`https://${host}/api/platform/${path}`, { headers: { "x-forwarded-proto": "https", "x-forwarded-host": host } })
    const { slug } = options
    const designated = slug === undefined ? {} : { servedOrg: slug === null ? () => null : designate(slug), links }
    return handlePlateforme(request, { accessToken: leaToken, host, verifyToken: fx.verifyToken, defer: () => {}, ...designated })
  }

  /** Le panneau de l'équipe « ventes » : l'identifiant de l'équipe dit l'organisation servie. */
  async function servedTeam(options: { host?: string; slug?: string | null }): Promise<{ status: number; team?: string; code?: string }> {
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

  it("should read an organisation by its slug under anon, with the columns of org_by_host, and no row for an unknown or null slug", async () => {
    const bySlug = (slug: string | null) => withAnonSession((sql) => sql`select id, slug, name, prefix from platform.org_by_slug(${slug})`)
    expect(await bySlug(b.org.slug)).toEqual([{ id: b.org.id, slug: b.org.slug, name: b.org.name, prefix: b.org.prefix }])
    expect(await bySlug(`t${hex(4)}`)).toEqual([])
    expect(await bySlug(null)).toEqual([])
  })

  it("should serve, at the shared address, the organisation the host designates, each by its slug", async () => {
    expect(await servedTeam({ slug: a.org.slug })).toEqual({ status: 200, team: a.teams.ventes, code: undefined })
    expect(await servedTeam({ slug: b.org.slug })).toEqual({ status: 200, team: b.teams.ventes, code: undefined })
  })

  it("should refuse an organisation the person is not a member of (not_member, 403), an unknown slug and no organisation (unknown_org, 404)", async () => {
    expect(await servedTeam({ slug: elsewhere.org.slug })).toMatchObject({ status: 403, code: "not_member" })
    expect(await servedTeam({ slug: `t${hex(4)}` })).toMatchObject({ status: 404, code: "unknown_org" })
    expect(await servedTeam({ slug: null })).toMatchObject({ status: 404, code: "unknown_org" })
  })

  it("should keep reading the organisation by the address without the option, the shared address serving none", async () => {
    expect(await servedTeam({ host: a.host })).toEqual({ status: 200, team: a.teams.ventes, code: undefined })
    expect(await servedTeam({ host: SHARED })).toMatchObject({ status: 404, code: "unknown_org" })
  })

  it("should serve the MCP of the organisation the host designates at the shared address, and no organisation for an unknown slug", async () => {
    const call = (slug: string, body: object) =>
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
        { verifyToken: fx.verifyToken, defer: () => {}, org: designate(slug) },
      )
    const tools = async (slug: string) => {
      const response = await call(slug, { jsonrpc: "2.0", id: 1, method: "tools/list" })
      const text = await response.text()
      const data = text.split("\n").find((line) => line.startsWith("data: "))
      const message = JSON.parse(data ? data.slice("data: ".length) : text) as { result?: { tools: { name: string }[] } }
      return { status: response.status, names: message.result?.tools.map((tool) => tool.name) ?? [] }
    }
    const served = await tools(b.org.slug)
    expect(served.status).toBe(200)
    expect(served.names).toContain(`${b.org.prefix}_context`)
    expect(served.names.some((name) => name.startsWith(`${a.org.prefix}_`))).toBe(false)
    // Un slug inconnu : aucune organisation, le 404 d'une adresse inconnue.
    expect((await call(`t${hex(4)}`, { jsonrpc: "2.0", id: 2, method: "tools/list" })).status).toBe(404)
  })

  it("should list the organisations of the person with the link the host builds for each", async () => {
    const lea = a.people.lea
    const identity = await resolveIdentity(fx.as(lea), { slug: a.org.slug }, { userId: lea.id, email: lea.email })
    const listed = await listMyOrganisations(fx.as(lea), identity, null, { links })
    const mine = listed.filter((organisation) => [a.org.id, b.org.id].includes(organisation.id))
    expect(mine.map(({ id, href, current }) => ({ id, href, current })).sort((x, y) => x.id.localeCompare(y.id))).toEqual(
      [
        { id: a.org.id, href: `https://${SHARED}/?espace=${a.org.slug}`, current: true },
        { id: b.org.id, href: `https://${SHARED}/?espace=${b.org.slug}`, current: false },
      ].sort((x, y) => x.id.localeCompare(y.id)),
    )
    // Sans les liens de l'hôte, la liste ne change pas : aucune `href`.
    expect((await listMyOrganisations(fx.as(lea), identity)).every((organisation) => !("href" in organisation))).toBe(true)
  })
})
