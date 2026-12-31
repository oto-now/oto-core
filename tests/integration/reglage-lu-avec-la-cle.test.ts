// @vitest-environment node
// Un réglage lu auprès du service avec la clé (`readFrom`, connecteurs et comptes, § Réglage lu avec la clé) sur une vraie
// base : la première clé fixe la valeur, une clé d'une autre valeur est refusée et laisse la clé, le réglage et le
// jeton en place, même quand deux saisies se croisent ou que la clé avait été effacée ; un compte importé avec son réglage sans clé suit la même
// règle ; la lecture part après le droit de gérer et l'ouverture du connecteur, sous la limite des essais. Le transport gardé
// est simulé : aucun réseau. Clés tirées à l'exécution.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { forgetRecentProbes, probeConnector } from "../../packages/plateforme/server/connectors/probe"
import { decryptCredential } from "../../packages/plateforme/server/connectors/vault"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { isPlatformError, type PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { describedConnector } from "../factories/described-connector"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const wire = vi.hoisted(() => ({ fetch: null as unknown as Fetch }))
vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()),
  guardedFetch: (): Fetch => (input, init) => wire.fetch(input, init),
}))

const NAME = `t${hex(4)}`

function connector(): ConnectorView {
  return {
    ...describedConnector(NAME),
    credential: [{ name: "api_key", label: "API key", secret: true }],
    auth: { kind: "bearer", token: "api_key" },
    settings: [
      {
        name: "company_id",
        label: "Company ID",
        type: "text",
        pattern: "^[A-Za-z0-9_-]{1,64}$",
        readFrom: { method: "POST", url: "https://login.example.test/introspect", body: { token: "api_key" }, require: { active: true }, path: "company_id" },
      },
    ],
  }
}

/** Une clé neuve d'une société : le service simulé rend la société que la clé porte. */
const keyOf = (company: string) => `${company}.${randomBytes(12).toString("hex")}`
const answer: Fetch = async (_input, init) => {
  const { token } = JSON.parse(String(init.body)) as { token: string }
  return Response.json({ active: true, company_id: token.split(".")[0] })
}

async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error: unknown = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!isPlatformError(error)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

type Member = { db: PlatformDb; identity: Identity }

