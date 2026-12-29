// @vitest-environment node
// Un compte hébergé ne sert qu'à son connecteur (`connecteurs-et-comptes.md` § Compte de l'hôte et compte rattaché) : deux
// connecteurs d'un même fournisseur, une seule clé de l'hôte, chacun son port, qui ne liste que les comptes de son
// réseau (`listAccounts`, le contrat de `HostedLinkProvider`). Au branchement comme à l'appel. Ports faux, aucun réseau.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { HostedLinkProvider } from "../../packages/plateforme/server/connectors/definition"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { HOSTED_ACCEPTED, HOSTED_TERMS, hostedConnector } from "../factories/described-connector"
import { forgetAgreements } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261229135000"
const pending = (await pendingMigrations()).includes(VERSION)
const [A, B] = [`a${hex(4)}`, `b${hex(4)}`]
const suite = !sqlConfigured ? `one account, one connector (${SQL_SKIP_REASON})` : pending ? `one account, one connector (${pendingReason([VERSION])})` : "a hosted account serves its own connector only"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  /** Les comptes de la clé chez le fournisseur, de tous ses réseaux. */
  let accounts: { id: string; network: string; createdAt: string }[] = []
  let called: string[] = []

  const portOf = (network: string): HostedLinkProvider => ({
    createLink: async () => ({ url: "https://provider.example.test/link" }),
    listAccounts: async () => accounts.filter((account) => account.network === network).map(({ id, createdAt }) => ({ id, createdAt })),
    probe: async (id) => (accounts.some((account) => account.id === id && account.network === network) ? { state: "alive", label: `lea ${network}` } : { state: "dead" }),
  })
  const linkedOf = async (connector: string) => (await door.admin<{ linked_id: string }[]>`select linked_id from platform.accounts where connector = ${connector}`).map((row) => row.linked_id)
  const start = (connector: string) => door.gate("lea", "hosted-link", { connector, terms: HOSTED_ACCEPTED })
  async function back(connector: string, id: string) {
    const [request] = await door.admin<{ id: string }[]>`select id from platform.hosted_link_requests where connector = ${connector} order by created_at desc limit 1`
    const { location } = await door.gate("lea", `hosted-link/callback?request=${request.id}&account_id=${id}`)
    return [location?.searchParams.get("hosted"), location?.searchParams.get("reason") ?? null]
  }
  const list = (connector: string, account?: string) => {
    const { db, identity } = door.people.lea
    return callFunction(db, identity, { function: `${connector}.list_contacts`, ...(account ? { account } : {}) }, { origin: door.origin })
  }

  beforeAll(async () => {
    const both = <T,>(value: (name: string) => T) => ({ [A]: value(A), [B]: value(B) })
    registerConnectors([hostedConnector(A), hostedConnector(B)], { hostCredentials: both(() => () => ({ api_key: "one-key" })), hostedLinks: both(portOf), hostedTerms: both(() => HOSTED_TERMS) })
    door = await connectorDoor(A, "Network A")
    await door.admin`insert into platform.connectors (name, label) values (${B}, 'Network B')`
    await door.fx.addActivation(door.o.org.id, B)
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    registerConnectors([])
    if (!door) return
    await door.admin`delete from platform.accounts where connector = ${B}`
    await door.admin`delete from platform.hosted_link_requests where connector = ${B}`
    await door.admin`delete from platform.hosted_releases where connector = ${B}`
    await door.admin`delete from platform.connector_activations where connector = ${B}`
    await forgetAgreements(door.admin, B)
    await door.admin`delete from platform.connectors where name = ${B}`
    await door.cleanup()
  }, 180_000)
  beforeEach(() => {
    called = []
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.stubGlobal("fetch", async (url: unknown) => {
      called.push(String(url instanceof Request ? url.url : url))
      return new Response(JSON.stringify({ items: [{ id: "c-1" }], has_more: false }), { headers: { "content-type": "application/json" } })
    })
  })

  it("should neither link nor call the account of one connector through the other, each serving with its own", async () => {
    const soon = () => new Date(Date.now() + 60_000).toISOString()
    await start(A)
    accounts = [{ id: "acc-a", network: A, createdAt: soon() }]
    expect(await back(A, "acc-a")).toEqual(["connected", null])

    // Au branchement : ni repris du premier connecteur, ni relié par l'identifiant que porterait l'adresse de retour.
    expect((await start(B)).data?.url).toBe("https://provider.example.test/link")
    expect(await back(B, "acc-a")).toEqual(["failed", "no_candidate"])
    expect([await linkedOf(A), await linkedOf(B)]).toEqual([["acc-a"], []])

    // À l'appel : le second connecteur n'a pas de compte, même nommé.
    const [{ label }] = await door.admin<{ label: string }[]>`select label from platform.accounts where connector = ${A}`
    for (const named of [undefined, label]) await expect(list(B, named)).rejects.toMatchObject({ name: "PlatformError" })
    expect(called).toEqual([])

    accounts.push({ id: "acc-b", network: B, createdAt: soon() })
    expect(await back(B, "acc-b")).toEqual(["connected", null])
    expect([(await list(A)).status, (await list(B)).status]).toEqual(["done", "done"])
    expect(called).toHaveLength(2)
    expect([called[0].includes("acc-a"), called[0].includes("acc-b"), called[1].includes("acc-a"), called[1].includes("acc-b")]).toEqual([true, false, false, true])
  })
})
