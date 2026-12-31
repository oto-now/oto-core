// @vitest-environment node
// Passer un compte d'une application OAuth à l'autre (`application-oauth-d-une-organisation.md`), sur une vraie base et par
// la vraie porte : l'ancienne autorisation révoquée si ce compte était le dernier à y tenir, jamais dans le même projet ;
// sans réponse du tiers, inscrite et redemandée par l'exécutant, abandonnée après sept jours ; tant qu'elle attend, elle
// compte comme un compte, pour l'application, une déconnexion, la suppression d'une organisation ou d'une personne ;
// refermer un connecteur en révoquant. Un fournisseur simulé à plusieurs projets, aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { removeOrgOauthApplication, revokingAuthorizations, setAccountRule, unrevokedAuthorizations } from "@otomata_tech/oto_platform/server"
import { deleteOrganization, forgetPerson } from "@otomata_tech/oto_platform/operator"
import { WITHOUT_CONNECTORS } from "../../packages/plateforme/cli/live-grants.mjs"
import type { AdminDeps } from "../../packages/plateforme/mcp/admin/ops"
import { OPENING_OPS } from "../../packages/plateforme/mcp/admin/tools/openings"
import { runJobs } from "../../packages/plateforme/server/jobs/runner"
import { MANAGE_URL, REVOKE_URL } from "../factories/described-connector"
import { applicationsSetup, clientOf, DOMAIN, PROVIDER, VERSION, type ApplicationsSetup, type Client, type Organisation, type Person } from "../helpers/application-d-une-organisation"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const pending = (await pendingMigrations()).includes(VERSION)
const suite = !sqlConfigured ? `changing the OAuth application (${SQL_SKIP_REASON})` : pending ? `changing the OAuth application (${pendingReason([VERSION])})` : "moving an account from one OAuth application to another"

type Refusal = { code?: string; details?: Record<string, unknown> }
const refusal = (run: Promise<unknown>) => run.then((): Refusal => ({}), (error: Refusal) => error)

