// @vitest-environment node
// La borne du tas du worker des lecteurs sous l'option de l'hôte (`lecture-des-fichiers.md` § Le lecteur du tableur) : un
// serveur lancé avec `NODE_OPTIONS=--max-old-space-size=768` la donne à tout isolat, `resourceLimits` ou non. L'option ne
// se lit qu'au démarrage de Node : le lecteur, assemblé par Vite, court dans un vrai processus lancé avec elle.
import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { build } from "vite"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { hostOldSpaceMb } from "../../packages/plateforme/server/files/readers/worker/heap-limit"
import { BUDGET, xlsxBytes } from "../helpers/xlsx"

const SPAWN_TIMEOUT = 120_000

/** Le tas entier au plus : 256 Mo d'ancienne génération, et ce que V8 y ajoute pour la jeune (moins de 100 Mo). */
const HEAP_MAX_MB = 356

/**
 * Le serveur d'essai : le tas qu'un worker de l'hôte reçoit avant, celui de deux workers de lecture lancés ensemble, puis
 * celui d'un worker de l'hôte lancé après eux ; un worker qui alloue sans borne ; une vraie lecture.
 */
const SERVER = `
const { Worker } = require("node:worker_threads")
const { readFileSync } = require("node:fs")
const { readXlsx } = require("./reader.cjs")
const limit = 'require("node:v8").getHeapStatistics().heap_size_limit / 1048576'
const own = () => new Promise((resolve) => new Worker('require("node:worker_threads").parentPort.postMessage(' + limit + ')', { eval: true }).once("message", resolve))
const bytes = new Uint8Array(readFileSync(__dirname + "/budget.xlsx"))
const read = (source) => readXlsx({ name: "budget.xlsx", bytes, signal: new AbortController().signal }, source)
const telling = 'const { parentPort } = require("node:worker_threads"); parentPort.on("message", ({ id }) => parentPort.postMessage({ id, result: { title: ' + limit + ' } }))'
const hungry = 'const kept = []; require("node:worker_threads").parentPort.on("message", () => { for (;;) kept.push(new Array(1000).fill(Math.random())) })'
// Les workers ne retiennent pas le processus : un serveur a sa boucle.
const alive = setInterval(() => {}, 1000)
void (async () => {
  const before = await own()
  const readers = (await Promise.all([read(telling), read(telling)])).map((one) => one.title)
  const after = await own()
  const starved = await read(hungry)
  const { title } = await read()
  console.log(JSON.stringify({ before, readers, after, starved, title }))
  clearInterval(alive)
})()
`

describe("the heap of a reader worker under --max-old-space-size", () => {
  let dir = ""

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lecteur-memoire-"))
    const root = path.resolve(__dirname, "../../packages/plateforme")
    await build({
      root,
      configFile: false,
      logLevel: "error",
      ssr: { noExternal: true, target: "node" },
      build: { ssr: path.join(root, "server/files/readers/xlsx.ts"), outDir: dir, emptyOutDir: false, minify: false, rollupOptions: { output: { format: "cjs", entryFileNames: "reader.cjs" } } },
    })
    writeFileSync(path.join(dir, "budget.xlsx"), xlsxBytes(BUDGET))
    writeFileSync(path.join(dir, "server.cjs"), SERVER)
  }, SPAWN_TIMEOUT)

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it(
    "should stay the one of the reader, two launches at once included, and give the option of the host back to its own workers",
    async () => {
      const { stdout } = await promisify(execFile)(process.execPath, [path.join(dir, "server.cjs")], { env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=768" } })
      const { before, readers, after, starved, title } = JSON.parse(stdout) as { before: number; readers: number[]; after: number; starved: unknown; title: string }
      expect(before).toBeGreaterThanOrEqual(768)
      expect([readers.length, readers.filter((limit) => limit > HEAP_MAX_MB)]).toEqual([2, []])
      expect(after).toBe(before)
      expect(starved).toEqual({ status: "too_large", detail: "reading it needs more than 256 MB of memory" })
      expect(title).toBe("Budget 2026")
    },
    SPAWN_TIMEOUT,
  )

  it("should read the option as Node does: both spellings, the last one, none when absent", () => {
    const cases = [["--max-old-space-size=768"], ["--enable-source-maps", "--max_old_space_size=512"], ["--max-old-space-size=768", "--max-old-space-size=300"], ["--max-semi-space-size=64"], []]
    expect(cases.map((options) => hostOldSpaceMb(options))).toEqual([768, 512, 300, null, null])
  })
})
