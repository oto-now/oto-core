// @vitest-environment node
// L'issue inconnue d'une écriture (connecteurs et comptes, § Moteur des connecteurs décrits) : par le chemin réel d'une
// fonction décrite, sur un `fetch` simulé, ce que lit l'assistant quand la réponse du tiers se perd, pour une écriture et
// pour une lecture ; et les pannes qui ne laissent aucun doute (4xx, 429, connexion refusée, échange de jeton).
import { afterEach, describe, expect, it, vi } from "vitest"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { requestJson, type ConnectorApi, type Fetch } from "../../packages/plateforme/server/connectors/http"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { checkContent } from "../../packages/plateforme/server/files/content"
import { hostProblems } from "../../packages/plateforme/server/host-api/problem-json"
import { describedConnector, fileConnector, markingConnector, memoryMark, memoryTokens } from "../factories/described-connector"

const transit = vi.hoisted(() => ({ fails: false, checks: false }))

vi.mock("../../packages/plateforme/server/files/transit", () => ({
  expireTransitFile: async () => undefined,
  storeTransitFile: async (_db: unknown, _identity: unknown, file: { name: string; bytes: Uint8Array }) => {
    if (transit.checks) checkContent(file.name, file.bytes)
    throw new PlatformError("internal", "File storage unreachable. Retry later.")
  },
}))

vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => ({}),
}))

vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()),
  guardedFetch: (): Fetch => async () => {
    if (transit.fails) throw networkError("ECONNREFUSED")
    return new Response(null, { status: 403 })
  },
}))

const CHECK = "action MAY have been carried out. Do not call again before checking (read what this function writes); if it is there, it is done."
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "retry-after": "0" } })
const timeout = () => Object.assign(new Error("timed out"), { name: "TimeoutError" })
/** Une panne telle que la lève `fetch` : le code du réseau est dans la cause. */
const networkError = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) })
/** Une réponse 2xx dont le corps se coupe à la lecture. */
const cutBody = () => new Response(new ReadableStream({ pull: (stream) => stream.error(networkError("ECONNRESET")) }), { status: 200 })

type Answer = () => Response | Error
type Seen = [code: string, message: string, details: unknown]

/** Le refus de la fonction sur la réponse du tiers, et le nombre de requêtes parties. */
async function refused(name: string, args: Record<string, unknown>, answer: (url: string) => Response | Error): Promise<{ seen: Seen; sent: number }> {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const send = vi.fn<Fetch>(async (url) => {
    const given = answer(url)
    if (given instanceof Error) throw given
    return given
  })
  vi.stubGlobal("fetch", send)
  const fn = findFunction(catalogFunctions(), name)
  if (!fn) throw new Error(`${name} is not declared`)
  const credential = { fields: { api_key: "key_test", client_id: "id", client_secret: "secret" }, settings: {}, tokens: memoryTokens(), mark: memoryMark() }
  const context = { db: {}, identity: {}, credential, account: { id: "account-1" }, origin: "https://acme.example.test" } as unknown as FunctionContext
  const error = await fn.run(context, args as never).then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return { seen: [error.code, error.message, error.details], sent: send.mock.calls.length }
}

const write = (answer: Answer) => refused("crm.rename_contact", { contact_id: "c-1", name: "Ada" }, answer)
const read = (answer: Answer) => refused("crm.get_company", {}, answer)

