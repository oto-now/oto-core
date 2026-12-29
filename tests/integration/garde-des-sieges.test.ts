// @vitest-environment node
// La garde des sièges au branchement (`connecteurs-et-comptes.md` § Compte de l'hôte et compte rattaché), sur une vraie
// base et par la vraie porte : pour un connecteur à sièges (`host_seats_max`), seule une personne qui tient un siège
// valide (désignée, parmi les `max` premières) relie un compte, au départ (`POST hosted-link`, avant tout appel au tiers,
// relien direct compris), au retour (`GET hosted-link/callback`, sous le verrou de la ligne de membre, face à un retrait
// concurrent) et à la réactivation d'un compte relié (`enableAccount`, par le contrôle qu'elle partage avec la reconnexion d'un
// consentement, `reactivationRefusal`) ; la liaison d'un compte neuf ou désactivé, sous les capacités de l'hôte
// (`accounts_per_owner_max`, `account_owner_kinds`). Sans source de limites, rien ne change ; une source sans
// `host_seats_max` pour le connecteur refuse en `internal`, sans rien écrire. Un faux port
// du branchement tient lieu du tiers : aucun réseau. Clé et identifiants tirés à l'exécution.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import { assignConnectorSeat, callFunction, enableAccount, registerOrgLimits, removeConnectorSeat, setAccountRule } from "@otomata_tech/oto_platform/server"
import type { OrgLimits } from "../../packages/plateforme/schemas"
import { reactivationRefusal } from "../../packages/plateforme/server/connectors/account-changes"
import { probeAccount } from "../../packages/plateforme/server/connectors/probe"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { startHostedLink } from "../../packages/plateforme/server/connectors/hosted-link"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { orgLimits } from "../../packages/plateforme/server/limits"
import { fakeHostedLinks, HOSTED_ACCEPTED, HOSTED_TERMS, hostedConnector } from "../factories/described-connector"
import { forgetAgreements, giveAgreement } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlReferenceOrg, type TestSql } from "../helpers/sql"

const VERSION = "20261217105132"
const missing = (await pendingMigrations()).filter((version) => version === VERSION)
const pending = missing.length > 0

const CONNECTOR = `t${hex(4)}`
const LABEL = "Hosted Crm"
const KEY = `hk_${randomBytes(16).toString("hex")}`
type Caller = "ada" | "lea" | "claire"
type Task = () => Promise<void>

async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

