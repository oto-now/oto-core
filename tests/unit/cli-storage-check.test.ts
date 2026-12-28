// @vitest-environment node
// `oto-platform storage check` : l'usage, puis ce que la commande juge des réponses d'un stockage simulé (règle CORS vue
// d'un navigateur, usage unique d'une adresse d'envoi), l'objet d'essai supprimé dans tous les cas, et rien d'une adresse
// signée ni d'une clé dans ses messages.
import { spawnSync } from "child_process"
import path from "path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { storageCheckCommand } from "../../packages/plateforme/cli/storage-check.mjs"

const bin = path.resolve(__dirname, "../../packages/plateforme/cli/bin.mjs")
const ORIGIN = "https://app.exemple.test"
const ENV = {
  PLATFORM_STORAGE_ENDPOINT: "https://stockage.exemple.test",
  PLATFORM_STORAGE_BUCKET: "essai",
  PLATFORM_STORAGE_REGION: "fr-par",
  PLATFORM_STORAGE_ACCESS_KEY_ID: "cle-essai",
  PLATFORM_STORAGE_SECRET_ACCESS_KEY: "valeur-essai",
}

/** Un stockage : les en-têtes admis par sa règle CORS, et s'il tient l'écriture conditionnelle. */
function bucket(rule: { headers: string; once: boolean }) {
  const objects = new Set<string>()
  const removed: string[] = []
  vi.stubGlobal("fetch", async (input: string | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const key = new URL(request.url).pathname
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 200, headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-methods": "PUT, GET", "access-control-allow-headers": rule.headers } })
    }
    if (request.method === "DELETE") {
      objects.delete(key)
      removed.push(key)
      return new Response(null, { status: 204 })
    }
    if (rule.once && objects.has(key)) return new Response(null, { status: 412 })
    objects.add(key)
    return new Response(null, { status: 200 })
  })
  return { objects, removed }
}

async function check(env: Record<string, string> = ENV) {
  const printed: string[] = []
  const errors: string[] = []
  const code = await storageCheckCommand({ origins: [ORIGIN], env, print: (line) => printed.push(line), printError: (line) => errors.push(line) })
  return { code, printed, errors: errors.join("\n") }
}

describe("oto-platform storage check", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("should ask for the address of the application, without a path (code 2)", () => {
    const statuses = [[], ["--origin", "https://app.exemple.test/n"], ["--origin", "app"]].map((args) => spawnSync(process.execPath, [bin, "storage", "check", ...args], { encoding: "utf8" }).status)
    expect(statuses).toEqual([2, 2, 2])
  })

  it("should pass when the browser may send both headers and a second upload is refused, and leave nothing behind", async () => {
    const { objects, removed } = bucket({ headers: "Content-Type, If-None-Match", once: true })
    const run = await check()
    expect({ code: run.code, lines: run.printed.length, errors: run.errors, left: objects.size, removed: removed.length }).toEqual({ code: 0, lines: 2, errors: "", left: 0, removed: 1 })
  })

  it("should name the header the rule lacks and give the rule to set", async () => {
    bucket({ headers: "content-type", once: true })
    const run = await check()
    expect(run.code).toBe(1)
    expect(run.errors).toContain("en-tête non admis : if-none-match")
    expect(run.errors).toContain('"AllowedHeaders":["content-type","if-none-match"]')
  })

  it("should fail when the storage takes a second upload, the trial object removed, no key nor signature in its messages", async () => {
    const { objects } = bucket({ headers: "*", once: false })
    const run = await check()
    expect({ code: run.code, left: objects.size }).toEqual({ code: 1, left: 0 })
    expect(run.errors).toContain("HTTP 200, 412 attendu")
    expect(run.errors).not.toMatch(/X-Amz|cle-essai|valeur-essai/)
  })

  it("should fail without the five variables, and when the storage cannot be reached", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("fetch failed")
    })
    const [unset, unreachable] = [await check({}), await check()]
    expect([unset.code, unreachable.code]).toEqual([1, 1])
    expect(unset.errors).toContain("PLATFORM_STORAGE_ENDPOINT")
    expect(unreachable.errors).toContain("stockage injoignable")
  })
})
