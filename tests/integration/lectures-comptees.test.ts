// @vitest-environment node
// Une lecture faite avant l'accord (`confirm.reads`) et le grand livre de la clé de l'hôte, sur une vraie base
// (`connecteurs-et-comptes.md` § Lire avant de demander l'accord, § Grand livre de la clé de l'hôte) : une lecture qui
// déclare `per: request` est réservée avant de partir, puis réglée, à la demande d'accord comme à l'exécution ; refusée
// par le service, sa réservation est libérée et rien ne reste inscrit. Faux service local, aucun réseau.
import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { draftPayload, fakeService, readingConnector } from "../factories/confirm-reads"
import { hex } from "../helpers/plateforme"
import { refusalOf } from "../helpers/porte-d-un-connecteur"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const CONNECTOR = `t${hex(4)}`
const SUITE = "the ledger of a read made before approval"

/** Le connecteur de lecture, sur la clé de l'hôte, sa lecture d'un brouillon comptée à l'appel. */
function countedConnector(): ConnectorDefinition {
  const base = readingConnector(CONNECTOR)
  return {
    ...base,
    credential: [{ name: "api_key", label: "API key", secret: true, holder: "host" }],
    modes: ["platform"],
    functions: base.functions.map((fn) => (fn.name === `${CONNECTOR}.get_draft` ? { ...fn, cost: { per: "request" as const } } : fn)),
  } as ConnectorDefinition
}

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: 60_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let db: PlatformDb
  let identity: Identity
  let account: string
  let service: Awaited<ReturnType<typeof fakeService>>

  const lines = () => fx.admin`
    select user_id, account_id, function, unit, worst::float8 as worst, quantity::float8 as quantity, state
      from platform.usage_ledger where org_id = ${o.org.id} and connector = ${CONNECTOR} order by held_at`
  const send = (id: string, confirm?: true) =>
    callFunction(db, identity, { function: `${CONNECTOR}_act.send_draft`, arguments: { draft_id: id }, account: "Crm", ...(confirm ? { confirm } : {}) }, { origin: "https://acme.test" })
  const line = (state: "held" | "settled") => ({ user_id: identity.user.id, account_id: account, function: `${CONNECTOR}.get_draft`, unit: "requests", worst: 1, quantity: 1, state })

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    registerConnectors([countedConnector()], { hostCredentials: { [CONNECTOR]: () => ({ api_key: `hk_${hex(12)}` }) } })
    fx = createSqlFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${CONNECTOR}, 'Crm')`
    o = await fx.buildReferenceOrg()
    await fx.addActivation(o.org.id, CONNECTOR)
    db = fx.as(o.people.ada)
    identity = await resolveIdentity(db, o.host, { userId: o.people.ada.id, email: o.people.ada.email })
    account = await fx.createAccount(o.org.id, { connector: CONNECTOR, ownerKind: "org", label: "Crm", mode: "reel" })
    service = await fakeService()
  }, 180_000)

  beforeEach(() => {
    service.answers.clear()
    service.requests.length = 0
    vi.stubGlobal("fetch", service.fetch)
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await fx.admin`delete from platform.usage_ledger where org_id = ${o.org.id}`
  })

  afterAll(async () => {
    registerConnectors([])
    vi.unstubAllEnvs()
    await service?.close()
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      await admin`delete from platform.connectors where name = ${CONNECTOR}`
    } finally {
      await admin.end({ timeout: 5 })
    }
  }, 180_000)

  it("should hold the read before it leaves, then settle it, at the request for approval and at the run", async () => {
    const id = hex(4)
    service.answers.set(`/drafts/${id}`, { body: { id, message: { payload: draftPayload("Hello") } } })
    const during: unknown[][] = []
    vi.stubGlobal("fetch", async (...call: Parameters<typeof service.fetch>) => {
      during.push([...(await lines())])
      return service.fetch(...call)
    })
    expect((await send(id)).status).toBe("needs_confirmation")
    expect(during).toEqual([[line("held")]])
    expect(await lines()).toEqual([line("settled")])
    expect((await send(id, true)).status).toBe("done")
    expect(service.writes()).toEqual(["POST /v2/drafts/send"])
    // Relue avant d'envoyer : un second appel au service, une seconde ligne ; l'envoi ne déclare aucun coût.
    expect(await lines()).toEqual([line("settled"), line("settled")])
  })

  it("should release the hold of a read that the service refused, and leave nothing in the ledger", async () => {
    const id = hex(4)
    const during: unknown[][] = []
    vi.stubGlobal("fetch", async (...call: Parameters<typeof service.fetch>) => {
      during.push([...(await lines())])
      return service.fetch(...call)
    })
    for (const confirm of [undefined, true] as const) {
      expect((await refusalOf(send(id, confirm))).details?.reason).toBe("confirm_read_failed")
      expect(await lines()).toEqual([])
    }
    expect(during).toEqual([[line("held")], [line("held")]])
    expect(service.writes()).toEqual([])
  })
})