const suite = !sqlConfigured ? `seat guard (${SQL_SKIP_REASON})` : pending ? `seat guard (${pendingReason(missing)})` : "only a designated person takes a seat of a connector"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: LocalFixtures
  let admin: TestSql
  let o: SqlReferenceOrg
  let o2: SqlReferenceOrg
  let fake: ReturnType<typeof fakeHostedLinks>
  const tokens = new Map<Caller, string>()
  const people = new Map<string, { db: PlatformDb; identity: Identity }>()
  const limits = new Map<string, OrgLimits>()
  const origin = (org: SqlReferenceOrg) => `https://${org.host}`
  const who = (caller: Caller) => `${caller}@contoso.test`
  const person = (caller: Caller, org = o) => {
    const found = people.get(`${caller}@${org.org.id}`)
    if (!found) throw new Error(`no person ${caller}`)
    return found
  }
  /** Les sièges que l'hôte vend à `org` pour le connecteur ; `null` : aucun (le connecteur n'a pas de sièges). */
  const seats = (org: SqlReferenceOrg, max: number | null) => {
    if (max === null) limits.delete(org.org.id)
    else limits.set(org.org.id, { host_seats_max: { [CONNECTOR]: max } })
  }
  /** Désigne `caller` dans `org` (par Ada, administratrice), à la date `at` si elle est donnée. */
  const designate = async (caller: Caller, org = o, at?: string) => {
    const ada = person("ada", org)
    await assignConnectorSeat(ada.db, ada.identity, { connector: CONNECTOR, userId: o.people[caller].id })
    if (at) await admin`update platform.connector_seats set assigned_at = ${at} where org_id = ${org.org.id} and connector = ${CONNECTOR} and user_id = ${o.people[caller].id}`
  }

  async function gate(caller: Caller, org: SqlReferenceOrg, path: string, body?: unknown): Promise<Response> {
    const tasks: Task[] = []
    const request = new Request(`${origin(org)}/api/platform/${path}`, {
      method: body === undefined ? "GET" : "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin: origin(org), "x-forwarded-proto": "https", "content-type": "application/json", "user-agent": "garde-des-sieges-test" },
    })
    const response = await handlePlateforme(request, { accessToken: tokens.get(caller) ?? null, host: org.host, verifyToken: fx.verifyToken, defer: (task) => tasks.push(task) })
    for (const task of tasks) await task()
    return response
  }

  async function start(caller: Caller, org = o): Promise<{ status: number; url: string; error?: { code: string; message: string } }> {
    const response = await gate(caller, org, "hosted-link", { connector: CONNECTOR, terms: HOSTED_ACCEPTED })
    const answer = (await response.json()) as { data?: { url: string }; error?: { code: string; message: string } }
    return { status: response.status, url: answer.data?.url ?? "", error: answer.error }
  }

  /** Le retour, avec l'identifiant du compte que le tiers liste, comme il l'ajoute à l'adresse. */
  async function back(caller: Caller, requestId: string, org = o): Promise<URL> {
    const response = await gate(caller, org, `hosted-link/callback?${new URLSearchParams({ request: requestId, account_id: fake.state.accounts[0].id }).toString()}`)
    expect(response.status).toBe(302)
    return new URL(response.headers.get("location") ?? "")
  }

  const lastRequest = async (caller: Caller, org = o) =>
    (
      await admin<{ id: string; created_at: Date }[]>`
        select id, created_at from platform.hosted_link_requests
         where org_id = ${org.org.id} and user_id = ${o.people[caller].id} order by created_at desc limit 1`
    )[0]
  const requestsOf = async (caller: Caller, org = o) =>
    (await admin`select 1 from platform.hosted_link_requests where org_id = ${org.org.id} and user_id = ${o.people[caller].id}`).length

  /** Un compte créé chez le tiers juste après la demande, vivant, que le faux port liste. */
  const createdAtThirdParty = (request: { created_at: Date }, id: string, caller: Caller) => {
    fake.state.accounts = [{ id, createdAt: new Date(request.created_at.getTime() + 60_000).toISOString(), probe: "alive", who: who(caller) }]
  }

  const accountsOf = (caller: Caller, org = o) =>
    admin<{ id: string; status: string; status_reason: string | null; linked_id: string | null }[]>`
      select id, status, status_reason, linked_id from platform.accounts
       where org_id = ${org.org.id} and connector = ${CONNECTOR} and owner_user_id = ${o.people[caller].id} order by created_at`
  const outcome = (location: URL) => [location.searchParams.get("hosted"), location.searchParams.get("reason") ?? location.searchParams.get("account")]

  beforeAll(async () => {
    fake = fakeHostedLinks()
    fx = createLocalFixtures()
    admin = testAdminSql()
    await admin`insert into platform.connectors (name, label) values (${CONNECTOR}, ${LABEL})`
    o = await fx.buildReferenceOrg()
    o2 = await fx.buildReferenceOrg(o.people)
    for (const org of [o, o2]) {
      await fx.addActivation(org.org.id, CONNECTOR)
      for (const caller of ["ada", "lea", "claire"] as const) {
        const user = o.people[caller]
        tokens.set(caller, (await fx.sessionFor(user)).accessToken)
        const db = fx.as(user)
        people.set(`${caller}@${org.org.id}`, { db, identity: await resolveIdentity(db, org.host, { userId: user.id, email: user.email }) })
      }
    }
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    registerOrgLimits(null)
    try {
      await fx?.cleanup()
      await admin`delete from platform.hosted_releases where connector = ${CONNECTOR}`
      await forgetAgreements(admin, CONNECTOR)
      await admin`delete from platform.connectors where name = ${CONNECTOR}`
    } finally {
      await admin?.end({ timeout: 5 })
    }
  }, 180_000)

  beforeEach(async () => {
    fake = fakeHostedLinks()
    // L'hôte déclare le connecteur avant de poser ses sièges (README : `registerConnectors` d'abord).
    registerConnectors([hostedConnector(CONNECTOR)], { hostCredentials: { [CONNECTOR]: () => ({ api_key: KEY }) }, hostedLinks: { [CONNECTOR]: fake.port }, hostedTerms: { [CONNECTOR]: HOSTED_TERMS } })
    limits.clear()
    registerOrgLimits({ read: ({ id }) => limits.get(id) ?? null })
    vi.spyOn(console, "error").mockImplementation(() => {})
    await admin`delete from platform.hosted_link_requests where connector = ${CONNECTOR}`
    await admin`delete from platform.accounts where connector = ${CONNECTOR}`
    await admin`delete from platform.connector_seats where connector = ${CONNECTOR}`
    await admin`delete from platform.hosted_releases where connector = ${CONNECTOR}`
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should refuse to start a link for a person without a seat, before any request or call to the third party, naming the administrators", async () => {
    seats(o, 2)
    const { status, url, error } = await start("lea")
    expect([status, url, error?.code]).toEqual([403, "", "forbidden"])
    const lea = person("lea")
    const refused = await refusal(startHostedLink(lea.db, lea.identity, { connector: CONNECTOR, terms: HOSTED_ACCEPTED }, { origin: origin(o) }))
    expect(refused.code).toBe("forbidden")
    expect(refused.details).toEqual({ reason: "seat_required", refusal: "seat_required", administrators: [{ name: expect.any(String) }] })
    expect(refused.message).toMatch(new RegExp(`^You have no seat for ${LABEL} in ${o.org.name}: ask the administrators of ${o.org.name} \\(.+\\) to assign you one\\.$`))
    // Ni demande posée, ni appel au port.
    expect([fake.calls.length, await requestsOf("lea")]).toEqual([0, 0])

    await designate("lea")
    const designated = await start("lea")
    expect([designated.status, designated.url, fake.calls.map((call) => call.method)]).toEqual([200, fake.state.url, ["createLink"]])
  })

  it("should start a link as before when no source of limits is registered, no seat needed", async () => {
    registerOrgLimits(null)
    const { status, url } = await start("lea")
    expect([status, url, fake.calls.map((call) => call.method)]).toEqual([200, fake.state.url, ["createLink"]])
  })

  it("should refuse with internal, writing nothing, at the start, the return and the reactivation, when the source answers without the connector's ceiling", async () => {
    seats(o, 2)
    await designate("lea")
    await start("lea")
    const request = await lastRequest("lea")
    const [account] = await admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, status_reason, linked_id)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${o.people.lea.id}, ${`Compte ${hex(4)}`}, 'reel', 'disabled', 'seat_removed', ${`old-${hex(4)}`})
      returning id`
    // La source répond sans `host_seats_max` pour ce connecteur (abonnement introuvable, cache vide) : une clé absente
    // n'ouvre pas le connecteur à tous.
    seats(o, null)
    const errors = vi.mocked(console.error)
    const before = { requests: await requestsOf("lea"), accounts: await accountsOf("lea") }
    fake.calls.length = 0

    const started = await start("lea")
    expect([started.status, started.url, started.error?.code]).toEqual([500, "", "internal"])
    // Au départ, ni demande posée ni appel au tiers.
    expect(fake.calls).toEqual([])
    createdAtThirdParty(request, `lea-${hex(4)}`, "lea")
    expect(outcome(await back("lea", request.id))).toEqual(["failed", "internal"])
    const lea = person("lea")
    expect((await refusal(enableAccount(lea.db, lea.identity, { account_id: account.id }))).code).toBe("internal")

    expect(fake.calls.filter((call) => call.method === "createLink")).toEqual([])
    expect({ requests: await requestsOf("lea"), accounts: await accountsOf("lea") }).toEqual(before)
    expect(errors.mock.calls.flat().join(" ")).toContain(`no host_seats_max for ${CONNECTOR}`)
  })

  it("should enable an account never linked at the third party when the source answers without the connector's ceiling", async () => {
    const [account] = await admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, status_reason)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${o.people.lea.id}, ${`Compte ${hex(4)}`}, 'reel', 'disabled', 'seat_removed')
      returning id`
    // Aucun siège posé : la source enregistrée répond sans `host_seats_max` pour ce connecteur. Un compte jamais relié ne
    // coûte rien à l'hôte : le plafond n'est pas lu, la clé absente ne le refuse pas.
    const lea = person("lea")
    expect((await enableAccount(lea.db, lea.identity, { account_id: account.id })).status).toBe("active")
    expect((await accountsOf("lea")).map((row) => [row.status, row.linked_id])).toEqual([["active", null]])
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).not.toContain(`no host_seats_max for ${CONNECTOR}`)
  })

  it("should refuse the return of a person whose seat went away since the start, linking nothing, the address saying seat_required", async () => {
    seats(o, 2)
    await designate("lea")
    await start("lea")
    const request = await lastRequest("lea")
    await admin`delete from platform.connector_seats where org_id = ${o.org.id} and connector = ${CONNECTOR}`
    createdAtThirdParty(request, `lea-${hex(4)}`, "lea")

    expect(outcome(await back("lea", request.id))).toEqual(["failed", "seat_required"])
    expect(await accountsOf("lea")).toEqual([])
    // La demande reste ouverte : désignée de nouveau, la même demande relie.
    await designate("lea")
    expect(outcome(await back("lea", request.id))).toEqual(["connected", `${who("lea")} (${CONNECTOR})`])
    expect((await accountsOf("lea")).map((account) => account.status)).toEqual(["active"])
  })

  it("should refuse at the return a designation beyond a lowered ceiling not yet trimmed, and let the first designations link and reconnect", async () => {
    seats(o, 2)
    await designate("lea", o, "2026-01-01T00:00:00Z")
    await designate("claire", o, "2026-02-01T00:00:00Z")
    await start("lea")
    await start("claire")
    const [leaRequest, claireRequest] = [await lastRequest("lea"), await lastRequest("claire")]
    // L'hôte abaisse le plafond sans `syncHostSeats` : la désignation la plus récente ne tient plus de siège valide.
    seats(o, 1)

    const claireId = `claire-${hex(4)}`
    createdAtThirdParty(claireRequest, claireId, "claire")
    expect(outcome(await back("claire", claireRequest.id))).toEqual(["failed", "seat_required"])
    expect(await accountsOf("claire")).toEqual([])
    // Le départ aussi la refuse désormais, avant le tiers.
    fake.calls.length = 0
    expect((await start("claire")).error?.code).toBe("forbidden")
    expect(fake.calls).toEqual([])

    // La demande restée ouverte de Claire couvrirait le compte de Léa (`ambiguous_candidates`) : elle est retirée.
    await admin`delete from platform.hosted_link_requests where user_id = ${o.people.claire.id} and connector = ${CONNECTOR}`
    const leaId = `lea-${hex(4)}`
    createdAtThirdParty(leaRequest, leaId, "lea")
    expect(outcome(await back("lea", leaRequest.id))).toEqual(["connected", `${who("lea")} (${CONNECTOR})`])
    // La reconnexion de la personne désignée : son identifiant vivant se relie au départ, sans le lien du tiers.
    fake.calls.length = 0
    const again = new URL((await start("lea")).url)
    expect([again.searchParams.get("hosted"), fake.calls.map((call) => call.method)]).toEqual(["connected", ["probe"]])
    expect(await accountsOf("lea")).toEqual([{ id: expect.any(String), status: "active", status_reason: null, linked_id: leaId }])
  })

  it("should make a link wait for a concurrent removal of the person's seat, then refuse it, leaving no account", async () => {
    seats(o, 2)
    await designate("lea")
    await start("lea")
    const request = await lastRequest("lea")
    const second = testAdminSql()
    try {
      let removed: () => void = () => undefined
      let commit: () => void = () => undefined
      const removedNow = new Promise<void>((resolve) => (removed = resolve))
      const committed = new Promise<void>((resolve) => (commit = resolve))
      // Le retrait de la désignation tenu ouvert sur une seconde connexion, sa ligne de membre prise.
      const removal = second.begin(async (tx) => {
        await tx`select platform.release_seat_holder(${o.org.id}, ${o.people.lea.id}, ${CONNECTOR})`
        removed()
        await committed
      })
      await removedNow
      let settled = false
      const lea = person("lea")
      const linking = lea.db
        .tx(
          (sql) => sql<{ refusal: string | null }[]>`
            select refusal from platform.link_hosted_account(${request.id}::uuid, ${`lea-${hex(4)}`}, now(), ${`Compte ${hex(4)}`}, 2)`,
          "server",
        )
        .finally(() => (settled = true))
      // Sans le verrou partagé de la ligne de membre, la liaison aboutirait pendant ce délai, avant le retrait.
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(settled).toBe(false)
      commit()
      await removal
      expect((await linking)[0].refusal).toBe("seat_required")
      expect(await accountsOf("lea")).toEqual([])
    } finally {
      await second.end({ timeout: 5 })
    }
  })

  it("should refuse to enable a linked account removed with its seat until its person holds a valid seat again", async () => {
    seats(o, 1)
    const linkedId = `lea-${hex(4)}`
    const [account] = await admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, status_reason, linked_id)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${o.people.lea.id}, ${`Compte ${hex(4)}`}, 'reel', 'disabled', 'seat_removed', ${linkedId})
      returning id`
    await giveAgreement(admin, account.id)
    const lea = person("lea")

    const refused = await refusal(enableAccount(lea.db, lea.identity, { account_id: account.id }))
    expect([refused.code, refused.details?.reason, refused.details?.administrators]).toEqual(["forbidden", "seat_required", [{ name: expect.any(String) }]])
    expect(refused.message).toMatch(new RegExp(`^You have no seat for ${LABEL} in ${o.org.name}: ask `))
    expect((await accountsOf("lea")).map((row) => [row.status, row.status_reason])).toEqual([["disabled", "seat_removed"]])
    // Le contrôle commun à la réactivation et à la reconnexion d'un consentement (`reactivationRefusal`) : sans siège.
    const check = async () =>
      lea.db.tx(async (sql) => reactivationRefusal(sql, { db: lea.db, identity: lea.identity, limits: await orgLimits(lea.identity.org) }, { id: account.id, connector: CONNECTOR, owner: { kind: "user", teamId: null, userId: o.people.lea.id }, served: null }), "server")
    expect(await check()).toBe("seatless")

    await designate("lea")
    expect(await check()).toBeNull()
    const enabled = await enableAccount(lea.db, lea.identity, { account_id: account.id })
    expect(enabled.status).toBe("active")
    expect((await accountsOf("lea")).map((row) => row.status)).toEqual(["active"])
  })

  it("should not enable a seat_removed account without a seat, after the removal gesture itself, nor for a designation beyond a lowered ceiling", async () => {
    seats(o, 2)
    await designate("lea", o, "2026-01-01T00:00:00Z")
    const [account] = await admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${o.people.lea.id}, ${`Compte ${hex(4)}`}, 'reel', 'active', ${`lea-${hex(4)}`})
      returning id`
    await giveAgreement(admin, account.id)
    const ada = person("ada")
    await removeConnectorSeat(ada.db, ada.identity, { connector: CONNECTOR, userId: o.people.lea.id })
    const state = async () => (await accountsOf("lea")).map((row) => [row.status, row.status_reason])
    expect(await state()).toEqual([["disabled", "seat_removed"]])
    const lea = person("lea")
    const enable = () => enableAccount(lea.db, lea.identity, { account_id: account.id })

    // Sans désignation : refusé, le compte reste désactivé.
    expect((await refusal(enable())).details?.reason).toBe("seat_required")
    expect(await state()).toEqual([["disabled", "seat_removed"]])

    // Désignée de nouveau, après Claire, puis le plafond abaissé à 1 sans mise au plafond : pas un siège valide.
    await designate("claire", o, "2026-01-02T00:00:00Z")
    await designate("lea", o, "2026-01-03T00:00:00Z")
    seats(o, 1)
    expect((await refusal(enable())).details?.reason).toBe("seat_required")
    expect(await state()).toEqual([["disabled", "seat_removed"]])

    // Parmi les premières désignations : réactivé.
    seats(o, 2)
    expect((await enable()).status).toBe("active")
  })

  /** Un compte actif de `caller`, relié chez le tiers, posé comme le ferait le branchement. */
  const linkedAccount = async (caller: Caller): Promise<{ id: string; label: string }> => {
    const [row] = await admin<{ id: string; label: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${o.people[caller].id}, ${`Compte ${hex(4)}`}, 'reel', 'active', ${`${caller}-${hex(4)}`})
      returning id, label`
    return row
  }
  /** Le tiers de l'appel : ce qui y est envoyé. */
  const thirdParty = () => {
    const sent: string[] = []
    vi.stubGlobal("fetch", async (url: string | URL | Request) => {
      sent.push(String(url instanceof Request ? url.url : url))
      return new Response(JSON.stringify({ id: "1", data: [] }), { status: 200, headers: { "content-type": "application/json" } })
    })
    return sent
  }

  it("should refuse a call without a valid seat before anything is sent, at the ceiling read from the host, and serve it again with one", async () => {
    const sent = thirdParty()
    try {
      const account = await linkedAccount("lea")
      const lea = person("lea")
      const call = (fn: string, args: Record<string, unknown> = {}) => callFunction(lea.db, lea.identity, { function: `${CONNECTOR}${fn}`, arguments: args }, { origin: origin(o) })
      const company = () => call(".get_company")

      // Sans siège : refusé, la fonction sensible comprise, avant son récapitulatif.
      seats(o, 2)
      const refused = await refusal(company())
      expect([refused.code, refused.details?.reason, refused.details?.administrators]).toEqual(["forbidden", "seat_required", [{ name: expect.any(String) }]])
      expect(refused.message).toMatch(new RegExp(`^You have no seat for ${LABEL} in ${o.org.name}: ask .* to assign you one\\.$`))
      const sensitive = await refusal(call("_act.post_entry", { label: "Fees", lines: [{ debit: "15.00" }, { credit: "15" }] }))
      expect(sensitive.details?.reason).toBe("seat_required")
      expect(sent).toEqual([])

      // Désignée après Claire : servie dans le plafond, refusée dès qu'il baisse, sans mise au plafond ; puis à 0.
      await designate("claire", o, "2026-01-01T00:00:00Z")
      await designate("lea", o, "2026-01-02T00:00:00Z")
      expect((await company()).status).toBe("done")
      expect(sent).toHaveLength(1)
      for (const max of [1, 0]) {
        seats(o, max)
        expect((await refusal(company())).details?.reason).toBe("seat_required")
      }
      expect(await accountsOf("lea")).toMatchObject([{ id: account.id, status: "active" }])
      expect(sent).toHaveLength(1)
      seats(o, 2)
      expect((await company()).status).toBe("done")

      // La source sans la clé du connecteur : refusé en `internal`. Sans source : pas de sièges, servi.
      // La source en panne, de même. Le refus dit de réessayer, pas de demander un siège.
      const failing = () => {
        throw new Error("secret of the host")
      }
      for (const read of [() => null, failing]) {
        registerOrgLimits({ read })
        const unread = await refusal(company())
        expect([unread.code, unread.details, unread.message]).toEqual(["internal", { reason: "seat_unread" }, `The seats for ${LABEL} could not be checked: nothing was sent. Retry in a moment.`])
      }
      expect(sent).toHaveLength(2)
      await admin`delete from platform.connector_seats where connector = ${CONNECTOR}`
      registerOrgLimits(null)
      expect((await company()).status).toBe("done")
      expect(sent).toHaveLength(3)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("should not reach the third party to test the account of a person without a seat, saying why", async () => {
    seats(o, 1)
    const account = await linkedAccount("lea")
    const lea = person("lea")
    const sent = thirdParty()
    try {
      const probe = await probeAccount(lea.db, lea.identity, { account_id: account.id }, { origin: origin(o) })
      expect(probe).toMatchObject({ healthy: false, reason: expect.stringMatching(/^You have no seat for /) })
      expect(sent).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("should ask for the seat of the account's owner, not of the person she shared it with", async () => {
    const sent = thirdParty()
    try {
      const account = await linkedAccount("lea")
      // Son accord au texte de l'hôte : elle peut partager.
      await giveAgreement(admin, account.id)
      seats(o, 1)
      await setAccountRule(person("lea").db, person("lea").identity, { accountId: account.id, subject: { kind: "user", id: o.people.claire.id }, level: "read" })
      const claire = person("claire")
      const company = () => callFunction(claire.db, claire.identity, { function: `${CONNECTOR}.get_company`, arguments: {}, account: account.id }, { origin: origin(o) })
      // Claire tient un siège, Léa non.
      await designate("claire")
      const refused = await refusal(company())
      expect([refused.code, refused.details?.reason]).toEqual(["forbidden", "seat_required"])
      expect(refused.message).toMatch(new RegExp(`^The owner of account « ${account.label} » has no seat for ${LABEL} in `))
      expect(sent).toEqual([])
      await admin`delete from platform.connector_seats where connector = ${CONNECTOR}`
      await designate("lea")
      expect((await company()).status).toBe("done")
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("should refuse to relink a disabled account beyond the host's limit of accounts per person, leaving it disabled, and relink it under the limit", async () => {
    limits.set(o.org.id, { host_seats_max: { [CONNECTOR]: 3 }, accounts_per_owner_max: 1 })
    await designate("lea")
    const linkedId = `lea-${hex(4)}`
    await admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${o.people.lea.id}, ${`Autre ${hex(4)}`}, 'reel', 'active')`
    const [disabled] = await admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status, linked_id)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${o.people.lea.id}, ${`${who("lea")} (${CONNECTOR})`}, 'reel', 'disabled', ${linkedId})
      returning id`
    // Son identifiant vit encore chez le tiers : le départ le relie directement, ce qui le réactiverait.
    fake.state.accounts = [{ id: linkedId, createdAt: new Date().toISOString(), probe: "alive", who: who("lea") }]

    const { status, error } = await start("lea")
    expect([status, error?.code]).toEqual([403, "forbidden"])
    expect((await accountsOf("lea")).map((row) => [row.id === disabled.id, row.status])).toEqual([[false, "active"], [true, "disabled"]])

    // Sous la limite, le même départ le relie, actif.
    limits.set(o.org.id, { host_seats_max: { [CONNECTOR]: 3 }, accounts_per_owner_max: 2 })
    expect(new URL((await start("lea")).url).searchParams.get("hosted")).toBe("connected")
    expect((await accountsOf("lea")).map((row) => row.status)).toEqual(["active", "active"])
  })

  it("should refuse to link a new account beyond the host's limit of accounts per person, or for a host that admits no personal account, linking nothing", async () => {
    limits.set(o.org.id, { host_seats_max: { [CONNECTOR]: 3 }, accounts_per_owner_max: 1 })
    await designate("lea")
    await admin`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, status)
      values (${o.org.id}, ${CONNECTOR}, 'user', ${o.people.lea.id}, ${`Autre ${hex(4)}`}, 'reel', 'active')`
    await start("lea")
    const request = await lastRequest("lea")
    createdAtThirdParty(request, `lea-${hex(4)}`, "lea")

    expect(outcome(await back("lea", request.id))).toEqual(["failed", "forbidden"])
    expect((await accountsOf("lea")).map((row) => [row.status, row.linked_id])).toEqual([["active", null]])

    // Sans limite comptée, mais sans compte personnel admis : de même.
    limits.set(o.org.id, { host_seats_max: { [CONNECTOR]: 3 }, account_owner_kinds: ["org"] })
    expect(outcome(await back("lea", request.id))).toEqual(["failed", "forbidden"])
    expect((await accountsOf("lea")).map((row) => [row.status, row.linked_id])).toEqual([["active", null]])
  })

  it("should refuse the direct relink of an id linked in another organisation when the person has no seat here, before any call or link", async () => {
    // Dans `o`, Léa tient un siège et y relie son compte.
    seats(o, 3)
    await designate("lea")
    const id = `lea-${hex(4)}`
    await start("lea")
    createdAtThirdParty(await lastRequest("lea"), id, "lea")
    expect(outcome(await back("lea", (await lastRequest("lea")).id))).toEqual(["connected", `${who("lea")} (${CONNECTOR})`])

    // Dans `o2`, le connecteur a des sièges et Léa n'en a pas : le relien direct est refusé avant la sonde.
    seats(o2, 3)
    fake.calls.length = 0
    const { status, error } = await start("lea", o2)
    expect([status, error?.code]).toEqual([403, "forbidden"])
    expect([fake.calls.length, await requestsOf("lea", o2), (await accountsOf("lea", o2)).length]).toEqual([0, 0, 0])
  })
})