describe.skipIf(!sqlConfigured || pending).each(["none", "body"] as const)(`${suite}, revoked with client authentication %s`, { timeout: 120_000 }, (clientAuth) => {
  let my: ApplicationsSetup
  let here: Organisation
  let there: Organisation
  let client: Client

  beforeAll(async () => {
    my = await applicationsSetup({ clientAuth })
  }, 180_000)
  afterAll(() => my?.close(), 180_000)
  beforeEach(async () => {
    my.fresh()
    here = await my.organisation()
    there = await my.organisation()
    client = clientOf("100")
    for (const name of [my.CALENDAR, my.DRIVE]) await my.openTo(here.staff, name, "org")
    await my.setApplication(here.ada, client)
  }, 60_000)
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await my.clear()
  })

  type Row = { id: string; user_id: string; token_ciphertext: string | null; application_id: string | null; attempts: number; failed_at: Date | null }
  const waiting = (org = here) => my.admin<Row[]>`select id, user_id, token_ciphertext, application_id, attempts, failed_at from platform.pending_revocations where org_id = ${org.org.org.id} order by created_at`
  /** Le temps passe : l'essai suivant est dû, et l'inscription vieillit de `days` jours. */
  const later = (days = 0) => my.admin`update platform.pending_revocations set next_attempt_at = now(), created_at = created_at - make_interval(days => ${days}) where token_ciphertext is not null`
  const toHost = (org = here, name = my.CALENDAR) => my.openTo(org.staff, name, "host")
  const revoked = () => my.provider().sent.filter((request) => request.url === REVOKE_URL)
  const remove = (ada: Person) => refusal(removeOrgOauthApplication(ada.db, ada.identity, { provider: PROVIDER }))
  const alive = (person = here.lea) => my.provider().alive(person.email)

  /** Un compte passé de l'application de l'organisation à celle de l'hôte, le tiers en panne : l'ancienne autorisation attend. */
  async function moved(person = here.lea) {
    const account = await my.connect(person, my.CALENDAR)
    await toHost()
    my.provider().state.revocation = "is down"
    await my.connect(person, my.CALENDAR)
    return account
  }

  it("should revoke the former authorization once this account was its last, and keep the account, its loans and its new tokens", async () => {
    const before = await my.connect(here.lea, my.CALENDAR)
    await setAccountRule(here.lea.db, here.lea.identity, { accountId: before.id, subject: { kind: "user", id: here.claire.identity.user.id }, level: "write" })
    await toHost()
    const after = await my.connect(here.lea, my.CALENDAR)
    expect([after.id, after.application_id, after.status]).toEqual([before.id, null, "active"])
    expect(revoked().map((request) => [request.client, request.form.get("client_id")])).toEqual([[client.clientId, clientAuth === "body" ? client.clientId : null]])
    expect([alive(), await waiting()]).toEqual([[my.hostClient.clientId], []])
    expect((await my.call(here.claire, my.CALENDAR, { account: after.id })).status).toBe("done")
    expect(await remove(here.ada)).toEqual({})

    // Dans l'autre sens : l'application de l'hôte rendue de même.
    await my.openTo(here.staff, my.CALENDAR, "org")
    const next = await my.setApplication(here.ada, clientOf("300"))
    await my.connect(here.lea, my.CALENDAR)
    expect([revoked().at(-1)?.client, alive()]).toEqual([my.hostClient.clientId, [next.clientId]])
  })

  it("should keep the former authorization while another account lives on it", async () => {
    await my.connect(here.lea, my.CALENDAR)
    await my.connect(here.lea, my.DRIVE)
    await toHost()
    await my.connect(here.lea, my.CALENDAR)
    my.provider().expire()
    expect([revoked(), await waiting(), (await my.call(here.lea, my.DRIVE)).status]).toEqual([[], [], "done"])
    await toHost(here, my.DRIVE)
    await my.connect(here.lea, my.DRIVE)
    expect([revoked().length, alive()]).toEqual([1, [my.hostClient.clientId]])
  })

  it("should never ask for a revocation when the account comes back to the same project", async () => {
    await my.connect(here.lea, my.CALENDAR)
    await my.connect(here.lea, my.CALENDAR)
    // Un autre client du même projet, posé pour les mêmes comptes : la même autorisation chez le tiers.
    const twin = clientOf("100")
    my.provider().know(twin)
    await my.admin`update platform.org_oauth_applications set client_id = ${twin.clientId} where org_id = ${here.org.org.id}`
    await my.setApplication(here.ada, twin)
    await my.connect(here.lea, my.CALENDAR)
    my.provider().expire()
    expect([revoked(), await waiting(), (await my.call(here.lea, my.CALENDAR)).status]).toEqual([[], [], "done"])
  })

  it("should store the new tokens when the provider does not confirm, then revoke the former authorization at the next run", async () => {
    await moved()
    const [row, ...others] = await waiting()
    expect(others).toEqual([])
    expect([row.token_ciphertext?.startsWith("v2:"), row.attempts, (await my.call(here.lea, my.CALENDAR)).status]).toEqual([true, 1, "done"])
    // Elle compte comme un compte : l'application ne se retire pas.
    expect(await remove(here.ada)).toMatchObject({ code: "conflict", details: { reason: "application_in_use", count: 1 } })

    my.provider().state.revocation = "confirms"
    const asked = revoked().length
    await runJobs({ limit: 1 })
    expect(revoked()).toHaveLength(asked)
    await later()
    await runJobs({ limit: 1 })
    expect(revoked().at(-1)?.client).toBe(client.clientId)
    expect([revoked().length - asked, await waiting(), alive(), await remove(here.ada)]).toEqual([1, [], [my.hostClient.clientId], {}])
  })

  it("should give up after seven days: the token erased, the failure in the person's journal, and where to withdraw it told to them alone", async () => {
    await moved()
    my.provider().state.revocation = "refuses"
    await later(6)
    await runJobs({ limit: 1 })
    expect(await waiting()).toMatchObject([{ attempts: 2, failed_at: null }])
    await later(2)
    await runJobs({ limit: 1 })
    expect(await waiting()).toMatchObject([{ token_ciphertext: null, application_id: null, failed_at: expect.any(Date) }])
    const lines = await my.admin<{ error: string; user_id: string }[]>`select error, user_id from platform.journal where org_id = ${here.org.org.id} and tool = 'connector.revocation'`
    expect(lines).toEqual([{ user_id: here.lea.identity.user.id, error: expect.stringContaining(MANAGE_URL) }])
    expect(await unrevokedAuthorizations(here.lea.db, here.lea.identity)).toMatchObject([{ connector: my.CALENDAR, provider: "Tiers", manageUrl: MANAGE_URL }])
    expect(await unrevokedAuthorizations(here.ada.db, here.ada.identity)).toEqual([])
    // Plus rien n'est tenu : l'application se retire, et rien n'est redemandé.
    const asked = revoked().length
    await runJobs({ limit: 1 })
    expect([revoked().length - asked, await remove(here.ada)]).toEqual([0, {}])
    const everything = my.logged() + JSON.stringify(lines)
    for (const secret of [...my.provider().issued(), client.clientSecret, here.lea.email]) expect(everything).not.toContain(secret)
  })

  it("should drop a waiting revocation without asking when an account has come back to that authorization", async () => {
    await moved()
    await my.openTo(here.staff, my.CALENDAR, "org")
    my.provider().state.revocation = "confirms"
    await my.connect(here.lea, my.CALENDAR)
    const hostOnly = revoked().filter((request) => request.client === my.hostClient.clientId).length
    const asked = revoked().length
    await later()
    await runJobs({ limit: 1 })
    my.provider().expire()
    expect([hostOnly, revoked().length - asked, await waiting(), (await my.call(here.lea, my.CALENDAR)).status]).toEqual([1, 0, [], "done"])
  })

  it("should not revoke at a disconnection what a waiting revocation still holds, and leave the last word to it", async () => {
    await my.openTo(there.staff, my.CALENDAR, "org")
    const other = clientOf("100")
    await my.setApplication(there.ada, other)
    // Tirée : une autre suite, sur la même base, tient sinon la même autorisation.
    const who = `shared-${hex(4)}@${DOMAIN}`
    await my.connect(here.lea, my.CALENDAR, who)
    // L'attente inscrite pour cette autorisation, puis un compte d'une autre organisation dans le même projet.
    await toHost()
    my.provider().state.revocation = "is down"
    await my.connect(here.lea, my.CALENDAR, who)
    const theirs = await my.connect(there.lea, my.CALENDAR, who)
    my.provider().state.revocation = "confirms"
    const asked = revoked().length
    expect(await my.disconnect(there.lea, theirs.id)).toBe(200)
    expect([revoked().length - asked, (await waiting()).length]).toEqual([0, 1])
    await later()
    await runJobs({ limit: 1 })
    expect([revoked().length - asked, await waiting(), my.provider().alive(who)]).toEqual([1, [], [my.hostClient.clientId]])
  })

  it("should let two accounts of the same authorizations cross without waiting for each other", async () => {
    await toHost(here, my.DRIVE)
    await my.connect(here.lea, my.CALENDAR)
    await my.connect(here.lea, my.DRIVE)
    await toHost(here, my.CALENDAR)
    await my.openTo(here.staff, my.DRIVE, "org")
    const crossed = await Promise.all([my.connect(here.lea, my.CALENDAR), my.connect(here.lea, my.DRIVE)])
    expect(crossed.map((account) => account.application_id === null)).toEqual([true, false])
    // Rien ne reste à révoquer : demandée, ou tenue par l'autre compte. Un code échangé pendant que le tiers révoque peut
    // donner un jeton déjà mort (la limite de toute déconnexion) : ce que valent les jetons ne se juge pas ici.
    await later()
    await runJobs({ limit: 1 })
    expect(await waiting()).toEqual([])
  })

  describe("deleting", () => {
    const printed: string[] = []
    const said = { print: (line: string) => void printed.push(line), printError: (line: string) => void printed.push(line) }
    const deleteHere = (more: object = {}) => deleteOrganization({ org: here.org.org.slug, by: my.staffUser.email, withoutStorage: true, yes: true, authorizations: revokingAuthorizations, ...said, ...more })
    const forget = (person: Person) => forgetPerson({ person: person.identity.user.id, by: my.staffUser.email, yes: true, authorizations: revokingAuthorizations, ...said })
    const left = async () =>
      (await my.admin<{ org: boolean; apps: number; accounts: number }[]>`
        select exists (select 1 from platform.orgs where id = ${here.org.org.id}) as org,
               (select count(*)::int from platform.org_oauth_applications where org_id = ${here.org.org.id}) as apps,
               (select count(*)::int from platform.accounts where org_id = ${here.org.org.id} and provider_grant is not null) as accounts`)[0]

    it("should revoke an organisation's accounts and its waiting authorizations before erasing them, and stop when the provider does not confirm", async () => {
      await moved()
      await my.openTo(here.staff, my.CALENDAR, "org")
      await my.connect(here.claire, my.CALENDAR)
      // Deux autorisations par l'application de l'organisation (une en attente), une par celle de l'hôte.
      expect(await deleteHere()).toBe(1)
      expect([await left(), (await waiting()).length]).toEqual([{ org: true, apps: 1, accounts: 2 }, 1])
      expect(await deleteHere({ authorizations: WITHOUT_CONNECTORS })).toBe(1)

      my.provider().state.revocation = "confirms"
      expect(await deleteHere()).toBe(0)
      expect([await left(), await waiting(), alive(), alive(here.claire)]).toEqual([{ org: false, apps: 0, accounts: 0 }, [], [], []])
      expect(printed.join("\n")).not.toContain(client.clientSecret)
    })

    it("should delete an organisation whose accounts are gone, with its application and its openings", async () => {
      const account = await my.connect(here.lea, my.CALENDAR)
      await my.disconnect(here.lea, account.id)
      expect([await deleteHere(), await left()]).toEqual([0, { org: false, apps: 0, accounts: 0 }])
    })

    it("should treat a person as an organisation: their waiting authorization alone is enough to stop, then goes first", async () => {
      const account = await moved()
      await my.admin`delete from platform.accounts where id = ${account.id}`
      expect([await forget(here.lea), (await waiting()).length]).toEqual([1, 1])
      my.provider().state.revocation = "confirms"
      expect([await forget(here.lea), await waiting(), (await left()).org]).toEqual([0, [], true])
      expect(alive()).toEqual([my.hostClient.clientId])
      expect(await my.admin`select 1 from platform.members where user_id = ${here.lea.identity.user.id}`).toHaveLength(0)
    })
  })

  it("should withdraw the authorizations of a closed connector when asked, and finish on a second run what the provider did not confirm", async () => {
    const deps = { db: here.staff.db, caller: { userId: my.staffUser.id, email: my.staffUser.email }, origin: "https://admin.example.invalid" } satisfies AdminDeps
    const close = (input: object = {}) => OPENING_OPS.close_connector.run({ deps, identity: here.staff.identity, input: { org: here.org.org.slug, connector: my.CALENDAR, revoke: true, ...input }, ctx: "" })
    const [lea] = [await my.connect(here.lea, my.CALENDAR), await my.connect(here.claire, my.CALENDAR), await my.connect(here.lea, my.DRIVE)]
    expect((await close()).text).toContain("2 connected accounts (2 live authorizations at the provider) are withdrawn")
    expect((await refusal(OPENING_OPS.close_connector.run({ deps, identity: here.ada.identity, input: { org: here.org.org.slug, connector: my.CALENDAR, revoke: true, confirm: true }, ctx: "" }))).code).toBe("forbidden")
    my.provider().state.revocation = "is down"
    // L'autorisation de Léa sert encore Drive : son compte se vide sans qu'elle tombe.
    expect((await close({ confirm: true })).data).toMatchObject({ authorizations: { revoked: 0, kept: 1, left: 1 } })
    my.provider().state.revocation = "confirms"
    expect((await close({ confirm: true })).data).toMatchObject({ authorizations: { revoked: 1, kept: 0, left: 0 } })
    expect([alive(here.claire), alive(), (await my.call(here.lea, my.DRIVE)).status]).toEqual([[], [client.clientId], "done"])
    const [emptied] = await my.accountsOf(here.lea, my.CALENDAR)
    expect([emptied.id, emptied.status, emptied.secret_ciphertext, emptied.token_ciphertext, emptied.application_id]).toEqual([lea.id, "error", null, null, null])
  })
})
