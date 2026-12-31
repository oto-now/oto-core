// @vitest-environment node
// Se connecter par l'application OAuth de l'organisation (`application-oauth-d-une-organisation.md`), sur une vraie base et
// par la vraie porte : saisir, remplacer et retirer l'application ; aucun repli sur celle de l'hôte ; chaque compte se
// renouvelle et se révoque par celle qui l'a connecté ; l'application remplacée entre le départ et le retour n'envoie rien ;
// le domaine se lit dans le jeton d'identité, avant tout rangement ; la base refuse l'application d'une autre
// organisation ; le secret ne paraît nulle part. Un fournisseur simulé à plusieurs projets, aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { orgOauthApplications, removeOrgOauthApplication, setOrgOauthApplication } from "@otomata_tech/oto_platform/server"
import { filePickerStep } from "../../packages/plateforme/server/connectors/picked-files"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { filePickerOf } from "../factories/described-connector"
import { applicationsSetup, BOUND_TO, clientOf, DOMAIN, PROVIDER, TOKEN_URL, VERSION, type ApplicationsSetup, type Client, type Organisation, type Person } from "../helpers/application-d-une-organisation"
import { projectOf } from "../helpers/oauth-projects"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const pending = (await pendingMigrations()).includes(VERSION)
const suite = !sqlConfigured ? `an organisation's OAuth application (${SQL_SKIP_REASON})` : pending ? `an organisation's OAuth application (${pendingReason([VERSION])})` : "an organisation's own OAuth application"

