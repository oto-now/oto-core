// @vitest-environment node
// La connexion par session (`session_login`) sur une vraie base : le mot de passe refusé marque le compte sous le verrou des
// échanges, avant de le rendre ; un compte marqué n'envoie plus rien, appel comme test ; une saisie du mot de passe lève la
// marque, et un échange parti avec l'ancien ne la repose pas ; le cookie est rangé chiffré ; une seule connexion
// à la fois par compte ; un compte supprimé pendant sa connexion ne la garde pas. `fetch` simulé : aucun réseau. Secrets tirés à l'exécution.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { setAccountSecretCommand } from "../../packages/plateforme/cli/account-secret.mjs"
import { runCall } from "../../packages/plateforme/server/calls"
import { connectorForms, setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { probeAccount, probeConnector } from "../../packages/plateforme/server/connectors/probe"
import { TOKEN_EXCHANGE_LOCK } from "../../packages/plateforme/server/connectors/token-store"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { SESSION_BASE, sessionConnector } from "../factories/session-connector"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"
import { advisoryLocks, deferred, waitsForExchange } from "../helpers/verrou-consultatif"

const NAME = `t${hex(4)}`
const LOGIN_URL = `${SESSION_BASE}/api/v4/login`
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const newPassword = () => `p_${randomBytes(12).toString("hex")}`

async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

describe.skipIf(!sqlConfigured)(sqlConfigured ? "a session account" : `a session account (${SQL_SKIP_REASON})`, { timeout: 120_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let ada: { db: PlatformDb; identity: Identity }
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const set = (id: string, secret: Record<string, string>) => setAccountSecret(ada.db, ada.identity, { account_id: id, input: { secret } })
  const account = async () => {
    const label = `Crm ${hex(3)}`
    const id = await fx.createAccount(o.org.id, { connector: NAME, ownerKind: "org", label, mode: "reel" })
    const fields = { login: `u${hex(6)}@example.test`, password: newPassword() }
    await set(id, fields)
    return { id, label, fields }
  }
  const call = (label: string) =>
    runCall({ db: ada.db, identity: ada.identity, ctxCode: null, origin: "https://acme.test", activeConnectors: () => loadOpenConnectors(ada.db, o.org.id) }, { function: `${NAME}.get_company`, arguments: {}, account: label })
  const row = async (id: string) =>
    (await fx.admin<{ token: string | null; secret: string | null; reason: string | null }[]>`
      select token_ciphertext as token, secret_ciphertext as secret, health #>> '{mark,reason}' as reason from platform.accounts where id = ${id}`)[0]

  /** `fetch` simulé : `login` répond aux connexions, l'API répond toujours bien. Rend les corps de connexion envoyés et les cookies. */
  const service = (login: (body: Record<string, string>) => Response | Promise<Response>) => {
    const logins: Record<string, string>[] = []
    const cookies: (string | null)[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn<Fetch>(async (url, init) => {
        if (url === LOGIN_URL) {
          const body: Record<string, string> = JSON.parse(String(init.body))
          logins.push(body)
          return login(body)
        }
        cookies.push(new Headers(init.headers).get("cookie"))
        return json({ scopes: ["a"] })
      }),
    )
    return { logins, cookies }
  }

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    registerConnectors([sessionConnector(NAME)])
    fx = createSqlFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${NAME}, 'Crm')`
    o = await fx.buildReferenceOrg()
    await fx.addActivation(o.org.id, NAME)
    const user = o.people.ada
    const db = fx.as(user)
    ada = { db, identity: await resolveIdentity(db, o.host, { userId: user.id, email: user.email }) }
  }, 180_000)

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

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

  it("should keep the session encrypted, and use it again", async () => {
    const { id, label, fields } = await account()
    const cookie = `SID=${hex(8)}`
    const { logins, cookies } = service(() => json({ cookie, duration: "3600s" }))
    await call(label)
    await call(label)
    const kept = await row(id)
    expect([logins, cookies, kept.token === null]).toEqual([[fields], [cookie, cookie], false])
    const stored = JSON.stringify(await fx.admin`select to_jsonb(a) from platform.accounts a where id = ${id}`)
    for (const secret of [fields.login, fields.password, cookie]) expect(stored).not.toContain(secret)
  })

  it("should lift the mark when `accounts secret` enters a password, not when it only sets a setting", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { id, label } = await account()
    const good = newPassword()
    const { logins } = service((body) => (body.password === good ? json({ cookie: "SID=new", duration: 3600 }) : json({}, 401)))
    await refusal(call(label))
    const byCommand = (entered: string, settings: string[]) =>
      setAccountSecretCommand({ dbUrl: String(process.env.PLATFORM_ADMIN_DATABASE_URL), account: id, settings, env: process.env, readSecret: async () => entered, print: () => {}, printError: () => {} })
    expect([await byCommand("", ["place=a"]), (await row(id)).reason]).toEqual([0, "credential_rejected"])
    expect([await byCommand(JSON.stringify({ password: good }), ["place="]), (await row(id)).reason]).toEqual([0, null])
    await call(label)
    expect(logins).toHaveLength(2)
  })

  it("should mark a refused password under the lock, then send nothing, call or probe, until a password is entered again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { id, label, fields } = await account()
    const good = newPassword()
    const [sent, answer] = [deferred(), deferred()]
    const { logins } = service(async (body) => {
      if (body.password === good) return json({ cookie: "SID=new", duration: 3600 })
      sent.resolve()
      await answer.promise
      return json({}, 401)
    })
    // Le second appel, ouvert avant la marque, attend derrière le premier : il la trouve en prenant le verrou, et n'envoie rien.
    const first = refusal(call(label))
    await sent.promise
    const second = refusal(call(label))
    expect(await waitsForExchange()).toBe(true)
    answer.resolve()
    const refused = await Promise.all([first, second])
    expect([refused.map(({ code }) => code), logins.length, await row(id)]).toEqual([Array(2).fill("not_enabled"), 1, expect.objectContaining({ token: null, reason: "credential_rejected" })])
    // Le refus mène à la saisie du mot de passe (`reconnect`), sans citer ce qui a été envoyé.
    const later = await refusal(call(label))
    expect([later.code, later.details?.reason, later.message.includes("nothing was sent")]).toEqual(["not_enabled", "reconnect", true])
    for (const { message, details } of [...refused, later]) for (const secret of [fields.login, fields.password]) expect(`${message} ${JSON.stringify(details)}`).not.toContain(secret)
    const probed = await probeAccount(ada.db, ada.identity, { account_id: id }, { origin: "https://acme.test" })
    expect([JSON.stringify(probed), logins.length, (await row(id)).reason]).toEqual([expect.stringContaining("nothing was sent"), 1, "credential_rejected"])
    // Un identifiant seul ne dit rien du mot de passe : la marque reste.
    await set(id, { login: fields.login })
    expect([(await refusal(call(label))).code, logins.length]).toEqual(["not_enabled", 1])
    await set(id, { password: good })
    expect((await row(id)).reason).toBeNull()
    await call(label)
    expect([logins.length, (await row(id)).reason]).toEqual([2, null])
  })

  it("should send nothing for a marked account, even with a session still valid", async () => {
    const { id, label } = await account()
    const { logins, cookies } = service(() => json({ cookie: "SID=kept", duration: 3600 }))
    await call(label)
    await fx.admin`update platform.accounts set health = jsonb_build_object('mark', jsonb_build_object('reason', 'credential_rejected', 'at', now())) where id = ${id}`
    expect([(await refusal(call(label))).code, logins.length, cookies]).toEqual(["not_enabled", 1, ["SID=kept"]])
  })

  it("should not mark again an account entered again while the old password was being refused", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { id, label, fields } = await account()
    const [sent, answer] = [deferred(), deferred()]
    const { logins } = service(async (body) => {
      if (body.password !== fields.password) return json({ cookie: "SID=new", duration: 3600 })
      sent.resolve()
      await answer.promise
      return json({}, 401)
    })
    const running = refusal(call(label))
    await sent.promise
    expect((await advisoryLocks(fx.admin, TOKEN_EXCHANGE_LOCK, id)).held).toBe(1)
    await set(id, { password: newPassword() })
    answer.resolve()
    expect([(await running).code, (await row(id)).reason]).toEqual(["conflict", null])
    await call(label)
    expect(logins).toHaveLength(2)
  })

  it("should sign in once for simultaneous calls of one account", async () => {
    const { label } = await account()
    const [sent, answer] = [deferred(), deferred()]
    const { logins, cookies } = service(async () => {
      sent.resolve()
      await answer.promise
      return json({ cookie: "SID=one", duration: 3600 })
    })
    const first = call(label)
    await sent.promise
    const second = call(label)
    expect(await waitsForExchange()).toBe(true)
    answer.resolve()
    await Promise.all([first, second])
    expect([logins.length, cookies]).toEqual([1, ["SID=one", "SID=one"]])
  })

  it("should use no session of an account deleted during its sign-in", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { id, label } = await account()
    const { cookies } = service(async () => {
      await fx.admin`delete from platform.accounts where id = ${id}`
      return json({ cookie: "SID=gone", duration: 3600 })
    })
    expect([(await refusal(call(label))).code, cookies]).toEqual(["conflict", []])
  })

  it("should try no password outside an account: no dry probe, and the form offers none", async () => {
    const { logins } = service(() => json({}, 401))
    const tried = await refusal(probeConnector(ada.db, ada.identity, { connector: NAME, input: { fields: { login: "a", password: newPassword() } } }))
    const [form] = connectorForms(NAME, declaredConnector(NAME))
    expect([tried.code, tried.details?.reason, logins.length, form.probe.available, form.fields.map(({ name, secret }) => [name, secret])]).toEqual([
      "invalid_arguments",
      "no_probe",
      0,
      false,
      [
        ["login", false],
        ["password", true],
      ],
    ])
  })
})
