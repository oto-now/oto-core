// @vitest-environment node
// Un réglage du compte envoyé en query (`request.querySettings`, connecteurs et comptes, § Comptes à plusieurs champs et
// réglages), sur un `fetch` simulé, sans base. Les cas communs avec la lib (`connectors/_cases/query_settings.yaml`),
// copiés (`tests/factories/query-settings-cases.ts`) : chaque cas par le chemin réel d'appel d'une fonction décrite, les
// réglages lus comme `liveCredential` les lit (`accountSettings`), chaque appel dont un réglage est refusé, rien d'envoyé,
// et chaque fonction refusée contre `registerConnectors`, avec le code de la règle 34 de la fabrique.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition, ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { accountSettings, type AccountSettings } from "../../packages/plateforme/server/connectors/settings"
import { memoryTokens } from "../factories/described-connector"
import { connector, listPosts, querySettingCases, querySettingRefusals, querySettingRefusedFunctions, querySettingUnsentCalls } from "../factories/query-settings-cases"

const BASE = "https://api.example.test/v1"
const TOKEN = ["token", "token_test"]

/** Le `fetch` simulé : l'adresse de chaque requête gardée, les réponses rendues dans l'ordre. */
function vendor(answers: readonly unknown[]): { sent: URL[]; fetcher: ReturnType<typeof vi.fn<Fetch>> } {
  const sent: URL[] = []
  const left = [...answers]
  const fetcher = vi.fn<Fetch>(async (input) => {
    sent.push(new URL(String(input)))
    if (left.length === 0) throw new Error("one request too many")
    return new Response(JSON.stringify(left.shift()), { status: 200, headers: { "content-type": "application/json" } })
  })
  vi.stubGlobal("fetch", fetcher)
  return { sent, fetcher }
}

/** Le nom sous lequel `call` sert une fonction : `<connecteur>_act.<fonction>` pour une fonction qui engage. */
const served = (fn: ConnectorFunctionDefinition): string => (fn.act ? fn.name.replace(/^query_settings_cases\./, "query_settings_cases_act.") : fn.name)

/** Appelle une fonction déclarée, ses arguments contrôlés, avec les réglages donnés tels quels au moteur. */
async function run(fn: ConnectorFunctionDefinition, input: Record<string, unknown>, settings: AccountSettings): Promise<void> {
  const found = findFunction(catalogFunctions(), served(fn))
  if (!found) throw new Error(`${fn.name} is not declared`)
  const checked = checkArguments(found.schema, structuredClone(input))
  if (!checked.success) throw new Error("the case input is refused by the schema")
  const credential = { fields: { api_token: "token_test" }, settings, tokens: memoryTokens() }
  await found.run({ db: {}, identity: {}, credential, account: { id: "account-1" } } as unknown as FunctionContext, checked.data as never)
}

/** Le message du refus de `registerConnectors`, ou `"declared"`. */
function refusedWith(definition: ConnectorDefinition): string {
  try {
    registerConnectors([definition])
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "declared"
}

/** Le connecteur des cas réduit à `list_posts`, dont la requête change. */
const withRequest = (change: object): ConnectorDefinition => ({ ...connector, functions: [{ ...listPosts, request: { ...listPosts.request, ...change } }] })

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
})

describe("the shared query-settings cases", () => {
  beforeEach(() => {
    registerConnectors([connector])
  })

  it.each(querySettingCases.map((one) => [one.name, one] as const))("%s", async (_name, one) => {
    const read = accountSettings(connector, one.settings)
    if (!("settings" in read)) throw new Error(`setting ${read.problem.label} ${read.problem.reason}`)
    const { sent } = vendor(one.answers)
    await run(one.function, one.input, read.settings)
    expect(sent.map((url) => ({ path: `${url.origin}${url.pathname}`, query: [...url.searchParams] }))).toEqual(
      one.requests.map((request) => ({ path: `${BASE}${request.path}`, query: [...request.query, TOKEN] })),
    )
  })

  it.each(querySettingUnsentCalls.map((one) => [one.name, one] as const))("%s: the account is refused, its setting named", (_name, one) => {
    const read = accountSettings(connector, one.settings)
    expect("problem" in read && read.problem.label).toBe(connector.settings?.find((setting) => setting.name === one.setting)?.label)
  })

  it.each([
    ["absent", {}, "is not set"],
    ["outside its characters", { account_id: "1&zone=us", region: "eu" }, "may only hold letters"],
  ])("should send nothing when the engine itself is given a setting %s", async (_name, settings, reason) => {
    const { fetcher } = vendor([])
    await expect(run(listPosts, {}, settings as AccountSettings)).rejects.toMatchObject({ code: "not_enabled", message: expect.stringContaining(reason) })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.todo("should play the cases of @otomata_tech/connectors/query-settings-cases, shared with the Python lib, once the connectors pin brings them")
})

describe("the shared refused query settings (registerConnectors)", () => {
  it("should name the three refusals of rule 34, each with a refused function", () => {
    expect([...querySettingRefusals]).toEqual(["query_setting_undeclared", "query_setting_url", "query_setting_twice"])
    expect(new Set(querySettingRefusedFunctions.map((one) => one.refusal))).toEqual(new Set(querySettingRefusals))
  })

  it.each(querySettingRefusedFunctions.map((one) => [one.name, one] as const))("%s", (_name, one) => {
    const message = refusedWith({ ...connector, settings: [...(connector.settings ?? []), ...one.settings], functions: [one.function] })
    expect(message).toMatch(new RegExp(`^${one.function.name}: request\\.querySettings .* \\(${one.refusal}\\)\\.$`))
  })

  it.each([
    ["an empty map", {}],
    ["a text", "account_id"],
  ])("should refuse %s", (_name, querySettings) => {
    expect(refusedWith(withRequest({ querySettings }))).toContain("must map at least one query parameter to a setting")
  })

  it("should refuse a request key it does not know, as an older package refuses this one", () => {
    expect(refusedWith(withRequest({ querySetting: { accountId: "account_id" } }))).toContain("unknown request key querySetting")
  })
})
