// @vitest-environment node
// Les pannes du stockage et d'une route de fichier au log serveur (`lecture-des-fichiers.md` § Bornes), sans base : un code
// d'une liste fermée, jamais le message de l'erreur ni l'adresse signée qu'il peut citer.
import { afterEach, describe, expect, it, vi } from "vitest"
import { publicFileHtmlResponse } from "../../packages/plateforme/api/files-html"
import type { FileStore } from "../../packages/plateforme/server/files/store"
import { purgeExpiredExports } from "../../packages/plateforme/server/transfer/files"
import { nodeExportTree } from "../../packages/plateforme/server/transfer/functions"
import { loggedText } from "../helpers/logs"

const faults = vi.hoisted(() => ({ store: null as unknown, html: null as unknown }))

vi.mock("../../packages/plateforme/server/files/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/service")>()),
  requireStore: () => faults.store,
}))
vi.mock("../../packages/plateforme/server/files/html", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/html")>()),
  publicFileHtml: () => Promise.reject(faults.html),
}))
vi.mock("../../packages/plateforme/server/transfer/collect", () => ({
  collectTree: async () => ({ pivot: { roots: [{ name: "sav" }], nodes: [], files: [] }, report: { orphans: [], skipped: [], files: [] } }),
}))

afterEach(() => vi.restoreAllMocks())

const leaking = () => new Error("fetch failed: https://bucket.test/Paie%20de%20Camille.xlsx?X-Amz-Signature=abc")
const refused = () => Object.assign(leaking(), { status: 503 })

describe("a storage failure in the server log", () => {
  it("should be a code for the purge of the expired exports, the export of a tree and the route of an HTML file", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const store = { list: () => Promise.reject(leaking()), put: () => Promise.reject(refused()) } as unknown as FileStore
    faults.store = store
    faults.html = leaking()
    await purgeExpiredExports(store, "org-1")
    await expect(Promise.resolve(nodeExportTree.run({ identity: { org: { id: "org-1" } }, db: {}, origin: undefined } as never, { paths: ["sav"] } as never))).rejects.toMatchObject({ code: "conflict" })
    const answer = await publicFileHtmlResponse(new Request("https://demo.oto.test/x"), "demo.oto.test", "jeton", "f-1")
    expect([answer.status, await answer.text()]).toEqual([500, "internal: Internal error."])
    expect(loggedText(errors).split("\n")).toEqual([
      "[platform] node.export_tree: purge of expired exports failed failed",
      "[platform] node.export_tree: purge of expired exports failed failed",
      "[platform] node.export_tree: storage put failed http_503",
      "[platform] files html: unexpected error failed",
    ])
  })
})
