// @vitest-environment node
// Le texte à accepter avant de brancher un compte rattaché (`agreement`, `connecteurs-et-comptes.md` § Texte à
// accepter), sur une vraie base et par la vraie porte : sans l'accord à la version courante, toutes cases cochées, ni
// demande posée ni appel au tiers, reliage direct compris ; la version et la date gardées avec la demande, puis avec le
// compte ; un compte déjà branché continue de servir quand la version change, et l'accord se redemande à la reconnexion ;
// l'assistant reçoit l'adresse de la page, jamais un lien du tiers. Le port est faux, `fetch` remplacé : aucun réseau.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { disableAccount } from "../../packages/plateforme/server/connectors/account-changes"
import { connectionStep } from "../../packages/plateforme/server/connectors/connect-page"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Agreement } from "../../packages/plateforme/server/connectors/agreement-declaration"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { AGREEMENT, fakeHostedLinks, hostedConnector, TERMS, versionFor } from "../factories/described-connector"
import { forgetAgreements } from "../helpers/accords"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { codeOf, SQL_SKIP_REASON, sqlConfigured } from "../helpers/sql"

const VERSION = "20261229170900"
const pending = (await pendingMigrations()).includes(VERSION)
const CONNECTOR = `t${hex(4)}`
const terms = (version: string): Agreement => ({
  version,
  title: { fr: "Relier {service}", en: "Connect {service}" },
  text: { fr: `Texte ${version} {terms}`, en: `Text ${version} {terms}` },
  button: { fr: "Relier", en: "Connect" },
  textWithoutTerms: AGREEMENT.textWithoutTerms,
  checksWithoutTerms: AGREEMENT.checksWithoutTerms,
  checks: [
    { id: "own_account", label: { fr: "C'est mon compte", en: "This is my account" } },
    { id: "read", label: { fr: "J'ai lu", en: "I have read" } },
  ],
})
/** La version composée, telle que l'écran la montre. */
const composed = (version: string) => versionFor(terms(version), hostedConnector(CONNECTOR))
const agreed = (version: string, checks = ["own_account", "read"]) => ({ connector: CONNECTOR, terms: { version: composed(version), locale: "fr", checks } })
const suite = !sqlConfigured ? `accepted terms (${SQL_SKIP_REASON})` : pending ? `accepted terms (${pendingReason([VERSION])})` : "the text to accept before a hosted connection"

