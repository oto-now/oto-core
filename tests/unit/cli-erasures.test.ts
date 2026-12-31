// @vitest-environment node
// `oto-platform erasures` sans base : l'usage, et le stockage de la liste face à un bucket HTTP factice (dépôt signé,
// versions d'un jour page par page, lecture d'une version, refus dit par son statut sans clé ni adresse signée). Ce que la
// base inscrit et ce que `replay` refait se jouent sur une vraie base (`tests/integration/effacements-{inscrits,refaits}.test.ts`).
import { spawnSync } from "child_process"
import { randomBytes } from "crypto"
import { createServer, type Server } from "http"
import type { AddressInfo } from "net"
import path from "path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { seal } from "../../packages/plateforme/cli/erasures-seal.mjs"
import { erasureKey, erasuresStore } from "../../packages/plateforme/cli/erasures-store.mjs"

const bin = path.resolve(__dirname, "../../packages/plateforme/cli/bin.mjs")
const ERASURE = seal({ id: "0b8f3c1e-52a4-4f0e-9d53-1c2f6a7b8c9d", kind: "org", subject: { id: "6f1d2c3b-4a59-4687-9786-a5b4c3d2e1f0" }, at: "2026-12-28T23:30:00.123456-02:00" }, "2c8f3c1e-52a4-4f0e-9d53-1c2f6a7b8c9d", randomBytes(32).toString("hex"))

describe("oto-platform erasures", () => {
  const objects = new Map<string, string>()
  /** Les versions que le bucket rend, une par page. */
  const listed: { tag: "Version" | "DeleteMarker"; key: string; version: string }[] = []
  let server: Server
  let refusing = false
  let env: Record<string, string>

  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = new URL(request.url ?? "", "http://bucket.invalid")
      const key = url.pathname.replace("/effacements", "").slice(1)
      let body = ""
      request.on("data", (chunk) => (body += chunk))
      request.on("end", () => {
        if (refusing || !request.headers.authorization?.startsWith("AWS4-HMAC-SHA256")) return response.writeHead(403).end("<Error/>")
        if (request.method === "PUT") return objects.set(key, body), response.writeHead(200).end()
        if (key) return response.writeHead(200).end(`${key} ${url.searchParams.get("versionId")}`)
        // La suite tient à la clé et à la version, comme chez S3 : deux versions d'une clé sur deux pages.
        const seen = listed.findIndex((one) => one.key === url.searchParams.get("key-marker") && one.version === url.searchParams.get("version-id-marker"))
        const one = url.searchParams.has("versions") && url.searchParams.get("prefix") === "erasures/2026-12-29/" ? listed[seen + 1] : undefined
        const next = one && seen + 2 < listed.length ? `<NextKeyMarker>${one.key}</NextKeyMarker><NextVersionIdMarker>${one.version}</NextVersionIdMarker>` : ""
        const entry = one ? `<${one.tag}><Key>${one.key}</Key><VersionId>${one.version}</VersionId><LastModified>2026-12-29T01:30:01.000Z</LastModified></${one.tag}>` : ""
        response.writeHead(200).end(`<ListVersionsResult>${next}${entry}</ListVersionsResult>`)
      })
    })
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready))
    env = {
      PLATFORM_ERASURES_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
      PLATFORM_ERASURES_BUCKET: "effacements",
      PLATFORM_ERASURES_REGION: "fr-par",
      PLATFORM_ERASURES_ACCESS_KEY_ID: `AK${randomBytes(4).toString("hex")}`,
      PLATFORM_ERASURES_SECRET_ACCESS_KEY: randomBytes(16).toString("hex"),
    }
  })
  afterAll(() => void server.close())

  it("should store an erasure under its UTC day", async () => {
    await erasuresStore(env).put(ERASURE)
    const key = `erasures/2026-12-29/${ERASURE.id}.json`
    expect(erasureKey(ERASURE)).toBe(key)
    expect(JSON.parse(objects.get(key) ?? "")).toEqual(ERASURE)
  })

  it("should list every version of a day, however many pages, and read the one asked for", async () => {
    const store = erasuresStore(env)
    listed.push({ tag: "Version", key: "erasures/2026-12-29/a.json", version: "v2" }, { tag: "DeleteMarker", key: "erasures/2026-12-29/a.json", version: "v1" }, { tag: "Version", key: "erasures/2026-12-29/b.json", version: "v3" })
    const found = await store.versions("2026-12-29")
    expect(found).toEqual(listed.map(({ tag, key, version }) => ({ key, version, modified: "2026-12-29T01:30:01.000Z", deleted: tag === "DeleteMarker" })))
    expect(await store.versions("2026-12-28")).toEqual([])
    expect(await store.read(found[2])).toBe("erasures/2026-12-29/b.json v3")
  })

  it("should say a refusal by its status, with neither key nor signed address", async () => {
    refusing = true
    const failed = await erasuresStore(env).put(ERASURE).catch((error: Error) => error.message)
    refusing = false
    expect(failed).toBe("storage PUT answered HTTP 403")
  })

  it("should ask for the day, the loss, the fingerprint read, and the address of the database (code 2)", () => {
    const cli = (args: string[]) => {
      const result = spawnSync(process.execPath, [bin, "erasures", ...args], { encoding: "utf8", env: { ...process.env, PLATFORM_ADMIN_DATABASE_URL: undefined } })
      return [result.status, result.stderr.split("\n")[0]]
    }
    const window = ["replay", "--since", "2026-12-28", "--until", "2026-12-28T08:00Z"]
    expect([cli(["replay", "--since", "2026-12-28"]), cli([...window, "--yes", "--by", "a@example.invalid"]), cli(["send"]), cli(["send", "--since", "2026-12-28"])]).toEqual([
      [2, "oto-platform : « erasures replay » attend --since <AAAA-MM-JJ> et --until <instant de la perte>"],
      [2, "oto-platform : « erasures replay --yes » attend --by <email> et --expect <empreinte>"],
      [2, "oto-platform : « erasures send » : adresse de la base absente : PLATFORM_ADMIN_DATABASE_URL dans l'environnement, ou --db-url <url> sans mot de passe"],
      [2, "oto-platform : option « --since » inconnue de « erasures send »"],
    ])
  }, 60_000)
})
