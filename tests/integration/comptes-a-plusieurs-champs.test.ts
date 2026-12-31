// @vitest-environment node
// Comptes à plusieurs champs et réglages sur une vraie base (story comptes-a-plusieurs-champs) : la saisie fusionne
// avec ce qui est posé et se contrôle contre la déclaration ; l'écran lit les champs posés et la date, jamais le
// secret ; l'appel lit les champs et les réglages (adresse par région, `basic`) ; le jeton d'un échange est rangé
// chiffré sur la ligne du compte, hors de portée d'un `select`, réutilisé, effacé par une nouvelle saisie ; un jeton de
// rafraîchissement neuf rendu par l'échange est rangé dans le secret ; un jeton obtenu pendant une nouvelle saisie n'est
// pas rangé ; un 401 sur un jeton obtenu depuis moins d'une minute se rend tel quel, sauf si un jeton plus récent a été
// rangé entre-temps ; un seul échange à la fois par compte, sans bloquer les autres comptes. Trois connecteurs décrits de test
// sous des noms propres au passage, leurs lignes de `platform.connectors` retirées à la fin. `fetch` simulé : aucun réseau. Secrets tirés à l'exécution.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { runCall } from "../../packages/plateforme/server/calls"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { connectorForms, setAccountSecret } from "../../packages/plateforme/server/connectors/account-secret"
import { listOrgAccounts } from "../../packages/plateforme/server/connectors/accounts"
import { loadOpenConnectors } from "../../packages/plateforme/server/connectors/activations"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { EXCHANGES_AT_ONCE, exchangePlaces } from "../../packages/plateforme/server/connectors/exchange-slots"
import { probeAccount, probeConnector } from "../../packages/plateforme/server/connectors/probe"
import { TOKEN_EXCHANGE_TIMEOUT_MS } from "../../packages/plateforme/server/connectors/token-endpoint"
import { TOKEN_EXCHANGE_LOCK } from "../../packages/plateforme/server/connectors/token-store"
import { decryptCredential, encryptToken } from "../../packages/plateforme/server/connectors/vault"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { describedConnector } from "../factories/described-connector"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, testAdminSql, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"
import { advisoryLocks, deferred, waitsForExchange } from "../helpers/verrou-consultatif"

const VERSION = "20261008090000"
const pending = (await pendingMigrations()).includes(VERSION)

/** Un connecteur à deux champs en `basic`, son hôte par région ; un autre à échange de jeton. */
const BASIC = `t${hex(4)}`
const EXCHANGE = `t${hex(4)}`
const REFRESH = `t${hex(4)}`
/** Un échange de jeton de rafraîchissement dont les fonctions ont un délai plus long que celui d'un échange. */
const SLOW = `t${hex(4)}`
const FIELDS = [
  { name: "client_id", label: "Client ID", secret: false },
  { name: "client_secret", label: "Client secret", secret: true },
]

function basicConnector(): ConnectorView {
  return {
    ...describedConnector(BASIC),
    baseUrl: undefined,
    baseUrls: { setting: "region", values: { us: "https://api.crm.example.test", eu: "https://api.eu.crm.example.test" } },
    settings: [{ name: "region", label: "Region", type: "choice", choices: ["us", "eu"] }],
    credential: FIELDS,
    auth: { kind: "basic", username: "client_id", password: "client_secret" },
  }
}

function exchangeConnector(): ConnectorView {
  return {
    ...describedConnector(EXCHANGE),
    credential: FIELDS,
    auth: { kind: "oauth2_client_credentials", tokenUrl: "https://login.crm.example.test/token", tokenRequest: "json", clientAuth: "body", clientId: "client_id", clientSecret: "client_secret" },
  }
}

function refreshConnector(): ConnectorView {
  return {
    ...describedConnector(REFRESH),
    credential: [...FIELDS, { name: "refresh_token", label: "Refresh token", secret: true }],
    auth: {
      kind: "oauth2_refresh_token",
      tokenUrl: "https://login.crm.example.test/token",
      tokenRequest: "form",
      clientAuth: "body",
      clientId: "client_id",
      clientSecret: "client_secret",
      refreshToken: "refresh_token",
    },
  }
}

function slowConnector(): ConnectorView {
  const { credential, auth } = refreshConnector()
  return { ...describedConnector(SLOW), credential, auth, timeoutMs: 30_000 }
}

