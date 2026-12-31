// @vitest-environment node
// Un réglage lu auprès du service avec la clé (`readFrom`, connecteurs et comptes, § Réglage lu avec la clé), sans base ni
// réseau : le transport gardé est simulé. Les cas communs avec la lib
// (`@otomata_tech/connectors/setting-read-cases`) ; les pannes et la redirection ; les déclarations refusées ; ce que
// l'écran reçoit et envoie.
import { afterEach, describe, expect, it, vi } from "vitest"
import { settingReadCases } from "@otomata_tech/connectors/setting-read-cases"
import { chargeDeLaSaisie, saisieDeDepart } from "../../packages/plateforme/ui/admin/connecteurs/champs-du-compte"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { requestedAccess } from "../../packages/plateforme/server/connectors/accesses"
import { connectorForms } from "../../packages/plateforme/server/connectors/account-secret"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorSetting, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { readSetting, readSettingOf } from "../../packages/plateforme/server/connectors/setting-read"
import { isPlatformError } from "../../packages/plateforme/server/errors"
import { describedConnector } from "../factories/described-connector"

const wire = vi.hoisted(() => ({ fetch: null as unknown as Fetch }))
vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()),
  guardedFetch: (): Fetch => (input, init) => wire.fetch(input, init),
}))

const NAME = "setting_read"
const { credential, request, answers } = settingReadCases
const setting = settingReadCases.setting as Extract<ConnectorSetting, { type: "text" }>
const KEY = credential.api_key

function connector(changes: Partial<ConnectorView> = {}): ConnectorView {
  return {
    ...describedConnector(NAME),
    credential: [{ name: "api_key", label: "API key", secret: true }],
    auth: { kind: "bearer", token: "api_key" },
    settings: [setting],
    ...changes,
  } as ConnectorView
}

function declared() {
  registerConnectors([connector()])
  const found = declaredConnector(NAME)
  if (!found) throw new Error("the test connector is not declared")
  return requestedAccess(found, undefined)
}

/** L'issue d'une lecture : la valeur, ou le code du refus, sa raison et son texte. */
async function outcome(fetcher: Fetch) {
  wire.fetch = vi.fn(fetcher)
  const access = declared()
  const reading = readSettingOf(access.definition)
  if (!reading) throw new Error("no setting to read")
  try {
    return { value: await readSetting(access, reading, credential) }
  } catch (error) {
    if (!isPlatformError(error)) throw error
    return { code: error.code, reason: error.details?.reason, text: `${error.message} ${JSON.stringify(error.details)}` }
  }
}

const REASONS = { key_refused: "setting_key_refused", service_unavailable: "setting_unavailable", setting_unreadable: "setting_unreadable" } as const

const refusedDeclaration = (changes: Partial<ConnectorView>): string => {
  try {
    registerConnectors([connector(changes)])
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return "accepted"
}

const withRead = (readFrom: unknown): Partial<ConnectorView> => ({ settings: [{ ...setting, readFrom } as ConnectorSetting] })

afterEach(() => {
  registerConnectors([])
  vi.restoreAllMocks()
})

describe("a setting read with the key", () => {
  it("should send the key once, to the declared address, following no redirect", async () => {
    await outcome(async () => Response.json({ active: true, company: { id: "c-1" } }))
    const calls = vi.mocked(wire.fetch).mock.calls
    expect(calls).toHaveLength(1)
    const [url, init] = calls[0]
    expect([url, init.method, init.redirect, JSON.parse(String(init.body))]).toEqual([request.url, request.method, "error", request.body])
    expect(Object.fromEntries(new Headers(init.headers))).toEqual({ accept: "application/json", ...request.headers })
  })

  it.each(answers.map((one) => [one.name, one] as const))("should give what the common case says: %s", async (_name, one) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const got = await outcome(async () => Response.json(one.answer, { status: one.status }))
    expect(got.value).toBe(one.value)
    expect(got.reason).toBe(one.refusal && REASONS[one.refusal])
    expect(vi.mocked(wire.fetch)).toHaveBeenCalledTimes(1)
    expect(`${got.text} ${JSON.stringify(logged.mock.calls)}`).not.toMatch(new RegExp(`${KEY}|c-1`))
  })

  it("should refuse a redirect, an answer too large or out of JSON, and a service out of reach, without the key in the log", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const results = [
      await outcome(async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example.com" } })),
      await outcome(async () => new Response(JSON.stringify({ active: true, company: { id: "c-1" }, more: "x".repeat(70_000) }))),
      await outcome(async () => new Response("<html>")),
      await outcome(async () => Promise.reject(new Error(`connection lost with ${KEY}`))),
      await outcome(async () => Promise.reject(new DOMException("too late", "TimeoutError"))),
    ]
    expect(results.map((one) => one.reason)).toEqual(["setting_unreadable", "setting_unreadable", "setting_unreadable", "unreachable", "timeout"])
    expect(JSON.stringify([results, logged.mock.calls])).not.toContain(KEY)
  })
})

describe("the declaration of a setting read with the key", () => {
  const read = { method: "POST", url: "https://login.example.com/introspect", path: "company.id" }

  it.each([
    ["a key sent in the query", { auth: { kind: "api_key", in: "query", name: "key", key: "api_key" } } as Partial<ConnectorView>, "setting_read_auth"],
    ["a body with a GET", withRead({ ...read, method: "GET", body: { token: "api_key" } }), "setting_read_body"],
    ["a body with an unknown field", withRead({ ...read, body: { token: "password" } }), "setting_read_body"],
    ["an address with a placeholder", withRead({ ...read, url: "https://{region}.example.com/me" }), "url must be"],
    ["an address without TLS", withRead({ ...read, url: "http://login.example.com/me" }), "url must be"],
    ["a condition on a list", withRead({ ...read, require: { active: [true] } }), "require must"],
    ["an unknown key of the read", withRead({ ...read, headers: {} }), "does not take headers"],
    ["an unknown key of the setting", { settings: [{ ...setting, read_from: read } as ConnectorSetting] }, "does not take read_from"],
    ["two settings read", { settings: [setting, { ...setting, name: "other_id" }] }, "setting_read_twice"],
  ])("should refuse %s", (_name, changes, message) => {
    expect(refusedDeclaration(changes)).toContain(message)
  })
})

describe("the form of a setting read with the key", () => {
  it("should show the setting without saying where it is read, and never send it", () => {
    declared()
    const [form] = connectorForms(NAME, declaredConnector(NAME))
    expect(form.settings).toEqual([{ name: "company_id", label: "Company ID", type: "text", pattern: setting.pattern, read: true }])
    const entry = { ...saisieDeDepart(form), secret: { api_key: "k" }, settings: { company_id: "typed" } }
    expect(chargeDeLaSaisie(entry, form)).toEqual({ secret: { api_key: "k" } })
  })
})
