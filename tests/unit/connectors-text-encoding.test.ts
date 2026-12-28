// @vitest-environment node
// L'encodage de repli d'un texte rendu en fichier (`fallbackEncoding`, `text-encoding.ts`) : les cas communs aux deux moteurs
// (`tests/cases/text-encoding.json`), la déclaration, puis l'appel par son chemin réel sur un `fetch` simulé, sans base. Le texte
// gardé se relit par le lecteur du paquet.
import { randomUUID } from "crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorFunctionDefinition, ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { asUtf8 } from "../../packages/plateforme/server/connectors/text-encoding"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { decodeUtf8 } from "../../packages/plateforme/server/files/readers/text"
import cases from "../cases/text-encoding.json"
import { fileConnector, memoryMark } from "../factories/described-connector"

const { kept } = vi.hoisted(() => ({ kept: [] as Uint8Array[] }))
vi.mock("../../packages/plateforme/server/files/transit", () => ({
  expireTransitFile: async () => undefined,
  storeTransitFile: async (_db: unknown, _identity: unknown, file: { name: string; bytes: Uint8Array }) => {
    kept.push(file.bytes)
    return { id: "6f0c2b9e-1d4a-4c3e-9b7f-2a8e5d1c0f34", name: file.name, mime: "text/plain", size: file.bytes.byteLength, expiresAt: "2026-10-22T09:12:34.567+00:00" }
  },
}))
vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => ({}),
}))

const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"))
const REFUSAL = { code: "no_document", when: 200, message: "No document.", body: { text: "ERROR" } }

function textConnector(file: object = {}, refusals: object[] = [REFUSAL]): ConnectorView {
  const base = fileConnector("crm")
  const functions = base.functions.map((fn) =>
    fn.name === "crm.download_recording"
      ? ({ ...fn, refusals, output: { file: { from: "body", types: { txt: ["text/plain"] }, name: { template: "text-{recording_id}.txt" }, maxBytes: 4096, fallbackEncoding: "windows-1252", ...file } } } as unknown as ConnectorFunctionDefinition)
      : fn,
  )
  return { ...base, functions }
}

function declaration(connector: ConnectorView): string {
  try {
    registerConnectors([connector])
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "declared"
}

/** Le refus de l'appel dont la réponse est `body`, ou `null` si un fichier est gardé. */
async function call(connector: ConnectorView, body: Uint8Array): Promise<PlatformError | null> {
  expect(declaration(connector)).toBe("declared")
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array(body), { status: 200, headers: { "content-type": "text/plain" } }))
  const fn = findFunction(catalogFunctions(), "crm.download_recording")
  const checked = fn && checkArguments(fn.schema, { recording_id: 7 })
  if (!fn || !checked?.success) throw new Error("the function is not declared as expected")
  const fields = Object.fromEntries(connector.credential.map(({ name }) => [name, "x"]))
  // Le contexte d'un appel, réduit à ce que lit une fonction décrite.
  const context = { db: {}, identity: {}, credential: { fields, settings: {}, mark: memoryMark() }, account: { id: randomUUID() }, origin: "https://acme.example.test" } as unknown as FunctionContext
  return Promise.resolve(fn.run(context, checked.data as never)).then(
    () => null,
    (error: unknown) => {
      if (error instanceof PlatformError) return error
      throw error
    },
  )
}

beforeEach(() => {
  kept.length = 0
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the cases shared by the two engines", () => {
  it.each(cases.cases)("text: $name", ({ given, maxBytes, kept: expected }) => {
    const text = asUtf8(bytes(given), maxBytes)
    expect(text && Buffer.from(text).toString("hex")).toBe(expected)
  })

  it.each(cases.cases.filter(({ given }) => given !== ""))("call: $name", async ({ given, maxBytes, kept: expected }) => {
    const refused = await call(textConnector({ maxBytes }), bytes(given))
    expect([refused?.details?.refusal, kept.map((file) => Buffer.from(file).toString("hex"))]).toEqual(expected === null ? ["file_too_large", []] : [undefined, [expected]])
  })
})

describe("a text in Windows-1252", () => {
  const siege = Uint8Array.from([0x53, 0x69, 0xe8, 0x67, 0x65])

  it("should be read by the reader of the package once converted, and stay unreadable without the fallback", async () => {
    await call(textConnector(), siege)
    await call(textConnector({ fallbackEncoding: undefined }), siege)
    expect(kept.map(decodeUtf8)).toEqual(["Siège", null])
  })

  it.each<[string, number[]]>([["a null byte", [0x53, 0, 0xe8]], ["a UTF-16 mark", [0xff, 0xfe, 0x53, 0, 0xe8, 0]]])("should keep the refusal of the reader for %s", async (_name, given) => {
    await call(textConnector(), Uint8Array.from(given))
    expect(kept.map(decodeUtf8)).toEqual([null])
  })

  it("should hold the size limit on what is received too", async () => {
    expect([(await call(textConnector({ maxBytes: 4 }), siege))?.details?.refusal, kept]).toEqual(["file_too_large", []])
  })

  it("should judge a whole-body refusal on the bytes received, before the conversion", async () => {
    expect([(await call(textConnector(), new TextEncoder().encode("ERROR\n")))?.details?.refusal, kept]).toEqual(["no_document", []])
    // Au bord, l'espace insécable de Windows-1252 n'est pas un blanc ASCII : le corps n'est pas le mot seul.
    expect([await call(textConnector(), Uint8Array.from([0xa0, ...Buffer.from("ERROR")])), kept.map(decodeUtf8)]).toEqual([null, ["\u00a0ERROR"]])
  })
})

describe("the declaration of a fallback encoding", () => {
  it.each<[string, object]>([
    ["txt", {}],
    ["csv and md", { types: { csv: ["text/csv"], md: ["text/markdown"] }, name: { template: "a-{recording_id}.md" } }],
  ])("should admit %s", (_name, file) => {
    expect(declaration(textConnector(file))).toBe("declared")
  })

  it.each<[string, object, string]>([
    ["another encoding", { fallbackEncoding: "iso-8859-15" }, "must be windows-1252"],
    ["null", { fallbackEncoding: null }, "must be windows-1252"],
    ["the text of a JSON answer", { from: "text" }, "is for body only"],
    ["a downloaded address", { from: "url", path: "url" }, "is for body only"],
    ["a text beside a PDF", { types: { txt: ["text/plain"], pdf: ["application/pdf"] } }, "for text only (txt, csv, md), not pdf"],
    ["a JSON file", { types: { json: ["application/json"] }, name: { template: "a-{recording_id}.json" } }, "not json"],
  ])("should refuse %s", (_name, file, said) => {
    expect(declaration(textConnector(file, []))).toContain(said)
  })
})
