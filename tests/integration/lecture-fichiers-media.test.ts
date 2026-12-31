// @vitest-environment node
// Une image ou un PDF rendu à l'assistant, et l'original sur `raw` (`lecture-des-fichiers.md` § Une image ou un PDF,
// § L'original par `raw`), sur une vraie base, par la porte MCP (`InMemoryTransport`, `connectDeps`) : une image
// matricielle en contenu `image`, un PDF en ressource intégrée à l'adresse stable du fichier ; au-delà de 3 Mo, ou sur
// `raw` d'un binaire, une URL signée de 5 minutes en téléchargement, sans que le serveur lise l'objet ; le source d'un
// format texte sur `raw`, un `svg` compris, jamais rendu ; `raw` exclusif de `section` et de `cursor` ; un type sans
// lecteur refusé avec `raw` proposé ; le contenu retenu par l'hôte et la pseudonymisation refusent les octets ; l'URL
// n'entre pas au journal ; une image part sous le type de son contenu, tout autre
// désaccord avec l'extension vient en URL. Le bucket est
// l'adaptateur en mémoire, à la place de `fileStore()` et de `fetch` : aucun service extérieur. Suite portable.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { resolveIdentity, type Identity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import { registerDataPolicy } from "../../packages/plateforme/server/data-policy"
import { memoryFileStore, type MemoryFileStore } from "../../packages/plateforme/server/files/memory"
import { completeFileUpload, requestFileUpload } from "../../packages/plateforme/server/files/service"
import { MEDIA_FILE_MAX_BYTES } from "../../packages/plateforme/server/nodes/read-file-media"
import { registerSensitiveEntities } from "../../packages/plateforme/server/pseudonym/declaration"
import { forgetDictionaries } from "../../packages/plateforme/server/pseudonym/service"
import { connectDeps } from "../helpers/mcp"
import { hex } from "../helpers/plateforme"
import { privateFolderPending, privateFolderSuite } from "../helpers/pending-migrations"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const storage = vi.hoisted(() => ({ store: null as MemoryFileStore | null }))

vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => storage.store,
}))

const privatePending = await privateFolderPending()

const NETWORK_TIMEOUT = 60_000
const SETUP_TIMEOUT = 180_000
const SUITE = "file media on a real database (an image, a PDF, and the original by raw)"

const bytesOf = (text: string) => new TextEncoder().encode(text)
const base64Of = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")

/** Un PNG d'un pixel (en-tête et `IEND`) : seuls ses octets comptent, le serveur ne le décode pas. */
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64"))
const PDF = bytesOf("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n")