type Refusal = { code?: string; message?: string; details?: Record<string, unknown> }
const refusal = (run: Promise<unknown>) => run.then((): Refusal => ({}), (error: Refusal) => error)
const coded = async (run: Promise<unknown>) => (await refusal(run)).code ?? "done"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let my: ApplicationsSetup
  let here: Organisation
  let there: Organisation

  beforeAll(async () => {
    my = await applicationsSetup()
    here = await my.organisation()
    there = await my.organisation()
  }, 180_000)
  afterAll(() => my?.close(), 180_000)
  beforeEach(() => my.fresh())
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    my.register()
    await my.clear()
  })

  const input = (client: Client, more: object = {}) => ({ provider: PROVIDER, client_id: client.clientId, client_secret: client.clientSecret, bound_to: BOUND_TO, ...more })
  const setBy = (person: Person, client: Client, more?: object) => setOrgOauthApplication(person.db, person.identity, input(client, more))
  const remove = (person: Person) => removeOrgOauthApplication(person.db, person.identity, { provider: PROVIDER })
  /** L'organisation ouverte par sa propre application, saisie et connue du tiers. */
  async function own(org: Organisation, client = clientOf("100")): Promise<Client> {
    await my.openTo(org.staff, my.CALENDAR, "org")
    await my.openTo(org.staff, my.DRIVE, "org")
    return my.setApplication(org.ada, client)
  }
  const exchanges = () => my.provider().sent.filter((request) => request.url === TOKEN_URL)

  describe("registering it", () => {
    it("should be entered by an administrator, its state without its secret, one for all the provider's connectors", async () => {
      expect(await coded(setBy(here.ada, clientOf("100")))).toBe("not_enabled")
      const client = await own(here)
      for (const person of [here.lea, here.outsider]) {
        expect(await coded(setBy(person, clientOf("100")))).toBe("forbidden")
        expect(await coded(remove(person))).toBe("forbidden")
        expect(await orgOauthApplications(person.db, person.identity, { origin: `https://${person.host}` })).toEqual([])
      }
      const [seen, ...others] = await orgOauthApplications(here.ada.db, here.ada.identity, { origin: `https://${here.ada.host}` })
      expect(others).toEqual([])
      expect(seen).toMatchObject({ provider: PROVIDER, label: "Tiers", connectors: [my.CALENDAR, my.DRIVE], state: "ready", clientId: client.clientId, sentTo: ["login.crm.example.test"], boundTo: BOUND_TO })
      expect(seen.redirectUri).toContain(here.ada.host)
      expect(JSON.stringify(seen)).not.toContain(client.clientSecret)
      const rows = await my.admin<{ client_secret_ciphertext: string; revocation_group: string }[]>`select client_secret_ciphertext, revocation_group from platform.org_oauth_applications where org_id = ${here.org.org.id}`
      expect(rows).toEqual([{ client_secret_ciphertext: expect.stringMatching(/^v2:/), revocation_group: "100" }])
      expect(rows[0].client_secret_ciphertext).not.toContain(client.clientSecret)
    })

    it("should be entered or removed by nobody of the platform team, an administrator there or not, except in an organisation of its own", async () => {
      const client = await own(here)
      const { staff } = here
      const orgId = here.org.org.id
      const again = async () => ({ ...staff, identity: await resolveIdentity(staff.db, here.org.host, { userId: my.staffUser.id, email: my.staffUser.email }) })
      const written = () => staff.db.tx((sql) => sql`update platform.org_oauth_applications set bound_to = bound_to where org_id = ${orgId} returning id`, "server")
      try {
        for (const member of [false, true]) {
          if (member) await my.admin`insert into platform.members (org_id, user_id, role, email) values (${orgId}, ${my.staffUser.id}, 'admin', ${my.staffUser.email})`
          const person = await again()
          for (const refused of [await refusal(setBy(person, client)), await refusal(remove(person))]) {
            expect(refused).toMatchObject({ code: "forbidden", details: { reason: "organisation_administrator_required" } })
          }
          expect(await written()).toHaveLength(0)
        }
        await my.admin`insert into platform.platform_orgs (org_id) values (${orgId})`
        await setBy(await again(), client)
        expect(await written()).toHaveLength(1)
      } finally {
        await my.admin`delete from platform.platform_orgs where org_id = ${orgId}`
        await my.admin`delete from platform.members where org_id = ${orgId} and user_id = ${my.staffUser.id}`
        // Retirer une personne des membres ferme aussi son accès en cours (`members_close_accesses`) : les essais suivants entrent par lui.
        await my.admin`insert into platform.platform_grants (org_id, user_id, granted_by, reason) values (${orgId}, ${my.staffUser.id}, ${my.staffUser.id}, 'essai')`
      }
    })

    it("should refuse a client that is not one of the provider, or that belongs to the project of this application", async () => {
      await my.openTo(here.staff, my.CALENDAR, "org")
      expect((await refusal(setBy(here.ada, { ...clientOf("100"), clientId: "not-a-client" }))).details).toMatchObject({ reason: "client_id" })
      const cousin = clientOf(projectOf(my.hostClient.clientId))
      expect((await refusal(setBy(here.ada, cousin))).details).toMatchObject({ reason: "host_application" })
      expect((await refusal(setBy(here.ada, my.hostClient))).details).toMatchObject({ reason: "host_application" })
      expect((await refusal(setBy(here.ada, clientOf("100"), { bound_to: "token=https://elsewhere.example.test" }))).details).toMatchObject({ reason: "definition_changed" })
      expect(await my.admin`select 1 from platform.org_oauth_applications where org_id = ${here.org.org.id}`).toHaveLength(0)
    })

    it("should replace the secret at any time, another client only once nothing depends on the first, and be removed only then", async () => {
      const client = await own(here)
      const account = await my.connect(here.lea, my.CALENDAR)
      const renewed = { ...client, clientSecret: clientOf("100").clientSecret }
      await my.setApplication(here.ada, renewed)
      my.provider().expire()
      expect((await my.call(here.lea, my.CALENDAR)).status).toBe("done")

      for (const refused of [await refusal(setBy(here.ada, clientOf("200"))), await refusal(remove(here.ada))]) {
        expect(refused).toMatchObject({ code: "conflict", details: { reason: "application_in_use", count: 1 } })
        expect(refused.message).not.toContain(here.lea.email)
      }
      expect(await my.disconnect(here.lea, account.id)).toBe(200)
      await my.setApplication(here.ada, clientOf("200"))
      await remove(here.ada)
      expect(await coded(remove(here.ada))).toBe("not_found")
    })

    it("should never be written for another organisation, nor linked to its accounts: the base itself refuses", async () => {
      await own(there)
      const [theirs] = await my.admin<{ id: string }[]>`select id from platform.org_oauth_applications where org_id = ${there.org.org.id}`
      const written = here.ada.db.tx((sql) => sql`
        insert into platform.org_oauth_applications (id, org_id, provider, client_id, client_secret_ciphertext, revocation_group, bound_to)
        values (gen_random_uuid(), ${there.org.org.id}, 'other', '1-a', 'v2:x', '1', 'token=https://a.example.test')`, "server")
      expect(await coded(written)).toBe("42501")
      const touched = await here.ada.db.tx((sql) => sql`update platform.org_oauth_applications set client_id = '1-a' where id = ${theirs.id} returning id`, "server")
      expect(touched).toHaveLength(0)

      await own(here)
      const account = await my.connect(here.lea, my.CALENDAR)
      expect(await coded(my.admin`update platform.accounts set application_id = ${theirs.id} where id = ${account.id}`)).toBe("23503")
      const inserted = my.admin`
        insert into platform.pending_revocations (id, org_id, user_id, connector, application_id, provider_grant, token_ciphertext)
        values (gen_random_uuid(), ${here.org.org.id}, ${here.lea.identity.user.id}, ${my.CALENDAR}, ${theirs.id}, 'g', 'v2:x')`
      expect(await coded(inserted)).toBe("23503")
      const asked = my.admin`
        insert into platform.connector_consents (state_hash, org_id, user_id, connector, client_id, application_id, expires_at)
        values (repeat('a', 64), ${here.org.org.id}, ${here.lea.identity.user.id}, ${my.CALENDAR}, '1-a', ${theirs.id}, now())`
      expect(await coded(asked)).toBe("23503")
      expect(await coded(my.admin`delete from platform.org_oauth_applications where id = ${account.application_id}`)).toBe("23503")
    })
  })

  describe("connecting through it", () => {
    it("should never fall back on the application of this application when the organisation's is missing or bound to other addresses", async () => {
      await my.openTo(here.staff, my.CALENDAR, "org")
      const missing = await my.start(here.lea, my.CALENDAR)
      expect(missing.error).toMatchObject({ code: "not_enabled", details: { reason: "application_missing" } })
      expect(missing.error?.message).toContain(here.org.people.ada.name ?? "?")
      expect(missing.error?.message).not.toContain(here.org.people.ada.email)

      await my.setApplication(here.ada, clientOf("100"))
      await my.connect(here.lea, my.CALENDAR)
      await my.admin`update platform.org_oauth_applications set bound_to = 'token=https://elsewhere.example.test' where org_id = ${here.org.org.id}`
      expect((await my.start(here.lea, my.CALENDAR)).error).toMatchObject({ code: "not_enabled", details: { reason: "application_stale" } })
      my.provider().expire()
      const before = exchanges().length
      expect(await refusal(my.call(here.lea, my.CALENDAR))).toMatchObject({ code: "not_enabled", details: { reason: "application_stale" } })
      expect(exchanges()).toHaveLength(before)
    })

    it("should open no file picker for an account connected through it, never the one of this application in its place", async () => {
      my.register({ filePickers: { [my.CALENDAR]: filePickerOf(my.CALENDAR) } })
      await own(here)
      const step = () => filePickerStep(here.lea.db, here.lea.identity, { connector: my.CALENDAR })
      const NONE = { code: "not_enabled", details: { reason: "organisation_application" } }
      expect(await refusal(step())).toMatchObject(NONE)
      const account = await my.connect(here.lea, my.CALENDAR)
      expect(await refusal(step())).toMatchObject(NONE)
      const before = my.provider().sent.length
      for (const response of [await my.gate(here.lea, "GET", `connector-files?account=${account.id}`), await my.gate(here.lea, "POST", "connector-files/check", { account: account.id, ids: ["file-1"] })]) {
        expect(((await response.json()) as { error: object }).error).toMatchObject(NONE)
      }
      expect(my.provider().sent).toHaveLength(before)
      // Revenue à l'application de l'hôte : seul le compte que celle-ci a connecté se montre.
      await my.openTo(here.staff, my.CALENDAR, "host")
      expect((await refusal(step())).message).toContain("Connect it again first")
      const other = await my.connect(here.lea, my.CALENDAR, `second@${DOMAIN}`)
      expect((await step()).accounts.map(({ id }) => id)).toEqual([other.id])
    })

    it("should renew and revoke each account through the application that connected it, whatever the opening says now", async () => {
      const client = await own(here)
      await my.openTo(here.staff, my.DRIVE, "host")
      const calendar = await my.connect(here.lea, my.CALENDAR)
      const drive = await my.connect(here.lea, my.DRIVE)
      expect([calendar.application_id === null, drive.application_id, calendar.provider_grant === drive.provider_grant]).toEqual([false, null, false])
      // Les ouvertures s'échangent : rien ne bouge pour les comptes.
      await my.openTo(here.staff, my.CALENDAR, "host")
      await my.openTo(here.staff, my.DRIVE, "org")
      my.provider().expire()
      const clientUsed = async (connector: string) => {
        const before = exchanges().length
        expect((await my.call(here.lea, connector)).status).toBe("done")
        return exchanges().slice(before).map((request) => request.client)
      }
      expect([await clientUsed(my.CALENDAR), await clientUsed(my.DRIVE)]).toEqual([[client.clientId], [my.hostClient.clientId]])

      expect(await my.disconnect(here.lea, calendar.id)).toBe(200)
      expect([my.revocations(), my.provider().alive(here.lea.email)]).toEqual([1, [my.hostClient.clientId]])
      my.provider().expire()
      expect((await my.call(here.lea, my.DRIVE)).status).toBe("done")
    })

    it("should send no code when the application changed between the departure and the return", async () => {
      const first = await own(here)
      const changes: [string, () => Promise<unknown>][] = [
        ["another client", () => my.setApplication(here.ada, clientOf("200"))],
        ["back to this application", () => my.openTo(here.staff, my.CALENDAR, "host")],
        ["from this application to the organisation's", () => my.openTo(here.staff, my.CALENDAR, "org")],
      ]
      for (const [name, change] of changes) {
        const started = await my.start(here.lea, my.CALENDAR)
        await change()
        const back = await my.comeBack(here.lea, started.data?.url ?? "", here.lea.email)
        expect(back, name).not.toBe("connected")
        expect(await my.accountsOf(here.lea, my.CALENDAR), name).toEqual([])
      }
      // Retirée puis ressaisie, même client : ce n'est plus la même.
      const started = await my.start(here.lea, my.CALENDAR)
      await remove(here.ada)
      await my.setApplication(here.ada, first)
      expect(await my.comeBack(here.lea, started.data?.url ?? "", here.lea.email)).not.toBe("connected")
      expect(exchanges()).toEqual([])
    })

    it("should keep nothing of an account whose identity token says no domain, another one, or is for another client", async () => {
      await own(here)
      const { state } = my.provider()
      const cases: [string, () => void][] = [
        ["no domain", () => (state.domain = () => undefined)],
        ["another domain", () => (state.domain = () => "partner.test")],
        ["a sub-domain", () => (state.domain = () => `sub.${DOMAIN}`)],
        ["a list", () => (state.domain = () => [DOMAIN])],
        ["another client", () => ((state.domain = () => DOMAIN), (state.audience = "999-other"))],
        ["no token", () => ((state.audience = null), (state.identityToken = false))],
      ]
      for (const [name, set] of cases) {
        set()
        const started = await my.start(here.lea, my.CALENDAR)
        const before = my.provider().sent.length
        expect(await my.comeBack(here.lea, started.data?.url ?? "", here.lea.email), name).not.toBe("connected")
        // Le code échangé, puis plus rien : ni lecture de l'identité, ni révocation.
        expect(my.provider().sent.slice(before).map((request) => request.url), name).toEqual([TOKEN_URL])
        expect(await my.accountsOf(here.lea, my.CALENDAR), name).toEqual([])
      }
      for (const token of my.provider().issued()) expect(my.logged()).not.toContain(token)
      expect(my.logged()).not.toContain("partner.test")
      // Par l'application de l'hôte, le domaine ne se demande pas.
      await my.openTo(here.staff, my.CALENDAR, "host")
      await my.connect(here.lea, my.CALENDAR, "someone@partner.test")
    })

    it("should cut nothing of another organisation under the same project at the first disconnection", async () => {
      await own(here, clientOf("100"))
      await own(there, clientOf("100"))
      const who = `shared@${DOMAIN}`
      const [first, last] = [await my.connect(here.lea, my.CALENDAR, who), await my.connect(there.lea, my.CALENDAR, who)]
      expect(first.provider_grant).toBe(last.provider_grant)
      await my.disconnect(here.lea, first.id)
      my.provider().expire()
      expect([my.revocations(), (await my.call(there.lea, my.CALENDAR)).status]).toEqual([0, "done"])
      await my.disconnect(there.lea, last.id)
      expect([my.revocations(), my.provider().alive(who)]).toEqual([1, []])
    })

    it("should show the secret in no answer, refusal, journal or log, from the entry to the disconnection", async () => {
      const answers: unknown[] = []
      const client = await own(here)
      answers.push(await refusal(setBy(here.ada, { ...client, clientId: "bad-client" })))
      const account = await my.connect(here.lea, my.CALENDAR)
      my.provider().expire()
      answers.push(await my.call(here.lea, my.CALENDAR))
      // Le tiers ne connaît plus ce secret : l'échange est refusé.
      my.provider().know({ ...client, clientSecret: clientOf("1").clientSecret })
      my.provider().expire()
      answers.push(await refusal(my.call(here.lea, my.CALENDAR)))
      answers.push(await refusal(remove(here.ada)), await orgOauthApplications(here.ada.db, here.ada.identity, { origin: null }))
      answers.push(await (await my.gate(here.ada, "GET", "admin/org")).text(), await my.disconnect(here.lea, account.id))
      answers.push(await my.admin`select * from platform.journal where org_id = ${here.org.org.id}`, await my.admin`select * from platform.admin_journal where org_id = ${here.org.org.id}`)
      const everything = answers.map((answer) => (answer instanceof Error ? `${answer.message} ${JSON.stringify(answer)}` : JSON.stringify(answer))).join("\n") + my.logged()
      for (const secret of [client.clientSecret, account.provider_grant ?? "?", ...my.provider().issued()]) expect(everything).not.toContain(secret)
    })

    it("should not let a session read the client, the secret or the tokens in the base", async () => {
      await own(here)
      await my.connect(here.lea, my.CALENDAR)
      for (const person of [here.lea, here.ada]) {
        for (const column of ["client_id", "client_secret_ciphertext", "revocation_group"]) {
          expect(await coded(person.db.tx((sql) => sql`select ${sql(column)} from platform.org_oauth_applications`))).toBe("42501")
        }
        for (const column of ["token_ciphertext", "provider_grant"]) expect(await coded(person.db.tx((sql) => sql`select ${sql(column)} from platform.pending_revocations`))).toBe("42501")
        expect(await coded(person.db.tx((sql) => sql`select platform.application_holders(gen_random_uuid())`))).toBe("42501")
        expect(await coded(person.db.tx((sql) => sql`select * from platform.opened_accounts(${here.org.org.id}, ${my.CALENDAR}, false)`, "server"))).toBe("42501")
      }
    })
  })
})