afterEach(() => {
  registerConnectors([])
  transit.fails = false
  transit.checks = false
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("a write whose answer is lost", () => {
  const unavailable: Seen = ["upstream_error", "Crm is temporarily unavailable: retry later. (upstream_unavailable)", { refusal: "upstream_unavailable" }]
  const cases: [string, Answer, Seen, Seen][] = [
    ["a timeout", timeout, ["upstream_error", `Crm did not answer within 5 s: the ${CHECK}`, { reason: "timeout", may_be_done: true }], ["upstream_error", "Crm did not answer within 5 s. Retry later.", { reason: "timeout" }]],
    ["a connection cut", () => networkError("ECONNRESET"), ["upstream_error", `Crm did not answer (connection lost): the ${CHECK}`, { reason: "unreachable", may_be_done: true }], ["upstream_error", "Crm could not be reached. Retry later.", { reason: "unreachable" }]],
    ["a body cut", cutBody, ["upstream_error", `Crm did not answer (connection lost): the ${CHECK}`, { reason: "unreachable", may_be_done: true }], ["upstream_error", "Crm could not be reached. Retry later.", { reason: "unreachable" }]],
    ["a 500", () => json({}, 500), ["upstream_error", `Crm failed (HTTP 500, upstream_unavailable): the ${CHECK}`, { refusal: "upstream_unavailable", may_be_done: true }], unavailable],
    ["a 502", () => json({}, 502), ["upstream_error", `Crm failed (HTTP 502, upstream_unavailable): the ${CHECK}`, { refusal: "upstream_unavailable", may_be_done: true }], unavailable],
    ["a 504 out of the table", () => json({}, 504), ["upstream_error", `Crm failed (HTTP 504): the ${CHECK}`, { may_be_done: true }], ["upstream_error", "Crm answered with an unexpected status (504). Retry later.", undefined]],
    ["an unreadable answer", () => new Response("<html>"), ["upstream_error", `Crm sent an unreadable answer: the ${CHECK}`, { may_be_done: true }], ["upstream_error", "Crm sent an unreadable answer. Retry later.", undefined]],
    ["an answer too large", () => new Response(new Uint8Array(4 * 1024 * 1024 + 1)), ["upstream_error", `Crm sent an answer too large to read: the ${CHECK}`, { may_be_done: true }], ["upstream_error", "Crm sent an answer too large to read. Narrow the request.", undefined]],
  ]

  it.each(cases)("%s: a write says it may be done and is sent once, a read keeps its message", async (_name, answer, written, unchanged) => {
    registerConnectors([describedConnector()])
    expect(await write(answer)).toEqual({ seen: written, sent: 1 })
    expect(await read(answer)).toEqual({ seen: unchanged, sent: 1 })
  })

  it("should say it of a sensitive function too", async () => {
    registerConnectors([describedConnector()])
    const { seen } = await refused("crm_act.post_entry", { label: "Fees", lines: [{ debit: "1" }, { credit: "1" }] }, timeout)
    expect(seen[1]).toBe(`Crm did not answer within 5 s: the ${CHECK}`)
  })

  it("should add it to a 5xx that a host explains, not to its 4xx, nor to a read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const api: ConnectorApi = { label: "Hote", baseUrl: "https://hote.example.test", timeoutMs: 1_000, errors: [], problems: hostProblems("Hote") }
    const said = async (status: number, writes: boolean) => {
      const answer = new Response(JSON.stringify({ detail: "Numbering is locked." }), { status, headers: { "content-type": "application/problem+json" } })
      return requestJson(writes ? { ...api, writes } : api, { method: "POST", path: "/x", headers: {}, pacingKey: "a" }, async () => answer).catch((error: PlatformError) => error.message)
    }
    expect([await said(500, true), await said(409, true), await said(500, false)]).toEqual([`Numbering is locked. The ${CHECK}`, "Numbering is locked.", "Numbering is locked."])
  })
})

describe("a write certainly not done", () => {
  it.each<[string, Answer, Seen, number]>([
    ["a 400", () => json({}, 400), ["invalid_arguments", "Crm rejected the request as invalid. (invalid_request)", { refusal: "invalid_request" }], 1],
    ["a 409 out of the table", () => json({}, 409), ["upstream_error", "Crm answered with an unexpected status (409). Retry later.", undefined], 1],
    ["a 429, sent again twice", () => json({}, 429), ["rate_limited", "Crm request rate exceeded: retry later. (rate_limited)", { refusal: "rate_limited" }], 3],
    ["a refused connection", () => networkError("ECONNREFUSED"), ["upstream_error", "Crm could not be reached. Retry later.", { reason: "unreachable" }], 1],
    ["an unknown host", () => networkError("ENOTFOUND"), ["upstream_error", "Crm could not be reached. Retry later.", { reason: "unreachable" }], 1],
  ])("%s: no doubt", async (_name, answer, seen, sent) => {
    registerConnectors([describedConnector()])
    expect(await write(answer)).toEqual({ seen, sent })
  })

  it("should keep a refusal the function declares, and an entry that marks the account, even under a 5xx", async () => {
    const base = describedConnector()
    const declared = base.functions.map((fn) => (fn.name === "crm.rename_contact" ? { ...fn, refusals: [{ code: "name_locked", when: 500, message: "This name is locked." }] } : fn))
    registerConnectors([{ ...base, functions: declared }])
    expect((await write(() => json({}, 500))).seen).toEqual(["upstream_error", "This name is locked. (name_locked)", { refusal: "name_locked" }])
    const marking = markingConnector()
    registerConnectors([{ ...marking, errors: [{ status: 503, code: "no_credits", message: "Crm credits are spent.", retryable: false, marksAccount: "quota_exhausted" }] }])
    const [code, message, details] = (await write(() => json({}, 503))).seen
    expect([code, message.includes("MAY"), (details as { may_be_done?: true }).may_be_done]).toEqual(["quota_exhausted", false, undefined])
  })

  it.each<[string, Answer]>([
    ["a timeout", timeout],
    ["a cut", () => networkError("ECONNRESET")],
    ["a 503", () => json({}, 503)],
    ["an unreadable answer", () => new Response("<html>")],
  ])("should not doubt the write when the token exchange before it fails: %s", async (_name, answer) => {
    const auth = { kind: "oauth2_client_credentials", tokenUrl: "https://login.crm.example.test/token", tokenRequest: "form", clientAuth: "body", clientId: "client_id", clientSecret: "client_secret" } as ConnectorView["auth"]
    const credential = [{ name: "client_id", label: "Client ID", secret: false }, { name: "client_secret", label: "Client secret", secret: true }]
    registerConnectors([{ ...describedConnector(), credential, auth }])
    const urls: string[] = []
    const { seen } = await refused("crm.rename_contact", { contact_id: "c-1", name: "Ada" }, (url) => {
      urls.push(url)
      return answer()
    })
    expect(urls).toEqual(["https://login.crm.example.test/token"])
    expect(seen[0]).toBe("upstream_error")
    expect(seen[1]).toContain("Retry later.")
    expect(JSON.stringify(seen)).not.toMatch(/MAY|may_be_done/)
  })
})

describe("a write that returns a file", () => {
  /** Le connecteur des fichiers rendus, ses deux fonctions de l'essai déclarées en écriture. */
  const writing = (): ConnectorView => {
    const base = fileConnector()
    return { ...base, functions: base.functions.map((fn) => (/get_(call_recording|export)$/.test(fn.name) ? { ...fn, class: "write" as const } : fn)) }
  }
  const recording = () => refused("crm.get_call_recording", { call_id: 7 }, () => json({ call: { recording: "https://files.example.test/7.mp3" } }))

  it("should never say to call again when the download fails, even on a refused connection", async () => {
    registerConnectors([writing()])
    expect((await recording()).seen[1]).toBe(`crm.get_call_recording: Crm refused the download (HTTP 403); the link may have expired. Nothing was kept. The ${CHECK}`)
    transit.fails = true
    expect((await recording()).seen).toEqual(["upstream_error", `crm.get_call_recording: Crm cut the download short. Nothing was kept. The ${CHECK}`, { refusal: "file_download_refused", may_be_done: true }])
    registerConnectors([fileConnector()])
    expect((await recording()).seen[1]).toBe("crm.get_call_recording: Crm cut the download short; call crm.get_call_recording again. Nothing was kept.")
  })

  it("should say it once when the content is not of the type of its extension, and a read never", async () => {
    transit.checks = true
    const wrong = () => refused("crm.get_export", { export_id: 7 }, () => json({ export: { data: Buffer.from("%PDF-1.7\n").toString("base64"), filename: "a.csv" } }))
    registerConnectors([writing()])
    const { seen } = await wrong()
    expect(seen).toEqual(["upstream_error", `crm.get_export: Crm sent a file (a.csv) whose content is not of the type of its extension. Nothing was kept. The ${CHECK}`, { refusal: "file_type_refused", may_be_done: true }])
    expect(seen[1].match(/MAY have been carried out/g)).toHaveLength(1)
    registerConnectors([fileConnector()])
    expect((await wrong()).seen[1]).not.toContain("MAY")
  })

  it("should say it when the file could not be kept, instead of an internal error to retry", async () => {
    registerConnectors([writing()])
    const { seen } = await refused("crm.get_export", { export_id: 7 }, () => json({ export: { data: "YQ==", filename: "a.csv" } }))
    expect(seen).toEqual(["upstream_error", `crm.get_export: Crm gave the file, which could not be kept: the ${CHECK}`, { may_be_done: true }])
  })
})