describe.skipIf(!sqlConfigured || privatePending)(privateFolderSuite(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, privatePending), { timeout: NETWORK_TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let memory: MemoryFileStore
  let claire: { db: PlatformDb; identity: Identity }
  /** Les lectures d'objet (`GET`) faites par le serveur, comptées par le `fetch` du bucket. */
  let reads: number

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    const user = o.people.claire
    const db = fx.as(user)
    claire = { db, identity: await resolveIdentity(db, o.host, { userId: user.id, email: user.email }) }
    memory = memoryFileStore()
    storage.store = memory
  }, SETUP_TIMEOUT)

  afterEach(() => {
    registerDataPolicy(null)
    registerSensitiveEntities(null)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  /** Le bucket en `fetch`, qui compte les lectures d'objet. */
  function stubFetch(): void {
    reads = 0
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET") reads += 1
      return memory.fetch(input, init)
    })
  }

  async function session() {
    const journal: Parameters<typeof connectDeps>[0]["journal"] = []
    const mcp = await connectDeps({ db: claire.db, org: claire.identity.org, caller: { kind: "member", identity: claire.identity }, userAgent: `media-${hex(4)}`, journal, activeConnectors: () => Promise.resolve(new Set<string>()), adoptedConnectors: () => Promise.resolve(new Set<string>()), origin: `https://${o.host}` })
    const { code } = await mcp.openContext("Regarde la photo du chantier")
    return { call: (tool: string, args: Record<string, unknown>) => mcp.call(tool, { ctx: code, ...args }), journal }
  }

  /** Une page créée par `write`, publiée, sous `ventes` (Claire y écrit), et ses fichiers déposés comme l'écran le fait. */
  async function pageWith(mcp: Awaited<ReturnType<typeof session>>, files: Record<string, Uint8Array>): Promise<{ path: string; ids: Record<string, string> }> {
    const path = `ventes/media_${hex(3)}`
    const created = await mcp.call("write", { path, title: `Page ${path}`, summary: "Page de test.", ops: [{ op: "add_section", section: "Pièces", text: "Intro." }] })
    expect(created.isError, created.text).toBe(false)
    const ids: Record<string, string> = {}
    for (const [name, bytes] of Object.entries(files)) {
      const requested = await requestFileUpload(claire.db, claire.identity, { node: path, name, mime: "", size: bytes.byteLength })
      const sent = await memory.fetch(requested.data.upload.url, { method: "PUT", headers: requested.data.upload.headers, body: bytes })
      expect(sent.status).toBe(200)
      await completeFileUpload(claire.db, claire.identity, requested.data.id)
      ids[name] = requested.data.id
    }
    return { path, ids }
  }

  /** Ce que l'URL signée fixe : type, disposition, durée restante en secondes. */
  function signed(url: string): { type: string | null; disposition: string | null; seconds: number } {
    const query = new URL(url).searchParams
    return { type: query.get("response-content-type"), disposition: query.get("response-content-disposition"), seconds: Math.round((Number(query.get("expires")) - Date.now()) / 1000) }
  }

  it("should show an image and a PDF under 3 MB, and give a download link beyond, read on the size before any download", async () => {
    stubFetch()
    const mcp = await session()
    const big = new Uint8Array(MEDIA_FILE_MAX_BYTES + 1).fill(7)
    big.set([0xff, 0xd8, 0xff])
    const { path, ids } = await pageWith(mcp, { "photo.png": PNG, "devis.pdf": PDF, "grand.jpg": big })

    reads = 0
    const image = await mcp.call("read", { path, file: ids["photo.png"] })
    const pdf = await mcp.call("read", { file: ids["devis.pdf"] })
    const readsShown = reads
    reads = 0
    const large = await mcp.call("read", { path, file: ids["grand.jpg"] })

    expect([image.isError, image.text]).toEqual([false, `photo.png (${PNG.byteLength} bytes, image/png)`])
    expect(image.result.content).toEqual([{ type: "text", text: image.text }, { type: "image", data: base64Of(PNG), mimeType: "image/png" }])
    expect(image.result.structuredContent).toMatchObject({ path, file: { id: ids["photo.png"], name: "photo.png", size: PNG.byteLength, type: "png" } })
    expect(JSON.stringify(image.result.structuredContent)).not.toContain(base64Of(PNG))
    expect([pdf.isError, pdf.text]).toEqual([false, `devis.pdf (${PDF.byteLength} bytes, application/pdf): the document is attached to this result; if it does not show, read it again with "raw": true for a download link.`])
    expect((pdf.result.content as unknown[])[1]).toEqual({ type: "resource", resource: { uri: `https://${o.host}/f/${ids["devis.pdf"]}`, mimeType: "application/pdf", blob: base64Of(PDF) } })
    expect(readsShown).toBe(2)
    // Au-delà du plafond : l'URL, sans lecture de l'objet.
    const data = large.result.structuredContent as { url: string; url_expires_at: string }
    expect([large.isError, reads, (large.result.content as unknown[]).length]).toEqual([false, 0, 1])
    expect(large.text).toContain("It is over 3 MB, too large to show here.")
    expect(large.text).toContain(`[Download grand.jpg](${data.url}): the link expires in 5 minutes (${data.url_expires_at}); follow it with a tool that fetches URLs.`)
    expect(signed(data.url)).toMatchObject({ type: "image/jpeg", disposition: "attachment; filename*=UTF-8''grand.jpg" })
    expect(Math.abs(signed(data.url).seconds - 300)).toBeLessThanOrEqual(5)
    // Le journal ne garde aucun résultat : ni les octets montrés (texte, `content`), ni l'URL ou son échéance, qui sortent
    // aussi en `structuredContent`.
    const logged = JSON.stringify(mcp.journal)
    for (const leaked of [base64Of(PNG), base64Of(PDF), data.url, data.url_expires_at]) expect(logged).not.toContain(leaked)
    expect(mcp.journal.filter((entry) => entry.tool?.endsWith("_read")).every((entry) => !("result" in entry) && !("structured_content" in entry))).toBe(true)
  })

  it("should show an image under the type it holds whatever its name, and give any other mismatch as a download link that says so, none of its bytes in the result", async () => {
    stubFetch()
    const mcp = await session()
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...bytesOf("JFIF")])
    const own: Record<string, Uint8Array> = {
      "a.png": PNG,
      "a.jpg": jpeg,
      "a.jpeg": jpeg,
      "a87.gif": bytesOf("GIF87a fin"),
      "a89.gif": bytesOf("GIF89a fin"),
      "a.webp": bytesOf("RIFF1234WEBPVP8 "),
      "a.pdf": PDF,
      // Des octets avant l'en-tête : un PDF que le dépôt admet.
      "precede.pdf": bytesOf("\r\n%PDF-1.4"),
    }
    const names = Object.keys(own)
    // Des noms qui mentent, que le contrôle du dépôt admet : une image part sous son vrai type.
    const renamed: Record<string, [Uint8Array, string]> = { "renomme.png": [jpeg, "image/jpeg"], "image.pdf": [Uint8Array.from([...PNG, ...PDF]), "image/png"] }
    // Une page qui cite `%PDF-`, admise au dépôt sous un nom de PDF : elle ne se montre pas.
    const quoting = bytesOf("<!doctype html><p>%PDF-1.7</p>")
    const { path, ids } = await pageWith(mcp, { ...own, ...Object.fromEntries(Object.entries(renamed).map(([name, [bytes]]) => [name, bytes])), "page.pdf": quoting, "document.png": PNG })
    const read = (name: string) => mcp.call("read", { path, file: ids[name] })
    const shown = async (name: string) => (await read(name)).result.content as { data?: string; mimeType?: string; resource?: { blob: string } }[]

    for (const name of names) {
      const [, media] = await shown(name)
      expect(media?.data ?? media?.resource?.blob, name).toBe(base64Of(own[name]))
    }
    for (const [name, [bytes, mime]] of Object.entries(renamed)) {
      expect((await shown(name))[1], name).toEqual({ type: "image", data: base64Of(bytes), mimeType: mime })
    }

    // Des objets que le contrôle du dépôt n'a pas vus (déposés avant lui) : une page HTML sous chaque extension, un PDF sous un nom d'image.
    const html = bytesOf("<!doctype html><title>Page</title>")
    const replace = (name: string, bytes: Uint8Array) => {
      for (const [key, object] of memory.objects) if (key.includes(ids[name])) memory.objects.set(key, { ...object, bytes })
    }
    for (const name of names) replace(name, html)
    replace("document.png", PDF)
    for (const [name, bytes] of [...names.map((name) => [name, html] as const), ["page.pdf", quoting] as const, ["document.png", PDF] as const]) {
      const { isError, text, result } = await read(name)
      const { url } = result.structuredContent as { url: string }
      expect([isError, (result.content as { type: string }[]).map((part) => part.type)], name).toEqual([false, ["text"]])
      expect(text, name).toContain(`Its content does not match its .${name.split(".")[1]} extension, so it is not shown here.`)
      expect(text, name).toContain(`[Download ${name}](${url})`)
      expect(signed(url).disposition, name).toBe(`attachment; filename*=UTF-8''${name}`)
      expect(JSON.stringify(result), name).not.toContain(base64Of(bytes))
      expect(JSON.stringify(result), name).not.toContain("<!doctype")
    }
  })

  it("should serve the original on raw: a download link for a binary, the source of a text format (svg included, never shown), and keep the URL out of the journal", async () => {
    stubFetch()
    const mcp = await session()
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    const { path, ids } = await pageWith(mcp, { "devis.pdf": PDF, "logo.svg": bytesOf(svg), "ventes.csv": bytesOf("client;montant\nValbrune;1200") })

    reads = 0
    const link = await mcp.call("read", { path, file: ids["devis.pdf"], raw: true })
    const readsLink = reads
    const source = await mcp.call("read", { path, file: ids["logo.svg"], raw: true })
    const csv = await mcp.call("read", { path, file: ids["ventes.csv"], raw: true })
    const svgShown = await mcp.call("read", { path, file: ids["logo.svg"] })

    const url = (link.result.structuredContent as { url: string }).url
    expect([link.isError, readsLink, signed(url).type, signed(url).disposition]).toEqual([false, 0, "application/pdf", "attachment; filename*=UTF-8''devis.pdf"])
    expect(link.text).toContain(`[Download devis.pdf](${url})`)
    expect([source.isError, source.text, (source.result.content as unknown[]).length]).toEqual([false, `logo.svg (${bytesOf(svg).byteLength} bytes, image/svg+xml) — source\n\n\`\`\`xml\n${svg}\n\`\`\``, 1])
    expect([csv.isError, csv.text]).toEqual([false, "ventes.csv (28 bytes, text/csv) — source\n\n```csv\nclient;montant\nValbrune;1200\n```"])
    expect(svgShown.isError).toBe(true)
    expect(svgShown.text).toContain('Read it again with "raw": true')
    // La ligne de journal de l'appel `raw` : ni ses arguments, ni sa cible, ni rien d'autre ne porte l'URL.
    const line = mcp.journal.find((entry) => JSON.stringify(entry.args ?? {}).includes('"raw":true') && JSON.stringify(entry.args ?? {}).includes(ids["devis.pdf"]))
    expect(line?.target).toBe(path)
    expect(JSON.stringify(line)).not.toContain("memory.invalid")
    expect(JSON.stringify(mcp.journal)).not.toContain(url)
    expect(JSON.stringify(mcp.journal)).not.toContain((link.result.structuredContent as { url_expires_at: string }).url_expires_at)
  })

  it("should refuse raw with section or cursor or without file, and a type without reader with raw offered", async () => {
    stubFetch()
    const mcp = await session()
    const { path, ids } = await pageWith(mcp, { "contrat.docx": bytesOf("PK\x03\x04 fake docx"), "notes.md": bytesOf("# Notes\n\nTexte.") })

    const withSection = await mcp.call("read", { path, file: ids["notes.md"], raw: true, section: "Notes" })
    const withCursor = await mcp.call("read", { path, file: ids["notes.md"], raw: true, cursor: "abc" })
    const withoutFile = await mcp.call("read", { path, raw: true })
    const docx = await mcp.call("read", { path, file: ids["contrat.docx"] })

    const exclusive = "raw goes with file alone: it serves the original of the file, without section or cursor."
    expect([withSection.isError, withSection.text, withCursor.isError, withCursor.text, withoutFile.isError, withoutFile.text]).toEqual([true, exclusive, true, exclusive, true, exclusive])
    expect(docx.isError).toBe(true)
    expect(docx.text).toMatch(/^contrat\.docx is a docx file; only .* files are read as text, and png, jpeg, gif, webp and pdf files are shown\. Read it again with "raw": true for its source or a download link\.$/u)
  })

  it("should refuse the image, the PDF and raw when the host withholds file contents, and the bytes under pseudonymization while a text source still passes", async () => {
    stubFetch()
    const mcp = await session()
    const { path, ids } = await pageWith(mcp, { "photo.png": PNG, "devis.pdf": PDF, "notes.md": bytesOf("# Notes\n\nAppeler Camille Dupré.") })

    registerDataPolicy({ fileContents: "metadata" })
    reads = 0
    const withheld = await Promise.all([
      mcp.call("read", { path, file: ids["photo.png"] }),
      mcp.call("read", { path, file: ids["devis.pdf"] }),
      mcp.call("read", { path, file: ids["devis.pdf"], raw: true }),
    ])
    expect(withheld.map((refused) => [refused.isError, refused.text.startsWith("The contents of files are not served to assistants")])).toEqual([[true, true], [true, true], [true, true]])
    expect(reads).toBe(0)
    registerDataPolicy(null)

    vi.stubEnv("PLATFORM_PSEUDONYM_KEY", Buffer.alloc(32, 7).toString("base64"))
    const camille = { id: "c-1", values: { firstNames: "Camille", lastName: "Dupré" } }
    registerSensitiveEntities([{ kind: "client", list: async () => [camille], read: async (_org, id) => (id === camille.id ? camille.values : null) }])
    forgetDictionaries()
    const gated = await session()
    reads = 0
    const refused = await Promise.all([
      gated.call("read", { path, file: ids["photo.png"] }),
      gated.call("read", { path, file: ids["devis.pdf"] }),
      gated.call("read", { path, file: ids["devis.pdf"], raw: true }),
    ])
    const readsRefused = reads
    const source = await gated.call("read", { path, file: ids["notes.md"], raw: true })

    for (const [index, name] of ["photo.png", "devis.pdf", "devis.pdf"].entries()) {
      expect([refused[index].isError, refused[index].text]).toEqual([
        true,
        `${name} is not served to assistants while pseudonymization is on: its bytes cannot be pseudonymized (images, PDF, download links). Ask the user to open the file.`,
      ])
    }
    expect(readsRefused).toBe(0)
    expect([source.isError, source.text.includes("Appeler "), source.text.includes("Camille")]).toEqual([false, true, false])
  })
})