describe.skipIf(!sqlConfigured)(sqlConfigured ? "a setting read with the key" : `a setting read with the key (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let ada: Member
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const member = async (user: SqlReferenceOrg["people"]["ada"]): Promise<Member> => {
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, o.host, { userId: user.id, email: user.email }) }
  }
  const account = () => fx.createAccount(o.org.id, { connector: NAME, ownerKind: "org", label: `Payroll ${hex(3)}`, mode: "reel" })
  const set = (id: string, input: unknown, who = ada) => setAccountSecret(who.db, who.identity, { account_id: id, input })
  const setKey = (id: string, key: string) => set(id, { secret: { api_key: key } })
  /** La clé et le réglage du compte, lus par l'administration. */
  const stored = async (id: string) => {
    const [row] = await fx.admin<{ secret_ciphertext: string | null; settings: Record<string, string>; token_ciphertext: string | null }[]>`
      select secret_ciphertext, settings, token_ciphertext from platform.accounts where id = ${id}`
    const opened = row.secret_ciphertext === null ? null : decryptCredential(id, row.secret_ciphertext)
    return { key: opened && "fields" in opened ? opened.fields.api_key : null, settings: row.settings, token: row.token_ciphertext }
  }

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    registerConnectors([connector()])
    fx = createSqlFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${NAME}, 'Payroll')`
    o = await fx.buildReferenceOrg()
    await fx.addActivation(o.org.id, NAME)
    ada = await member(o.people.ada)
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      await admin`delete from platform.connectors where name = ${NAME}`
    } finally {
      await admin.end({ timeout: 5 })
    }
  }, 180_000)

  beforeEach(() => {
    forgetRecentProbes()
    wire.fetch = vi.fn(answer)
  })
  afterEach(() => vi.restoreAllMocks())

  it("should fix the setting with the first key, and accept another key of the same company", async () => {
    const id = await account()
    await setKey(id, keyOf("c-1"))
    const second = keyOf("c-1")
    await setKey(id, second)
    expect(await stored(id)).toMatchObject({ key: second, settings: { company_id: "c-1" } })
  })

  it("should refuse the key of another company, the former key, the setting and the token left in place", async () => {
    const id = await account()
    const first = keyOf("c-1")
    await setKey(id, first)
    await fx.admin`update platform.accounts set token_ciphertext = 'kept' where id = ${id}`
    const other = keyOf("c-2")
    const refused = await refusal(setKey(id, other))
    expect([refused.code, refused.details?.reason]).toEqual(["conflict", "setting_other_value"])
    expect(refused.message).toContain("delete this account and add another")
    expect(`${refused.message} ${JSON.stringify(refused.details)}`).not.toMatch(new RegExp(`c-1|c-2|${other}`))
    expect(await stored(id)).toEqual({ key: first, settings: { company_id: "c-1" }, token: "kept" })
  })

  it("should keep the setting when the key is cleared, and still refuse the key of another company", async () => {
    const id = await account()
    await setKey(id, keyOf("c-1"))
    await setKey(id, "")
    expect(await stored(id)).toMatchObject({ key: null, settings: { company_id: "c-1" } })
    expect((await refusal(setKey(id, keyOf("c-2")))).details?.reason).toBe("setting_other_value")
    expect(await stored(id)).toMatchObject({ key: null, settings: { company_id: "c-1" } })
  })

  it("should hold the setting of an account that came without a key", async () => {
    const id = await account()
    await fx.admin`update platform.accounts set settings = '{"company_id": "c-1"}'::jsonb where id = ${id}`
    expect((await refusal(setKey(id, keyOf("c-2")))).details?.reason).toBe("setting_other_value")
    const key = keyOf("c-1")
    await setKey(id, key)
    expect(await stored(id)).toMatchObject({ key, settings: { company_id: "c-1" } })
  })

  it("should compare to the locked row, not to what was read before the call: the setting written meanwhile refuses the key", async () => {
    const id = await account()
    // Écrit pendant l'appel au service, sans toucher à la date du secret : seule la comparaison sous le verrou le voit.
    wire.fetch = vi.fn<Fetch>(async (input, init) => {
      await fx.admin`update platform.accounts set settings = '{"company_id": "c-1"}'::jsonb where id = ${id}`
      return answer(input, init)
    })
    expect((await refusal(setKey(id, keyOf("c-2")))).details?.reason).toBe("setting_other_value")
    expect(await stored(id)).toMatchObject({ key: null, settings: { company_id: "c-1" } })
  })

  it("should let one of two first keys entered at once win, its own company with it", async () => {
    const id = await account()
    const keys = [keyOf("c-1"), keyOf("c-2")]
    let waiting = 0
    let release = () => {}
    const both = new Promise<void>((resolve) => (release = resolve))
    wire.fetch = vi.fn<Fetch>(async (input, init) => {
      waiting += 1
      if (waiting === 2) release()
      await both
      return answer(input, init)
    })
    const results = await Promise.allSettled(keys.map((key) => setKey(id, key)))
    expect(results.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"])
    const won = results.findIndex((one) => one.status === "fulfilled")
    expect(await stored(id)).toMatchObject({ key: keys[won], settings: { company_id: `c-${won + 1}` } })
  })

  it("should write nothing when the service refuses the key or does not answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const id = await account()
    wire.fetch = vi.fn<Fetch>(async () => Response.json({ active: false }))
    const refused = await refusal(setKey(id, keyOf("c-1")))
    wire.fetch = vi.fn<Fetch>(async () => new Response(null, { status: 503 }))
    const down = await refusal(setKey(id, keyOf("c-1")))
    expect([refused.code, refused.details?.reason, down.code, down.details?.reason]).toEqual(["credential_rejected", "setting_key_refused", "upstream_error", "setting_unavailable"])
    expect(await stored(id)).toMatchObject({ key: null, settings: {} })
  })

  it("should refuse a setting given by hand, and ask nothing of the service for who does not manage the account or a closed connector", async () => {
    const id = await account()
    expect((await refusal(set(id, { settings: { company_id: "c-9" } }))).code).toBe("invalid_arguments")
    const outsider = await member(o.people.lea)
    expect(["not_found", "forbidden"]).toContain((await refusal(set(id, { secret: { api_key: keyOf("c-1") } }, outsider))).code)
    await fx.admin`update platform.connector_activations set state = 'inactive' where org_id = ${o.org.id} and connector = ${NAME}`
    try {
      expect((await refusal(setKey(id, keyOf("c-1")))).code).toBe("not_enabled")
    } finally {
      await fx.admin`update platform.connector_activations set state = 'active' where org_id = ${o.org.id} and connector = ${NAME}`
    }
    expect(wire.fetch).not.toHaveBeenCalled()
  })

  it("should write nothing when the right to manage the account is lost during the call", async () => {
    const id = await account()
    wire.fetch = vi.fn<Fetch>(async (input, init) => {
      await fx.admin`update platform.members set role = 'member' where org_id = ${o.org.id} and user_id = ${o.people.ada.id}`
      return answer(input, init)
    })
    try {
      expect(["not_found", "forbidden"]).toContain((await refusal(setKey(id, keyOf("c-1")))).code)
    } finally {
      await fx.admin`update platform.members set role = 'admin' where org_id = ${o.org.id} and user_id = ${o.people.ada.id}`
    }
    expect(await stored(id)).toMatchObject({ key: null, settings: {} })
  })

  it("should count the entries of a key and the tests before an account together, ten per minute", async () => {
    const id = await account()
    vi.stubGlobal("fetch", vi.fn<Fetch>(async () => Response.json({ scopes: [] })))
    try {
      for (let i = 0; i < 5; i += 1) await setKey(id, keyOf("c-1"))
      for (let i = 0; i < 5; i += 1) await probeConnector(ada.db, ada.identity, { connector: NAME, input: { fields: { api_key: keyOf("c-1") } } })
      expect((await refusal(setKey(id, keyOf("c-1")))).code).toBe("rate_limited")
      expect(wire.fetch).toHaveBeenCalledTimes(10)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