type Kept = { terms_version: string | null; terms_accepted_at: Date | null }

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let fake: ReturnType<typeof fakeHostedLinks>

  const register = (given: Agreement) =>
    registerConnectors([hostedConnector(CONNECTOR)], {
      hostCredentials: { [CONNECTOR]: () => ({ api_key: "k" }) },
      hostedLinks: { [CONNECTOR]: fake.port },
      agreement: given,
    })
  const start = (caller: Caller, body: unknown = { connector: CONNECTOR }) => door.gate(caller, "hosted-link", body)
  const requests = (caller: Caller) =>
    door.admin<(Kept & { id: string; created_at: Date; kind: string })[]>`
      select id, created_at, kind, terms_version, terms_accepted_at from platform.hosted_link_requests
       where connector = ${CONNECTOR} and user_id = ${door.o.people[caller].id} order by created_at desc`
  const account = async (caller: Caller) =>
    (
      await door.admin<(Kept & { id: string; label: string; status: string; linked_id: string })[]>`
        select id, label, status, linked_id, terms_version, terms_accepted_at from platform.accounts
         where connector = ${CONNECTOR} and owner_user_id = ${door.o.people[caller].id}`
    )[0]
  /** Le retour du tiers, le compte créé chez lui juste après la dernière demande. */
  async function back(caller: Caller, id: string) {
    const [request] = await requests(caller)
    fake.state.accounts = [{ id, createdAt: new Date(request.created_at.getTime() + 60_000).toISOString(), probe: "alive", who: caller }]
    const { location } = await door.gate(caller, `hosted-link/callback?request=${request.id}&account_id=${id}`)
    return [location?.searchParams.get("hosted"), location?.searchParams.get("reason") ?? null]
  }
  /** Un compte branché avant qu'un texte existe : relié, sans aucun accord. */
  async function before(caller: Caller, linkedId: string): Promise<string> {
    const [{ id }] = await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${door.o.people[caller].id}, ${`Compte de ${caller}`}, 'reel', ${linkedId}, now()) returning id`
    fake.state.accounts = [{ id: linkedId, createdAt: null, probe: "alive", who: caller }]
    return id
  }
  const step = (caller: Caller) => {
    const { db, identity } = door.people[caller]
    return connectionStep(db, identity, { connector: CONNECTOR, space: "me" }, { origin: door.origin })
  }
  const termsShown = async (caller: Caller) => {
    const shown = await step(caller)
    return shown.kind === "authorize" ? shown.terms : shown
  }

  beforeAll(async () => {
    fake = fakeHostedLinks()
    register(terms("v1"))
    door = await connectorDoor(CONNECTOR, "Hosted Crm")
  }, 180_000)
  afterAll(async () => {
    registerConnectors([])
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    fake = fakeHostedLinks()
    register(terms("v1"))
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ items: [{ id: "c-1" }], has_more: false }), { headers: { "content-type": "application/json" } }))
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    await door.admin`delete from platform.hosted_link_requests where connector = ${CONNECTOR}`
    await forgetAgreements(door.admin, CONNECTOR)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should create no request and no link without the acceptance of the current version with every box, and give the address of the page", async () => {
    const url = `${door.origin}/connect/${CONNECTOR}?space=me`
    for (const body of [{ connector: CONNECTOR }, agreed("v0"), agreed("v1", ["read"]), agreed("v1", [])]) {
      const refused = await start("lea", body)
      expect([refused.status, refused.error]).toEqual([
        403,
        {
          code: "forbidden",
          message: `Connecting a Hosted Crm account requires reading a text and accepting each of its boxes, in its current version. Nothing was saved. Only the person does it, on this page: ${url}`,
          details: { reason: "terms_required", refusal: "terms_required", version: composed("v1"), url },
        },
      ])
    }
    expect((await start("lea", { connector: CONNECTOR, terms: { ...agreed("v1").terms, accepted_at: "2020-01-01" } })).error?.code).toBe("invalid_arguments")
    expect(await requests("lea")).toHaveLength(0)
    expect(fake.calls).toEqual([])
  })

  it("should keep the version and the date with the request, then with the account, after the requests are gone", async () => {
    const before = Date.now()
    expect((await start("lea", agreed("v1"))).data?.url).toBe(fake.state.url)
    const [request] = await requests("lea")
    expect(request.terms_version).toBe(composed("v1"))
    expect(Math.abs((request.terms_accepted_at?.getTime() ?? 0) - before)).toBeLessThan(60_000)
    expect(await back("lea", "acc-lea")).toEqual(["connected", null])
    await door.admin`delete from platform.hosted_link_requests where connector = ${CONNECTOR}`
    expect(await account("lea")).toMatchObject({ linked_id: "acc-lea", status: "active", terms_version: composed("v1"), terms_accepted_at: request.terms_accepted_at })
  })

  it("should ask again on a reconnection only when the version changed, a connected account serving meanwhile", async () => {
    await start("lea", agreed("v1"))
    await back("lea", "acc-lea")
    const first = await account("lea")
    // Même version : la session morte se reconnecte sans redemander, la date d'origine gardée.
    fake.state.accounts = [{ id: "acc-lea", createdAt: null, probe: "dead" }]
    expect(await termsShown("lea")).toBeUndefined()
    expect((await start("lea")).data?.url).toBe(fake.state.url)
    const [again] = await requests("lea")
    expect([again.kind, again.terms_version, again.terms_accepted_at]).toEqual(["reconnect", composed("v1"), first.terms_accepted_at])

    register(terms("v2"))
    const { db, identity } = door.people.lea
    expect((await callFunction(db, identity, { function: `${CONNECTOR}.list_contacts` }, { origin: door.origin })).status).toBe("done")
    expect(await termsShown("lea")).toMatchObject({ version: composed("v2") })
    fake.calls.length = 0
    expect((await start("lea")).error?.details?.reason).toBe("terms_required")
    expect((await start("lea", agreed("v1"))).error?.details?.reason).toBe("terms_required")
    expect(fake.calls).toEqual([])
    // Un identifiant vivant se relie sans le tiers : l'accord neuf remplace l'ancien sur le même compte.
    fake.state.accounts = [{ id: "acc-lea", createdAt: null, probe: "alive", who: "lea" }]
    expect((await start("lea", agreed("v2"))).status).toBe(200)
    expect(await account("lea")).toMatchObject({ id: first.id, terms_version: composed("v2") })
  })

  it("should not relink a living account of the person without the acceptance either", async () => {
    // Un compte branché avant qu'un texte existe : aucun accord gardé, et il sert.
    await before("claire", "acc-claire")
    fake.calls.length = 0
    expect((await start("claire")).error?.details?.reason).toBe("terms_required")
    expect(fake.calls).toEqual([])
    expect((await start("claire", agreed("v1"))).status).toBe(200)
    expect(await account("claire")).toMatchObject({ terms_version: composed("v1") })
  })

  it("should link nothing from a request started before the text, and keep the version accepted at the start when it changes before the return", async () => {
    // Une demande partie sous un paquet d'avant : sans accord gardé.
    await start("lea", agreed("v1"))
    await door.admin`update platform.hosted_link_requests set terms_version = null, terms_accepted_at = null, terms_agreement_id = null where connector = ${CONNECTOR}`
    expect(await back("lea", "acc-early")).toEqual(["failed", "terms_required"])
    expect(await account("lea")).toBeUndefined()
    await start("lea", agreed("v1"))
    register(terms("v2"))
    expect(await back("lea", "acc-lea")).toEqual(["connected", null])
    expect((await account("lea")).terms_version).toBe(composed("v1"))
  })

  it("should not count a return refused for want of the acceptance, however many come back", async () => {
    await start("lea", agreed("v1"))
    await door.admin`update platform.hosted_link_requests set terms_version = null, terms_accepted_at = null, terms_agreement_id = null where connector = ${CONNECTOR}`
    for (let n = 0; n < 6; n += 1) expect(await back("lea", "acc-early")).toEqual(["failed", "terms_required"])
    expect(await door.admin`select return_count, expires_at > now() as open from platform.hosted_link_requests where connector = ${CONNECTOR}`).toEqual([{ return_count: 0, open: true }])
  })

  it("should give the assistant the address of the page, where the text is shown in the person's language, never a link of the third party", async () => {
    const { db, identity } = door.people.lea
    const answer = await callFunction(db, identity, { function: "connector.connect", arguments: { connector: CONNECTOR } }, { origin: door.origin })
    expect(answer.status === "done" && answer.result).toMatchObject({ gesture: "hosted_link", url: `${door.origin}/connect/${CONNECTOR}?space=me` })
    expect(JSON.stringify(answer)).not.toContain(fake.state.url)
    expect(fake.calls).toEqual([])
    expect(await requests("lea")).toHaveLength(0)
    const checks = (language: "fr" | "en") => terms("v1").checks.map(({ id, label }) => ({ id, label: label[language] }))
    expect(await termsShown("lea")).toEqual({ version: composed("v1"), locale: "fr", title: "Relier Hosted Crm", text: `Texte v1 ${TERMS.url}`, checks: checks("fr"), button: "Relier", terms: { url: TERMS.url, domain: "crm.example.test" } })
    const inEnglish = { ...identity, member: { ...identity.member, profile: { ...identity.member.profile, language: "en" } } }
    expect(await connectionStep(db, inEnglish, { connector: CONNECTOR, space: "me" }, { origin: door.origin })).toMatchObject({ terms: { version: composed("v1"), locale: "en", text: `Text v1 ${TERMS.url}`, checks: checks("en") } })
  })

  it("should not enable a linked account whose agreement is not of the current version, or that has none, and give the address of the page", async () => {
    const { db, identity } = door.people.lea
    const serves = async () => (await callFunction(db, identity, { function: `${CONNECTOR}.list_contacts` }, { origin: door.origin })).status
    const enable = (id: string) => door.gate("lea", `admin/accounts/${id}/enable`, {})
    const id = await before("lea", "acc-lea")
    expect(await serves()).toBe("done")
    const asks = async () => {
      await disableAccount(db, identity, { account_id: id })
      const refused = await enable(id)
      expect([refused.status, refused.error?.details]).toEqual([403, { reason: "terms_required", refusal: "terms_required", version: expect.any(String), url: `${door.origin}/connect/${CONNECTOR}?space=me` }])
      expect((await account("lea")).status).toBe("disabled")
    }
    await asks()
    // La personne accepte sur la page : son compte, vivant chez le tiers, est relié et resservi.
    fake.state.accounts = [{ id: "acc-lea", createdAt: null, probe: "alive", who: "lea" }]
    expect((await start("lea", agreed("v1"))).status).toBe(200)
    expect(await serves()).toBe("done")
    await disableAccount(db, identity, { account_id: id })
    expect((await enable(id)).status).toBe(200)
    register(terms("v2"))
    expect(await serves()).toBe("done")
    await asks()
  })

  it("should let no session write an acceptance itself", async () => {
    await start("lea", agreed("v1"))
    await back("lea", "acc-lea")
    const { id } = await account("lea")
    const { db } = door.people.lea
    expect(await codeOf(db.tx((sql) => sql`update platform.accounts set terms_version = 'v9', terms_accepted_at = now() where id = ${id}`))).toBe("42501")
    expect(
      await codeOf(
        db.tx((sql) => sql`
          insert into platform.hosted_link_requests (org_id, user_id, connector, kind, expires_at, terms_version, terms_accepted_at)
          values (${door.o.org.id}, ${door.o.people.lea.id}, ${CONNECTOR}, 'create', now() + interval '10 minutes', 'v1', now())`),
      ),
    ).toBe("42501")
    expect(await codeOf(door.admin`update platform.accounts set terms_accepted_at = null where id = ${id}`)).toBe("23514")
  })
})
