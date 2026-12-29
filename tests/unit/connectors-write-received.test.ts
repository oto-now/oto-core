// @vitest-environment node
// Une écriture que le tiers a reçue sans la confirmer (connecteurs et comptes, § Écriture sans réponse) : par le chemin
// réel d'une fonction décrite, sur un `fetch` simulé, un contrôle `expect` en échec, un 408 et une ligne d'erreur sous un
// 200, pour une écriture et pour une lecture ; et les lignes qui prouvent que rien n'a été fait.
import { afterEach, describe, expect, it, vi } from "vitest"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { describedConnector, memoryMark, memoryTokens } from "../factories/described-connector"

const DOUBT = "The action MAY have been carried out. Do not call again before checking (read what this function writes); if it is there, it is done."
const line = (code: string, message: string, more: object = {}) => ({ status: 200, body: { path: "error", equals: [code] }, code, message, retryable: false, ...more })

/** Le connecteur de test, ses erreurs sous un 200, et le même contrôle `expect` sur une écriture et sur une lecture. */
function connector(): ConnectorView {
  const base = describedConnector()
  const checked = {
    refusals: [
      { code: "id_missing", when: "the response carries no id", message: "Crm returned no id." },
      { code: "name_locked", when: 200, body: { path: "error", equals: ["name_locked"] }, message: "This name is locked." },
    ],
    expect: [{ kind: "non_empty" as const, refusal: "id_missing", path: "id" }],
  }
  return {
    ...base,
    errors: [
      line("key_refused", "Crm refused the key.", { marksAccount: "credential_rejected" }),
      line("no_credits", "Crm credits are spent.", { marksAccount: "quota_exhausted" }),
      line("invalid_request", "Crm rejected the request as invalid."),
      line("contact_archived", "This contact is archived."),
      line("task_failed", "Crm could not complete the task: retry it.", { retryable: true }),
      ...base.errors,
    ],
    functions: base.functions.map((fn) => (/(rename_contact|get_company)$/.test(fn.name) ? { ...fn, ...checked } : fn)),
  }
}

/** Le refus de la fonction (code, message, détails) sur cette réponse du tiers, et le nombre de requêtes parties. */
async function refused(name: string, args: Record<string, unknown>, body: unknown, status: number) {
  vi.spyOn(console, "error").mockImplementation(() => {})
  registerConnectors([connector()])
  const send = vi.fn<Fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }))
  vi.stubGlobal("fetch", send)
  const credential = { fields: { api_key: "key_test" }, settings: {}, tokens: memoryTokens(), mark: memoryMark() }
  const context = { db: {}, identity: {}, credential, account: { id: "account-1" }, origin: "https://acme.example.test" } as unknown as FunctionContext
  const error = await findFunction(catalogFunctions(), name)?.run(context, args as never).then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  expect(send).toHaveBeenCalledTimes(1)
  return [error.code, error.message, error.details]
}

const write = (body: unknown, status = 200) => refused("crm.rename_contact", { contact_id: "c-1", name: "Ada" }, body, status)
const read = (body: unknown, status = 200) => refused("crm.get_company", {}, body, status)

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("a write received and not confirmed", () => {
  it("should say it may be done when the answer fails its check, a read staying not found", async () => {
    expect(await write({ ok: true })).toEqual(["upstream_error", `Crm returned no id. (id_missing) ${DOUBT}`, { refusal: "id_missing", may_be_done: true }])
    expect(await read({ ok: true })).toEqual(["not_found", "Crm returned no id. (id_missing)", { refusal: "id_missing" }])
  })

  it("should say it may be done under a 408, a read keeping its message", async () => {
    expect(await write({}, 408)).toEqual(["upstream_error", `Crm failed (HTTP 408): ${DOUBT.replace("The", "the")}`, { may_be_done: true }])
    expect(await read({}, 408)).toEqual(["upstream_error", "Crm answered with an unexpected status (408). Retry later.", undefined])
  })

  it("should say it may be done on an error under a 200, keeping its message, a read unchanged", async () => {
    const error = { error: "contact_archived" }
    expect(await write(error)).toEqual(["upstream_error", `This contact is archived. (contact_archived) ${DOUBT}`, { refusal: "contact_archived", may_be_done: true }])
    expect(await read(error)).toEqual(["upstream_error", "This contact is archived. (contact_archived)", { refusal: "contact_archived" }])
  })

  it("should never pass on an invitation to retry, a read keeping it", async () => {
    const error = { error: "task_failed" }
    expect(await write(error)).toEqual(["upstream_error", `Crm failed (HTTP 200, task_failed): ${DOUBT.replace("The", "the")}`, { refusal: "task_failed", may_be_done: true }])
    expect(await read(error)).toEqual(["upstream_error", "Crm could not complete the task: retry it. (task_failed)", { refusal: "task_failed" }])
  })
})

describe("a write refused under a 200", () => {
  it.each([
    ["key_refused", "credential_rejected"],
    ["no_credits", "quota_exhausted"],
    ["invalid_request", "upstream_error"],
    ["name_locked", "upstream_error"],
  ])("%s: no doubt", async (error, code) => {
    const [served, message, details] = await write({ error })
    expect([served, details]).toEqual([code, { refusal: error }])
    expect(message).not.toContain("MAY")
  })
})
