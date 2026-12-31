// @vitest-environment node
// Une écriture d'un vrai connecteur dont la réponse est retenue par sa liste blanche (`output.keep`) : le tiers a pu
// encaisser, valider ou créer, et l'assistant doit le lire. Description Nextmotion de la bibliothèque, sur un `fetch` simulé, sans base.
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { nextmotion } from "@otomata_tech/connectors"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { actName, catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { memoryTokens } from "../factories/described-connector"

/** La réponse du tiers après l'action, dont le patient a changé de nom : rien de ce qu'elle porte ne doit sortir. */
const ANSWER = { data: { id: "i-1", customer: { id: "p-1", last_name: "Exemple" } } }

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  registerConnectors([nextmotion.connector])
})

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([nextmotion.validateInvoice, nextmotion.payInvoice, nextmotion.createCreditNote].map((one) => [one.name, one] as const))(
  "should say that %s may have been carried out when its answer is withheld",
  async (name, described) => {
    const fetched = vi.fn<Fetch>(async () => new Response(JSON.stringify(ANSWER), { status: 200, headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetched)
    const fn = findFunction(catalogFunctions(), actName(name) ?? name)
    if (!fn) throw new Error(`${name} is not declared`)
    const checked = checkArguments(fn.schema, described.examples[0].input)
    if (!checked.success) throw new Error("invalid test arguments")
    const credential = { fields: { api_key: "key_test" }, settings: {}, tokens: memoryTokens() }
    const context = { db: {}, identity: {}, credential, account: { id: "account-1" } } as unknown as FunctionContext
    const error: unknown = await fn.run(context, checked.data as never).then(
      () => null,
      (reason: unknown) => reason,
    )

    expect(fetched).toHaveBeenCalledTimes(1)
    if (!(error instanceof PlatformError)) throw new Error("the answer was not withheld")
    expect(error.message).toContain("(keep_path_missing): the action MAY have been carried out. Do not call again before checking")
    expect(error.details).toEqual({ may_be_done: true })
    expect(error.message).not.toMatch(/Exemple|p-1/)
  },
)