const newSecret = () => `s_${randomBytes(12).toString("hex")}`
const ORIGIN = "https://acme.test"

async function refusal(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

const codeOf = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: { code?: string }) => error.code ?? "?",
  )

const suite = !sqlConfigured ? `accounts with several fields (${SQL_SKIP_REASON})` : pending ? `accounts with several fields (${pendingReason([VERSION])})` : "accounts with several fields"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let ada: { db: PlatformDb; identity: Identity }
  const savedKey = process.env.PLATFORM_VAULT_KEY

  const account = async (connector: string) => {
    const label = `Crm ${hex(3)}`
    return { id: await fx.createAccount(o.org.id, { connector, ownerKind: "org", label, mode: "reel" }), label }
  }
  const set = (id: string, input: unknown) => setAccountSecret(ada.db, ada.identity, { account_id: id, input })
  const call = (fn: string, accountLabel: string) =>
    runCall({ db: ada.db, identity: ada.identity, ctxCode: null, origin: ORIGIN, activeConnectors: () => loadOpenConnectors(ada.db, o.org.id) }, { function: fn, arguments: {}, account: accountLabel })
  const columns = async (id: string) =>
    (await fx.admin<{ secret_ciphertext: string | null; token_ciphertext: string | null }[]>`select secret_ciphertext, token_ciphertext from platform.accounts where id = ${id}`)[0]

  beforeAll(async () => {
    process.env.PLATFORM_VAULT_KEY = randomBytes(32).toString("base64")
    registerConnectors([basicConnector(), exchangeConnector(), refreshConnector(), slowConnector()])
    fx = createSqlFixtures()
    await fx.admin`insert into platform.connectors (name, label) values (${BASIC}, 'Crm'), (${EXCHANGE}, 'Crm'), (${REFRESH}, 'Crm'), (${SLOW}, 'Crm')`
    o = await fx.buildReferenceOrg()
    await fx.addActivation(o.org.id, BASIC)
    await fx.addActivation(o.org.id, EXCHANGE)
    await fx.addActivation(o.org.id, REFRESH)
    await fx.addActivation(o.org.id, SLOW)
    const user = o.people.ada
    const db = fx.as(user)
    ada = { db, identity: await resolveIdentity(db, o.host, { userId: user.id, email: user.email }) }
  }, 180_000)

  afterAll(async () => {
    registerConnectors([])
    if (savedKey === undefined) delete process.env.PLATFORM_VAULT_KEY
    else process.env.PLATFORM_VAULT_KEY = savedKey
    await fx?.cleanup()
    const admin = testAdminSql()
    try {
      await admin`delete from platform.connectors where name in (${BASIC}, ${EXCHANGE}, ${REFRESH}, ${SLOW})`
    } finally {
      await admin.end({ timeout: 5 })
    }
  }, 180_000)

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should merge an entry into what is set, keep the settings in clear, and show the fields set and the date, never the secret", async () => {
    const live = await account(BASIC)
    const [id, secret] = [newSecret(), newSecret()]
    await set(live.id, { secret: { client_id: id, client_secret: secret }, settings: { region: "eu" } })
    await set(live.id, { secret: { client_secret: null } })
    const view = (await listOrgAccounts(ada.db, ada.identity)).find((candidate) => candidate.id === live.id)
    expect([view?.secret?.fields, view?.settings, typeof view?.secret?.updatedAt]).toEqual([["client_id"], { region: "eu" }, "string"])
    expect(JSON.stringify(view)).not.toContain(id)
    expect(decryptCredential(live.id, (await columns(live.id)).secret_ciphertext ?? "")).toEqual({ fields: { client_id: id } })
  })

  it("should ask for the key again when a setting changes its host, writing nothing, and never keep the old one", async () => {
    const live = await account(BASIC)
    const [id, secret, next] = [newSecret(), newSecret(), newSecret()]
    const settings = async () => (await listOrgAccounts(ada.db, ada.identity)).find((candidate) => candidate.id === live.id)?.settings
    const fields = async () => decryptCredential(live.id, (await columns(live.id)).secret_ciphertext ?? "")
    await set(live.id, { secret: { client_id: id, client_secret: secret }, settings: { region: "eu" } })
    const written = await columns(live.id)
    for (const input of [{ settings: { region: "us" } }, { settings: { region: null } }, { secret: { client_id: newSecret() }, settings: { region: "us" } }]) {
      const refused = await refusal(set(live.id, input))
      expect([refused.code, refused.details]).toEqual(["invalid_arguments", { reason: "key_for_new_address", fields: ["client_secret"] }])
      expect(refused.message).toContain("Client secret")
    }
    expect([await columns(live.id), await settings()]).toEqual([written, { region: "eu" }])
    await set(live.id, { settings: { region: "eu" } })
    expect(await fields()).toEqual({ fields: { client_id: id, client_secret: secret } })
    await set(live.id, { secret: { client_secret: next }, settings: { region: "us" } })
    expect([await fields(), await settings()]).toEqual([{ fields: { client_id: id, client_secret: next } }, { region: "us" }])
    await set(live.id, { secret: { client_secret: null }, settings: { region: "eu" } })
    expect(await fields()).toEqual({ fields: { client_id: id } })
  })

  it("should refuse an unknown field and a setting its declaration refuses, writing nothing", async () => {
    const live = await account(BASIC)
    const unknown = await refusal(set(live.id, { secret: { api_key: newSecret() } }))
    const region = await refusal(set(live.id, { settings: { region: "fr" } }))
    expect([unknown.code, unknown.message, region.code, region.message]).toEqual([
      "invalid_arguments",
      `Unknown field api_key of ${BASIC}: its fields are client_id, client_secret.`,
      "invalid_arguments",
      "Setting Region must be one of us, eu.",
    ])
    expect((await columns(live.id)).secret_ciphertext).toBeNull()
  })

  it("should call on the host of the account's region with basic authentication, and refuse a missing field or setting before the function", async () => {
    const live = await account(BASIC)
    const [id, secret] = [newSecret(), newSecret()]
    const send = vi.fn<Fetch>(async () => new Response(JSON.stringify({ scopes: ["a"] })))
    vi.stubGlobal("fetch", send)
    await set(live.id, { secret: { client_id: id } })
    const noRegion = await refusal(call(`${BASIC}.get_company`, live.label))
    await set(live.id, { settings: { region: "eu" } })
    const noSecret = await refusal(call(`${BASIC}.get_company`, live.label))
    expect([noRegion.code, noRegion.message, noSecret.code]).toEqual([
      "not_enabled",
      `The Region setting of account « ${live.label} » is not set. Ask the administrators of Acme Test (Ada Martin) to set it.`,
      "not_enabled",
    ])
    expect(noSecret.message).toBe(`Account « ${live.label} » has no Client secret yet. Ask the administrators of Acme Test (Ada Martin) to set it.`)
    expect(send).not.toHaveBeenCalled()
    await set(live.id, { secret: { client_secret: secret } })
    await call(`${BASIC}.get_company`, live.label)
    const [url, init] = send.mock.calls[0]
    expect([url, new Headers(init.headers).get("authorization")]).toEqual(["https://api.eu.crm.example.test/me", `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`])
  })

  it("should keep the exchanged token encrypted on the account, out of a member's select, reuse it, and drop it at the next entry", async () => {
    const live = await account(EXCHANGE)
    await set(live.id, { secret: { client_id: newSecret(), client_secret: newSecret() } })
    const token = newSecret()
    const send = vi.fn<Fetch>(async (url) => new Response(JSON.stringify(url.endsWith("/token") ? { access_token: token, expires_in: 3600 } : { scopes: ["a"] })))
    vi.stubGlobal("fetch", send)
    await call(`${EXCHANGE}.get_company`, live.label)
    await call(`${EXCHANGE}.get_company`, live.label)
    expect(send.mock.calls.map(([url]) => url)).toEqual(["https://login.crm.example.test/token", "https://crm.example.test/v2/me", "https://crm.example.test/v2/me"])
    const stored = (await columns(live.id)).token_ciphertext
    expect([stored?.startsWith("v2:"), stored?.includes(token)]).toEqual([true, false])
    expect(await codeOf(ada.db.tx((sql) => sql`select token_ciphertext from platform.accounts where id = ${live.id}`))).toBe("42501")
    await set(live.id, { settings: {}, secret: { client_secret: newSecret() } })
    expect([(await columns(live.id)).token_ciphertext, await obtainedAt(live.id)]).toEqual([null, null])
  })

  /** `fetch` simulé : le point de jeton rend `token()`, l'API chaque réponse de `api` dans l'ordre, puis un succès. */
  const answering = (token: (body: URLSearchParams) => Promise<unknown>, api: number[] = []) => {
    const send = vi.fn<Fetch>(async (url, init) =>
      url.endsWith("/token") ? new Response(JSON.stringify(await token(new URLSearchParams(String(init.body))))) : new Response(JSON.stringify({ scopes: ["a"] }), { status: api.shift() ?? 200 }),
    )
    vi.stubGlobal("fetch", send)
    return send
  }
  const exchanges = (send: ReturnType<typeof answering>) => send.mock.calls.filter(([url]) => url.endsWith("/token")).length
  const secretOf = async (id: string) => decryptCredential(id, (await columns(id)).secret_ciphertext ?? "")
  const obtainedAt = async (id: string) => (await fx.admin<{ obtained: Date | null }[]>`select token_obtained_at as obtained from platform.accounts where id = ${id}`)[0].obtained

  it("should keep a new refresh token given with the access token in the encrypted secret, the other fields kept, and exchange it next", async () => {
    const live = await account(REFRESH)
    const entered = { client_id: newSecret(), client_secret: newSecret(), refresh_token: newSecret() }
    await set(live.id, { secret: entered })
    const rotated = newSecret()
    const sent: (string | null)[] = []
    answering(async (body) => {
      sent.push(body.get("refresh_token"))
      return { access_token: newSecret(), expires_in: 3600, refresh_token: rotated }
    })
    await call(`${REFRESH}.get_company`, live.label)
    expect([await secretOf(live.id), typeof (await obtainedAt(live.id))]).toEqual([{ fields: { ...entered, refresh_token: rotated } }, "object"])
    await fx.admin`update platform.accounts set token_expires_at = now() - interval '1 minute' where id = ${live.id}`
    await call(`${REFRESH}.get_company`, live.label)
    expect(sent).toEqual([entered.refresh_token, rotated])
  })

  it("should send no refresh token before the account exists, and probe the account once it is kept, its new refresh token kept too", async () => {
    const entered = { client_id: newSecret(), client_secret: newSecret(), refresh_token: newSecret() }
    const rotated = newSecret()
    const send = answering(async () => ({ access_token: newSecret(), expires_in: 3600, refresh_token: rotated }))
    const dry = await refusal(probeConnector(ada.db, ada.identity, { connector: REFRESH, input: { fields: entered } }))
    const said = `Connector ${REFRESH} may use up the refresh token entered: test the account once it is added.`
    expect([send.mock.calls.length, dry.code, dry.details, dry.message]).toEqual([0, "invalid_arguments", { reason: "no_probe" }, said])
    expect([REFRESH, EXCHANGE].map((name) => connectorForms(name, declaredConnector(name))[0].probe)).toEqual([{ available: true, balance: false, accountOnly: true }, { available: true, balance: false }])
    const live = await account(REFRESH)
    await set(live.id, { secret: entered })
    await probeAccount(ada.db, ada.identity, { account_id: live.id }, { origin: ORIGIN })
    expect([exchanges(send), await secretOf(live.id)]).toEqual([1, { fields: { ...entered, refresh_token: rotated } }])
  })

  it.each([
    ["client credentials", () => EXCHANGE],
    ["refresh token", () => REFRESH],
  ])("should serve the call but keep no token obtained while the secret of the account was entered again (%s)", async (_kind, connector) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const live = await account(connector())
    const refresh = newSecret()
    await set(live.id, { secret: { client_id: newSecret(), client_secret: newSecret(), ...(connector() === REFRESH ? { refresh_token: refresh } : {}) } })
    const entered = newSecret()
    const [asked, answer] = [deferred(), deferred()]
    answering(async () => {
      asked.resolve()
      await answer.promise
      return { access_token: newSecret(), expires_in: 3600, refresh_token: newSecret() }
    })
    const served = call(`${connector()}.get_company`, live.label)
    await asked.promise
    // La saisie passe pendant l'échange : il tient le verrou des échanges du compte, jamais sa ligne.
    await set(live.id, { secret: { client_secret: entered } })
    answer.resolve()
    await served
    const kept = await secretOf(live.id)
    expect([(await columns(live.id)).token_ciphertext, "fields" in kept ? [kept.fields.client_secret, kept.fields.refresh_token] : null]).toEqual([
      null,
      [entered, connector() === REFRESH ? refresh : undefined],
    ])
  })

  it("should give a 401 as is on a token obtained less than a minute ago, and exchange once more on an older one", async () => {
    const live = await account(EXCHANGE)
    await set(live.id, { secret: { client_id: newSecret(), client_secret: newSecret() } })
    const first = answering(async () => ({ access_token: newSecret(), expires_in: 3600 }), [401])
    const refused = await refusal(call(`${EXCHANGE}.get_company`, live.label))
    expect([refused.code, exchanges(first)]).toEqual(["upstream_error", 1])
    await fx.admin`update platform.accounts set token_obtained_at = now() - interval '61 seconds' where id = ${live.id}`
    const second = answering(async () => ({ access_token: newSecret(), expires_in: 3600 }), [401])
    await call(`${EXCHANGE}.get_company`, live.label)
    expect([exchanges(second), second.mock.calls.length]).toEqual([1, 3])
  })

  /** Les en-têtes `Authorization` des requêtes à l'API (hors point de jeton), dans l'ordre. */
  const authorizations = (send: ReturnType<typeof answering>) =>
    send.mock.calls.filter(([url]) => !url.endsWith("/token")).map(([, init]) => new Headers(init.headers).get("authorization"))

  it("should exchange once for two calls at the same time on the same account, the refresh token presented once, both served with the new token", async () => {
    const live = await account(REFRESH)
    const entered = { client_id: newSecret(), client_secret: newSecret(), refresh_token: newSecret() }
    await set(live.id, { secret: entered })
    const [fresh, rotated] = [newSecret(), newSecret()]
    const [asked, answer] = [deferred(), deferred()]
    const sent: (string | null)[] = []
    const send = answering(async (body) => {
      sent.push(body.get("refresh_token"))
      asked.resolve()
      await answer.promise
      return { access_token: fresh, expires_in: 3600, refresh_token: rotated }
    })
    const first = call(`${REFRESH}.get_company`, live.label)
    // Le premier échange tient le verrou du compte, sa demande au tiers en cours ; le second l'attend sans place ni connexion.
    await asked.promise
    const second = call(`${REFRESH}.get_company`, live.label)
    const waited = await waitsForExchange()
    const [places, locks] = [exchangePlaces(), await advisoryLocks(fx.admin, TOKEN_EXCHANGE_LOCK, live.id)]
    answer.resolve()
    await Promise.all([first, second])
    expect([places, locks]).toEqual([{ taken: 1, waiting: 1 }, { held: 1, waiting: 0 }])
    expect([waited, sent, authorizations(send)]).toEqual([true, [entered.refresh_token], [`Bearer ${fresh}`, `Bearer ${fresh}`]])
    expect(await secretOf(live.id)).toEqual({ fields: { ...entered, refresh_token: rotated } })
  })

  it("should keep the tokens of an answer whose life does not fit a date, to renew within a year", async () => {
    const live = await account(REFRESH)
    const entered = { client_id: newSecret(), client_secret: newSecret(), refresh_token: newSecret() }
    await set(live.id, { secret: entered })
    const rotated = newSecret()
    answering(async () => ({ access_token: newSecret(), expires_in: 1e18, refresh_token: rotated }))
    await call(`${REFRESH}.get_company`, live.label)
    expect(await secretOf(live.id)).toEqual({ fields: { ...entered, refresh_token: rotated } })
    const [row] = await fx.admin<{ days: number }[]>`select round(extract(epoch from (token_expires_at - now())) / 86400)::int as days from platform.accounts where id = ${live.id}`
    expect(row.days).toBe(365)
  })

  it("should not hold the exchange of an account behind the lock of another", async () => {
    const [held, other] = [await account(REFRESH), await account(REFRESH)]
    for (const live of [held, other]) await set(live.id, { secret: { client_id: newSecret(), client_secret: newSecret(), refresh_token: newSecret() } })
    const send = answering(async () => ({ access_token: newSecret(), expires_in: 3600 }))
    let waiting: Promise<unknown> = Promise.resolve()
    const outcome = await fx.admin.begin(async (tx) => {
      await tx`select pg_catalog.pg_advisory_xact_lock(${TOKEN_EXCHANGE_LOCK}, pg_catalog.hashtext(${held.id}::text))`
      waiting = call(`${REFRESH}.get_company`, held.label)
      // Une autre transaction (un autre processus) tient le verrou : l'échange rend sa place et sa connexion, puis réessaie.
      const waited = await waitsForExchange()
      await call(`${REFRESH}.get_company`, other.label)
      return [waited, exchanges(send)]
    })
    await waiting
    expect([outcome, exchanges(send)]).toEqual([[true, 1], 2])
  })

  it("should sign again after a 401 with a newer token stored meanwhile, without exchanging", async () => {
    const live = await account(EXCHANGE)
    await set(live.id, { secret: { client_id: newSecret(), client_secret: newSecret() } })
    const [refused, newer] = [newSecret(), newSecret()]
    const send = vi.fn<Fetch>(async (url, init) => {
      if (url.endsWith("/token")) return new Response(JSON.stringify({ access_token: refused, expires_in: 3600 }))
      if (new Headers(init.headers).get("authorization") !== `Bearer ${refused}`) return new Response(JSON.stringify({ scopes: ["a"] }))
      // Un autre appel range un jeton neuf pendant que celui-ci se fait refuser le sien.
      await fx.admin`update platform.accounts set token_ciphertext = ${encryptToken(live.id, newer)}, token_obtained_at = now() where id = ${live.id}`
      return new Response("{}", { status: 401 })
    })
    vi.stubGlobal("fetch", send)
    await call(`${EXCHANGE}.get_company`, live.label)
    expect([exchanges(send), authorizations(send)]).toEqual([1, [`Bearer ${refused}`, `Bearer ${newer}`]])
  })

  it("should cut a token endpoint that does not answer at the short delay of an exchange, give its lock and its place back, and exchange again after", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const live = await account(SLOW)
    await set(live.id, { secret: { client_id: newSecret(), client_secret: newSecret(), refresh_token: newSecret() } })
    // Le point de jeton ne répond jamais : seul le délai de la demande (son signal) la coupe, mesuré de l'envoi à la
    // coupure ; sous le délai des fonctions du connecteur (30 s), il tiendrait 30 s.
    const cuts: number[] = []
    const mute = vi.fn<Fetch>((_url, init) => {
      const sent = Date.now()
      return new Promise<Response>((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => {
          cuts.push(Date.now() - sent)
          reject(init.signal?.reason)
        }),
      )
    })
    vi.stubGlobal("fetch", mute)
    const refused = await refusal(call(`${SLOW}.get_company`, live.label))
    expect([refused.code, refused.message, refused.details]).toEqual(["upstream_error", "Crm did not answer within 12 s. Retry later.", { reason: "timeout" }])
    expect([mute.mock.calls.length, cuts.length, cuts[0] >= TOKEN_EXCHANGE_TIMEOUT_MS - 50, cuts[0] < 30_000]).toEqual([1, 1, true, true])
    expect([await advisoryLocks(fx.admin, TOKEN_EXCHANGE_LOCK, live.id), exchangePlaces()]).toEqual([{ held: 0, waiting: 0 }, { taken: 0, waiting: 0 }])
    const send = answering(async () => ({ access_token: newSecret(), expires_in: 3600 }))
    await call(`${SLOW}.get_company`, live.label)
    expect(exchanges(send)).toBe(1)
  }, 60_000)

  it("should hold a third exchange at the same time, on a third account, before it takes a connection, then serve it", async () => {
    const accounts = [await account(REFRESH), await account(REFRESH), await account(REFRESH)]
    for (const live of accounts) await set(live.id, { secret: { client_id: newSecret(), client_secret: newSecret(), refresh_token: newSecret() } })
    const answer = deferred()
    let asked = 0
    const send = answering(async () => {
      asked++
      await answer.promise
      return { access_token: newSecret(), expires_in: 3600 }
    })
    const [first, second] = accounts.slice(0, 2).map((live) => call(`${REFRESH}.get_company`, live.label))
    await vi.waitFor(() => expect(asked).toBe(2), { timeout: 10_000 })
    const third = call(`${REFRESH}.get_company`, accounts[2].label)
    let locks: { held: number; waiting: number }[]
    try {
      await vi.waitFor(() => expect(exchangePlaces()).toEqual({ taken: EXCHANGES_AT_ONCE, waiting: 1 }), { timeout: 10_000 })
      // Le troisième attend sa place en mémoire : ni transaction ouverte, ni verrou de son compte.
      locks = await Promise.all(accounts.map((live) => advisoryLocks(fx.admin, TOKEN_EXCHANGE_LOCK, live.id)))
    } finally {
      answer.resolve()
      await Promise.allSettled([first, second, third])
    }
    await Promise.all([first, second, third])
    expect([locks.map((lock) => lock.held), exchanges(send), exchangePlaces()]).toEqual([[1, 1, 0], 3, { taken: 0, waiting: 0 }])
  })
})
