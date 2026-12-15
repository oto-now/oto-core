// @vitest-environment node
// L'état d'un compte sur une vraie base (oto-now/oto-core#69) : un refus que la description du connecteur dit marquant
// (`marksAccount` : une clé refusée sur un 401, une autorisation expirée sous un 400, des crédits épuisés sous un 200)
// marque le compte, que l'appel refuse nommément avec sa raison et sa date : une clé refusée mène à la saisie d'une clé
// neuve de ce compte (`not_enabled`, `reason: reconnect`, l'adresse finale), des crédits épuisés disent à qui demander
// d'en racheter, sans adresse (`quota_exhausted`), et la sonde garde le refus du tiers ; un 403 seul ne
// marque rien ; le premier appel réussi lève la marque, sans écriture quand il n'y en a pas. Le journal dit chaque
// marque posée ou levée ; l'écran Connecteurs et le contexte la disent. Une écriture de la marque qui échoue laisse à
// l'appel l'issue rendue par le tiers (un succès reste un succès), au log serveur et au journal. La marque s'écrit par `platform.mark_account`
// seule, que joue une personne qui ne gère pas le compte, sans rien pouvoir changer d'autre ; une autre organisation
// n'y atteint pas. Un connecteur décrit de test sous un nom propre au passage, sa ligne de `platform.connectors`
// retirée à la fin. `fetch` simulé : aucun réseau. Clé tirée à l'exécution.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import type { AccountProbe } from "../../packages/plateforme/schemas"
import { forgetRecentProbes, probeAccount } from "../../packages/plateforme/server/connectors/probe"
import { listOrgAccounts } from "../../packages/plateforme/server/connectors/accounts"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { teamConnectorLines } from "../../packages/plateforme/server/connectors/lines"
import { setAccountRule } from "../../packages/plateforme/server/rules"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { hostedConnector, markingConnector } from "../factories/described-connector"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { loggedText } from "../helpers/logs"
import { hex } from "../helpers/plateforme"
import { codeOf, createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const VERSION = "20261017150000"
const pending = (await pendingMigrations()).includes(VERSION)

const CONNECTOR = `t${hex(4)}`
const READ = `${CONNECTOR}.get_company`
/** Un connecteur à compte rattaché dont la table marque : sa clé est celle de l'hôte, le compte se reconnecte. */
const HOSTED = `t${hex(4)}`
/** Le connecteur qui marque, sa sonde lisant le solde du compte (`credits.remaining`, sain à 10 crédits ou plus). */
const PAID = `t${hex(4)}`
const ORIGIN = "https://acme.test"

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

type Person = { db: PlatformDb; identity: Identity }
type Row = { label: string; status: string; secret_fields: string[]; health: Record<string, unknown>; updated_at: string }

const suite = !sqlConfigured ? `account state (${SQL_SKIP_REASON})` : pending ? `account state (${pendingReason([VERSION])})` : "account state: marked by a refusal, lifted by a success"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let outside: SqlReferenceOrg
  let ada: Person
  let claire: Person
  let stranger: Person
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const person = async (org: SqlReferenceOrg, user: { id: string; email: string }): Promise<Person> => {
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, org.host, { userId: user.id, email: user.email }) }
  }
  /** Un compte de l'organisation, sa clé posée par Ada, qui le gère (administratrice). */
  const account = async () => {
    const label = `Crm ${hex(3)}`
    const id = await fx.createAccount(o.org.id, { connector: CONNECTOR, ownerKind: "org", label, mode: "reel" })
    await setAccountSecret(ada.db, ada.identity, { account_id: id, input: { secret: { api_key: `k_${randomBytes(12).toString("hex")}` } } })
    return { id, label }
  }
  /** Claire, simple membre : elle lit avec un compte de l'organisation sans le gérer. */
  const call = (label: string, answer: Response) => {
    vi.stubGlobal("fetch", vi.fn(async () => answer))
    return callFunction(claire.db, claire.identity, { function: READ, arguments: {}, account: label }, { origin: ORIGIN })
  }
  const row = async (id: string) =>
    (await fx.admin<Row[]>`select label, status, secret_fields, health, to_json(updated_at) #>> '{}' as updated_at from platform.accounts where id = ${id}`)[0]
  const lastLine = async () =>
    (await fx.admin<{ is_error: boolean; error: string | null; args: Record<string, unknown> }[]>`
      select is_error, error, args from platform.journal where org_id = ${o.org.id} and target = ${READ} order by id desc limit 1`)[0]

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    const paid = markingConnector(PAID)
    const balance = { path: "credits.remaining", min: 10, unit: "credits" }
    registerConnectors([markingConnector(CONNECTOR), { ...hostedConnector(HOSTED), errors: markingConnector(HOSTED).errors }, { ...paid, probe: { function: `${PAID}.get_company`, nonEmpty: [], balance } }], {
      hostCredentials: { [HOSTED]: () => ({ api_key: `hk_${randomBytes(12).toString("hex")}` }) },
    })
    fx = createSqlFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${CONNECTOR}, 'Crm'), (${HOSTED}, 'Hosted Crm'), (${PAID}, 'Paid Crm')`
    o = await fx.buildReferenceOrg()
    outside = await fx.buildReferenceOrg()
    await fx.addActivation(o.org.id, CONNECTOR)
    await fx.addActivation(o.org.id, HOSTED)
    await fx.addActivation(o.org.id, PAID)
    ada = await person(o, o.people.ada)
    claire = await person(o, o.people.claire)
    stranger = await person(outside, outside.people.ada)
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      // Les identifiants que la suppression des organisations de test a mis en attente de suppression chez le tiers.
      await admin`delete from platform.hosted_releases where connector in (${CONNECTOR}, ${HOSTED}, ${PAID})`
      await admin`delete from platform.connectors where name in (${CONNECTOR}, ${HOSTED}, ${PAID})`
    } finally {
      await admin.end({ timeout: 5 })
    }
  }, 180_000)

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should mark on a refused key, refuse it with the link to a new key of the account for whoever manages it, and journal the mark once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const crm = await account()
    const first = await refusal(call(crm.label, json({}, 401)))
    const { mark } = (await row(crm.id)).health as { mark: { reason: string; at: string } }
    expect(mark.reason).toBe("credential_rejected")
    const since = `${new Date(mark.at).toISOString().slice(0, 10)} ${new Date(mark.at).toISOString().slice(11, 16)} UTC`
    const url = `${ORIGIN}/connect/${CONNECTOR}?space=org&account_id=${crm.id}`
    expect({ code: first.code, message: first.message, details: first.details }).toEqual({
      code: "not_enabled",
      message: `Crm refused the key. (key_rejected) Account « ${crm.label} » is marked: key refused since ${since}. Only the administrators of ${o.org.name} (Ada Martin) can set the key of account « ${crm.label} »; ask the user to pass them the link and call again once it is done: open ${url}`,
      details: { reason: "reconnect", gesture: "key", connector: CONNECTOR, space: "org", url, administrators: [{ name: "Ada Martin" }] },
    })
    expect(await lastLine()).toMatchObject({ is_error: true, args: { _outcome: { account_marked: 1 } } })

    const again = await refusal(call(crm.label, json({}, 401)))
    expect(again.message).toBe(first.message)
    expect(((await row(crm.id)).health as { mark: unknown }).mark).toEqual(mark)
    expect((await lastLine()).args._outcome).toBeUndefined()
  })

  it("should tell the person whose own account is marked to add credits, without a link, and to paste a new key at the link of the account", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const label = `Crm ${hex(3)}`
    const id = await fx.createAccount(o.org.id, { connector: CONNECTOR, ownerKind: "user", ownerUserId: o.people.claire.id, label, mode: "reel" })
    await setAccountSecret(claire.db, claire.identity, { account_id: id, input: { secret: { api_key: `k_${randomBytes(12).toString("hex")}` } } })
    // Des crédits épuisés se rachètent chez le tiers : aucun geste dans l'application, aucune adresse.
    const spent = await refusal(call(label, json({ error: { code: "NO_CREDITS" } })))
    expect(spent.code).toBe("quota_exhausted")
    expect(spent.message).toMatch(/is marked: credits spent since .+ UTC\. Ask the user to add credits\.$/)
    expect(spent.details?.url).toBeUndefined()
    const refused = await refusal(call(label, json({}, 401)))
    const url = `${ORIGIN}/connect/${CONNECTOR}?space=me&account_id=${id}`
    expect(refused.code).toBe("not_enabled")
    expect(refused.message).toMatch(new RegExp(`is marked: key refused since .+ UTC\\. Ask the user to paste the Crm key of account « ${label} », then call again: open ${url.replace(/[.?]/g, "\\$&")}$`))
    expect(refused.details).toEqual({ reason: "reconnect", gesture: "key", connector: CONNECTOR, space: "me", url })
  })

  it("should give the link of a refused key to the owner of a personal account shared with the caller, named", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const label = `Crm ${hex(3)}`
    const id = await fx.createAccount(o.org.id, { connector: CONNECTOR, ownerKind: "user", ownerUserId: o.people.ada.id, label, mode: "reel" })
    await setAccountSecret(ada.db, ada.identity, { account_id: id, input: { secret: { api_key: `k_${randomBytes(12).toString("hex")}` } } })
    await setAccountRule(ada.db, ada.identity, { accountId: id, subject: { kind: "user", id: o.people.claire.id }, level: "read" })
    const refused = await refusal(call(label, json({}, 401)))
    const url = `${ORIGIN}/connect/${CONNECTOR}?space=me&account_id=${id}`
    expect(refused.code).toBe("not_enabled")
    expect(refused.message.endsWith(`Only Ada Martin can set the key of account « ${label} »; ask the user to pass them the link and call again once it is done: open ${url}`)).toBe(true)
    expect(refused.details).toEqual({ reason: "reconnect", gesture: "key", connector: CONNECTOR, space: "me", url })
  })

  it("should keep the refusal of the third party for the probe of a refused key, the screen classing it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const crm = await account()
    vi.stubGlobal("fetch", vi.fn(async () => json({}, 401)))
    const probe = await probeAccount(ada.db, ada.identity, { account_id: crm.id }, { origin: ORIGIN })
    expect(probe).toMatchObject({ healthy: false, code: "credential_rejected" })
    expect(probe.reason).toMatch(/is marked: key refused since .+ UTC\. Ask the administrators of .+ \(Ada Martin\) to set a new key\.$/)
    expect(probe.reason).not.toContain("open ")
  })

  it("should tell the person whose linked account is marked for a refused key to connect it again, not to set a key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const label = `Hosted ${hex(3)}`
    const id = await fx.createAccount(o.org.id, { connector: HOSTED, ownerKind: "user", ownerUserId: o.people.claire.id, label, mode: "reel" })
    await fx.admin`update platform.accounts set linked_id = ${`acc_${hex(4)}`}, linked_at = now() where id = ${id}`
    vi.stubGlobal("fetch", vi.fn(async () => json({}, 401)))
    const error = await refusal(callFunction(claire.db, claire.identity, { function: `${HOSTED}.get_company`, arguments: {}, account: label }, { origin: ORIGIN }))
    const url = `${ORIGIN}/connect/${HOSTED}?space=me`
    expect(error.code).toBe("not_enabled")
    expect(error.message.endsWith(` UTC. Ask the user to link their Hosted Crm account, then call again: open ${url}`)).toBe(true)
    expect(error.details).toEqual({ reason: "reconnect", gesture: "hosted_link", connector: HOSTED, space: "me", url })
  })

  it("should mark on a body condition under a 400 and under a 200, the newer reason with its own date, and not on a 403 alone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const crm = await account()
    expect((await refusal(call(crm.label, json({ error: { code: 190 } }, 400)))).details).toMatchObject({ reason: "reconnect", gesture: "key" })
    const expired = (await row(crm.id)).health.mark as { reason: string; at: string }
    expect(expired.reason).toBe("credential_rejected")
    expect((await refusal(call(crm.label, json({ error: { code: "NO_CREDITS" } })))).code).toBe("quota_exhausted")
    const spent = (await row(crm.id)).health.mark as { reason: string; at: string }
    expect(spent.reason).toBe("quota_exhausted")
    expect(Date.parse(spent.at)).toBeGreaterThanOrEqual(Date.parse(expired.at))
    expect(await lastLine()).toMatchObject({ is_error: true, args: { _outcome: { account_marked: 1 } } })

    const plain = await account()
    expect((await refusal(call(plain.label, json({}, 403)))).code).toBe("upstream_error")
    expect((await refusal(call(plain.label, json({ error: { code: 100 } }, 400)))).code).toBe("invalid_arguments")
    expect((await refusal(call(plain.label, json({}, 418)))).code).toBe("upstream_error")
    expect((await row(plain.id)).health).toEqual({})
  })

  it("should show the mark on the screen and in the context, keep the account called, and lift it at the first success, journaled", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const crm = await account()
    // Seul compte actif du connecteur : le contexte le dit comme le compte que prennent les appels.
    await fx.admin`update platform.accounts set status = 'disabled' where org_id = ${o.org.id} and connector = ${CONNECTOR} and id <> ${crm.id}`
    await refusal(call(crm.label, json({ error: { code: "NO_CREDITS" } })))
    const view = (await listOrgAccounts(ada.db, ada.identity)).find((candidate) => candidate.id === crm.id)
    expect(view).toMatchObject({ status: "active", mark: { reason: "quota_exhausted" } })
    const lines = await teamConnectorLines(claire.db, claire.identity)
    expect(lines.everyone.join("\n")).toMatch(new RegExp(`account « ${crm.label} » \\(live\\), marked: credits spent since \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC`))

    const done = await call(crm.label, json({ name: "Contoso", scopes: ["read"] }))
    expect(done.status).toBe("done")
    const lifted = await row(crm.id)
    expect(lifted.health).toEqual({})
    expect(await lastLine()).toMatchObject({ is_error: false, args: { _outcome: { account_mark_lifted: 1 } } })
    expect((await listOrgAccounts(ada.db, ada.identity)).find((candidate) => candidate.id === crm.id)?.mark).toBeNull()

    // Un appel réussi sur un compte sans marque n'écrit rien sur la ligne du compte.
    await call(crm.label, json({ name: "Contoso", scopes: ["read"] }))
    expect((await row(crm.id)).updated_at).toBe(lifted.updated_at)
    expect((await lastLine()).args._outcome).toBeUndefined()
  })

  /**
   * L'écriture de la marque échoue sur ce seul compte (une panne de la base au moment de `platform.mark_account`) : un
   * déclencheur propre au test refuse toute mise à jour de sa ligne, retiré à la fin ; les autres comptes n'en voient rien.
   */
  async function withFailingMarkWrite(id: string, run: () => Promise<void>) {
    const trigger = `t_fail_mark_${hex(4)}`
    await fx.admin.unsafe(`create function public.${trigger}() returns trigger language plpgsql as $$ begin raise exception 'mark write fails' using errcode = 'XX000'; end $$`)
    await fx.admin.unsafe(`create trigger ${trigger} before update on platform.accounts for each row when (old.id = '${id}') execute function public.${trigger}()`)
    try {
      await run()
    } finally {
      await fx.admin.unsafe(`drop trigger ${trigger} on platform.accounts`)
      await fx.admin.unsafe(`drop function public.${trigger}()`)
    }
  }

  it("should return the success when lifting the mark fails, log the failure and journal it, the mark kept", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const crm = await account()
    await refusal(call(crm.label, json({}, 401)))
    const marked = (await row(crm.id)).health
    await withFailingMarkWrite(crm.id, async () => {
      const done = await call(crm.label, json({ name: "Contoso", scopes: ["read"] }))
      expect(done.status).toBe("done")
    })
    expect((await row(crm.id)).health).toEqual(marked)
    expect(await lastLine()).toMatchObject({ is_error: false, args: { _outcome: { account_mark_lift_failed: 1 } } })
    expect(loggedText(errors)).toContain(`[platform] connector ${CONNECTOR}: account ${crm.id}: mark not lifted (internal)`)
  })

  it("should return the named refusal of the third party, without the mark sentence, when setting the mark fails, and journal it", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const crm = await account()
    await withFailingMarkWrite(crm.id, async () => {
      const error = await refusal(call(crm.label, json({}, 401)))
      expect({ code: error.code, message: error.message }).toEqual({ code: "credential_rejected", message: "Crm refused the key. (key_rejected)" })
    })
    expect((await row(crm.id)).health).toEqual({})
    expect(await lastLine()).toMatchObject({ is_error: true, args: { _outcome: { account_mark_failed: 1 } } })
    expect(loggedText(errors)).toContain(`[platform] connector ${CONNECTOR}: account ${crm.id}: mark not set (internal)`)
  })

  it("should let the server set or lift the mark of an account for a person who does not manage it, through the function only, and change nothing else", async () => {
    const crm = await account()
    await fx.admin`update platform.accounts set health = ${fx.admin.json({ seen: { by: "probe" } })} where id = ${crm.id}`
    const before = await row(crm.id)
    // La marque vient du refus du tiers : sous la session de la personne, la fonction est refusée.
    expect(await codeOf(claire.db.tx((sql) => sql`select * from platform.mark_account(${crm.id}, 'quota_exhausted')`))).toBe("42501")
    const [marked] = await claire.db.tx((sql) => sql<{ changed: boolean; mark: { reason: string } }[]>`select changed, mark from platform.mark_account(${crm.id}, 'quota_exhausted')`, "server")
    expect(marked).toMatchObject({ changed: true, mark: { reason: "quota_exhausted" } })
    const [same] = await claire.db.tx((sql) => sql<{ changed: boolean }[]>`select changed from platform.mark_account(${crm.id}, 'quota_exhausted')`, "server")
    expect(same.changed).toBe(false)
    const after = await row(crm.id)
    expect({ ...after, health: { seen: after.health.seen }, updated_at: null }).toEqual({ ...before, updated_at: null })

    expect(await codeOf(claire.db.tx((sql) => sql`update platform.accounts set health = '{}'::jsonb where id = ${crm.id}`))).toBe("42501")
    expect(await codeOf(claire.db.tx((sql) => sql`update platform.accounts set health = '{}'::jsonb where id = ${crm.id}`, "server"))).toBe("42501")
    expect(await codeOf(claire.db.tx((sql) => sql`select * from platform.mark_account(${crm.id}, 'banned')`, "server"))).toBe("22023")
    const [cleared] = await claire.db.tx((sql) => sql<{ changed: boolean }[]>`select changed from platform.mark_account(${crm.id}, null)`, "server")
    expect(cleared.changed).toBe(true)
    expect((await row(crm.id)).health).toEqual({ seen: { by: "probe" } })
  })

  it("should keep the mark of an account out of reach of another organisation, and of anon", async () => {
    const crm = await account()
    expect(await codeOf(stranger.db.tx((sql) => sql`select * from platform.mark_account(${crm.id}, 'quota_exhausted')`))).toBe("42501")
    expect(await codeOf(stranger.db.tx((sql) => sql`select * from platform.mark_account(${crm.id}, null)`))).toBe("42501")
    expect((await row(crm.id)).health).toEqual({})
    const [grants] = await fx.admin<{ anon: boolean; public: boolean }[]>`
      select has_function_privilege('anon', 'platform.mark_account(uuid, text)', 'execute') as anon,
             exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      where p.oid = 'platform.mark_account(uuid, text)'::regprocedure and a.grantee = 0) as public`
    expect(grants).toEqual({ anon: false, public: false })
  })

  describe("the probe that reads the balance of a paid account (connectors#117)", () => {
    /** Un compte du connecteur payant, sa clé posée par Ada, qui le gère et seule le sonde. */
    const paidAccount = async () => {
      const label = `Paid ${hex(3)}`
      const id = await fx.createAccount(o.org.id, { connector: PAID, ownerKind: "org", label, mode: "reel" })
      await setAccountSecret(ada.db, ada.identity, { account_id: id, input: { secret: { api_key: `k_${randomBytes(12).toString("hex")}` } } })
      return { id, label }
    }
    /** L'issue d'un test, sans sa date : `reason` et `balance` à `null` quand la sonde n'en dit rien. */
    const outcome = (probe: AccountProbe) => ({ healthy: probe.healthy, code: probe.code, reason: probe.reason, balance: probe.balance })
    const probe = async (id: string, answer: Response) => {
      vi.stubGlobal("fetch", vi.fn(async () => answer))
      return outcome(await probeAccount(ada.db, ada.identity, { account_id: id }, { origin: "https://acme.example.test" }))
    }
    /** Ce que `health` porte hors du dernier test, gardé sous `last_probe` (écran Connecteurs, lot 1). */
    const healthOf = async (id: string) => Object.fromEntries(Object.entries((await row(id)).health as Record<string, unknown>).filter(([key]) => key !== "last_probe"))
    const markOf = async (id: string) => ((await row(id)).health.mark ?? null) as { reason: string; at: string } | null
    // La limite de 10 tests par minute et par personne vaut dans le processus : chaque cas repart de zéro.
    afterEach(() => forgetRecentProbes())
    const journalCount = async () => Number((await fx.admin<{ n: string }[]>`select count(*) as n from platform.journal where org_id = ${o.org.id}`)[0].n)
    const credits = (remaining: unknown) => json({ name: "Contoso", credits: { remaining } })
    const BALANCE = { unit: "credits", min: 10 }

    it("should say healthy at the threshold and above, with the value, its unit and the threshold, keep the last probe only, and journal nothing", async () => {
      const paid = await paidAccount()
      const lines = await journalCount()
      expect(await probe(paid.id, credits(250))).toEqual({ healthy: true, code: null, reason: null, balance: { value: 250, ...BALANCE } })
      expect(await probe(paid.id, credits(10))).toEqual({ healthy: true, code: null, reason: null, balance: { value: 10, ...BALANCE } })
      expect(await probe(paid.id, credits(10.5))).toEqual({ healthy: true, code: null, reason: null, balance: { value: 10.5, ...BALANCE } })
      // Le dernier test seul est gardé, à la date de la base, sans marque.
      const kept = (await row(paid.id)).health as { last_probe: AccountProbe }
      expect(kept).toEqual({ last_probe: { at: expect.any(String), healthy: true, code: null, reason: null, balance: { value: 10.5, ...BALANCE } } })
      expect(await journalCount()).toBe(lines)
    })

    it("should say not healthy under the threshold, mark the account quota_exhausted, keep its date, and lift it once the balance is back", async () => {
      const paid = await paidAccount()
      const lines = await journalCount()
      expect(await probe(paid.id, credits(9))).toEqual({ healthy: false, code: "balance_low", reason: "Crm balance is 9 credits, under 10 credits.", balance: { value: 9, ...BALANCE } })
      const spent = await markOf(paid.id)
      expect(spent?.reason).toBe("quota_exhausted")
      expect(await probe(paid.id, credits(0))).toEqual({ healthy: false, code: "balance_low", reason: "Crm balance is 0 credits, under 10 credits.", balance: { value: 0, ...BALANCE } })
      expect(await markOf(paid.id)).toEqual(spent)
      const view = (await listOrgAccounts(ada.db, ada.identity)).find((candidate) => candidate.id === paid.id)
      expect(view).toMatchObject({ status: "active", mark: { reason: "quota_exhausted" } })

      expect(await probe(paid.id, credits(12))).toEqual({ healthy: true, code: null, reason: null, balance: { value: 12, ...BALANCE } })
      expect(await healthOf(paid.id)).toEqual({})
      expect(await journalCount()).toBe(lines)
    })

    it.each<[string, unknown, string]>([
      ["absent", undefined, "Crm answered without its balance credits.remaining."],
      ["null", null, "Crm answered a balance credits.remaining that is not a number."],
      ["a numeric text", "12", "Crm answered a balance credits.remaining that is not a number."],
      ["an object", { amount: 12 }, "Crm answered a balance credits.remaining that is not a number."],
    ])("should never say healthy on a balance %s, and keep a quota_exhausted mark", async (_case, remaining, reason) => {
      const paid = await paidAccount()
      const answer = remaining === undefined ? json({ name: "Contoso", credits: {} }) : credits(remaining)
      expect(await probe(paid.id, answer)).toEqual({ healthy: false, code: "unexpected_answer", reason, balance: { value: null, ...BALANCE } })
      expect(await healthOf(paid.id)).toEqual({})
      await probe(paid.id, credits(1))
      const spent = await markOf(paid.id)
      expect(spent?.reason).toBe("quota_exhausted")
      vi.stubGlobal("fetch", vi.fn(async () => (remaining === undefined ? json({ name: "Contoso", credits: {} }) : credits(remaining))))
      expect((await probeAccount(ada.db, ada.identity, { account_id: paid.id }, { origin: "https://acme.example.test" })).healthy).toBe(false)
      expect(await markOf(paid.id)).toEqual(spent)
    })

    it("should mark a key refused by the probe, without a balance, and turn it into quota_exhausted once the key answers with a low balance", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      const paid = await paidAccount()
      const refused = await probe(paid.id, json({}, 401))
      expect(refused.healthy).toBe(false)
      expect(refused.code).toBe("credential_rejected")
      expect(refused.balance).toBeNull()
      expect((await markOf(paid.id))?.reason).toBe("credential_rejected")
      // Le tiers accepte de nouveau la clé : la marque de clé refusée tombe, comme au premier appel réussi ; le solde
      // décide de la suite.
      await probe(paid.id, credits(3))
      expect((await markOf(paid.id))?.reason).toBe("quota_exhausted")
      await probe(paid.id, json({}, 401))
      expect((await markOf(paid.id))?.reason).toBe("credential_rejected")
      await probe(paid.id, credits("n/a"))
      expect(await markOf(paid.id)).toBeNull()
    })

    it("should keep the probe without balance as before: healthy on its paths, a mark lifted by its success", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      const crm = await account()
      await refusal(call(crm.label, json({ error: { code: "NO_CREDITS" } })))
      expect((await markOf(crm.id))?.reason).toBe("quota_exhausted")
      vi.stubGlobal("fetch", vi.fn(async () => json({ name: "Contoso", scopes: ["read"] })))
      expect(outcome(await probeAccount(ada.db, ada.identity, { account_id: crm.id }, { origin: "https://acme.example.test" }))).toEqual({ healthy: true, code: null, reason: null, balance: null })
      expect(await healthOf(crm.id)).toEqual({})
    })
  })
})
