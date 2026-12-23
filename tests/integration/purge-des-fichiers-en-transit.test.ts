// @vitest-environment node
// La purge périodique des fichiers en transit sur une vraie base (fichiers et stockage, § Fichier en transit) :
// `oto-platform transit purge`, lancée par la tâche planifiée de l'hôte, retire les fichiers en transit échus de toute
// organisation, même sans activité depuis, ligne puis objet, laisse la trace d'un fichier `ready` échu, ne touche ni à
// un fichier qui n'est pas encore échu ni à un fichier joint à une page, et retire les traces passé leurs 30 jours. Toute
// ligne supprimée, par elle, par une requête ou en cascade, met son objet en file (`file_removals`) : un objet que le
// stockage refuse est nommé, code 1, et repris à la passe suivante ; sans stockage configuré, rien n'est purgé. La base
// est le sujet ; le bucket est l'adaptateur en mémoire. La purge vaut pour toute la base : les assertions portent sur
// les lignes de cette suite, jamais sur un total ; l'objet d'une autre suite est absent du bucket de celle-ci, donc
// supprimé, et ne pèse pas sur le code de sortie. Suite portable : le job `bare-postgres` la joue.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { resolveIdentity } from "@otomata_tech/oto_platform/server"
import { transitPurgeCommand } from "../../packages/plateforme/cli/transit-purge.mjs"
import { memoryFileStore, type MemoryFileStore } from "../../packages/plateforme/server/files/memory"
import { expireTransitFile } from "../../packages/plateforme/server/files/transit"
import { loggedText } from "../helpers/logs"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const storage = vi.hoisted(() => ({ store: null as MemoryFileStore | null }))

vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => storage.store,
}))

const SETUP_TIMEOUT = 180_000
const SUITE = "periodic purge of transit files on a real database"

type Run = { code: number; printed: string[]; errors: string[] }

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg

  beforeAll(async () => {
    fx = createSqlFixtures()
    o = await fx.buildReferenceOrg()
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  /** Un fichier de l'organisation, son objet dans le bucket ; en transit (sans nœud) échu depuis une heure si `expired`. */
  async function seedFile(store: MemoryFileStore, file: { transit: boolean; expired?: boolean; status?: "ready" | "pending" }): Promise<string> {
    const { admin } = fx
    const [row] = await admin<{ id: string }[]>`
      insert into platform.files (org_id, node_id, name, mime, size, status, created_by, expires_at)
      values (${o.org.id}, ${file.transit ? null : o.nodes.ventes}, 'releve.csv', 'text/csv', 3, ${file.status ?? "ready"}, ${o.people.lea.id},
              ${file.transit ? new Date(Date.now() + 3_600_000) : null})
      returning id`
    if (file.expired) await admin`update platform.files set expires_at = now() - interval '1 hour' where id = ${row.id}`
    await store.put(`${o.org.id}/${row.id}`, new Uint8Array([1, 2, 3]), "text/csv")
    return row.id
  }

  /** Une trace d'effacement de Léa, gardée jusqu'à `keepUntil`. */
  async function seedTrace(keepUntil: string): Promise<string> {
    const [row] = await fx.admin<{ id: string }[]>`
      insert into platform.erased_files (id, org_id, created_by, erased_at, cause, keep_until)
      values (gen_random_uuid(), ${o.org.id}, ${o.people.lea.id}, now() - interval '31 days', 'consumed', now() + ${keepUntil}::interval)
      returning id`
    return row.id
  }

  async function purge(store: MemoryFileStore | undefined, env: Record<string, string> = {}): Promise<Run> {
    const printed: string[] = []
    const errors: string[] = []
    const code = await transitPurgeCommand({
      dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "",
      env,
      print: (line: string) => printed.push(line),
      printError: (line: string) => errors.push(line),
      store,
    })
    return { code, printed, errors }
  }

  const rowOf = async (id: string) => (await fx.admin`select id from platform.files where id = ${id}`).length
  const queued = async (id: string) => (await fx.admin`select file_id from platform.file_removals where file_id = ${id}`).length
  const keyOf = (id: string) => `${o.org.id}/${id}`
  const traceOf = async (id: string) => (await fx.admin<{ cause: string }[]>`select cause from platform.erased_files where id = ${id}`)[0]?.cause ?? null

  it("should remove the expired transit files of an organisation with no further activity, row and object, and leave the rest", async () => {
    const store = memoryFileStore()
    const expired = await seedFile(store, { transit: true, expired: true })
    const abandoned = await seedFile(store, { transit: true, expired: true, status: "pending" })
    const alive = await seedFile(store, { transit: true })
    const attached = await seedFile(store, { transit: false })
    const oldTrace = await seedTrace("-1 second")
    const recentTrace = await seedTrace("1 day")

    const run = await purge(store)

    const has = (id: string) => store.objects.has(`${o.org.id}/${id}`)
    expect({
      code: run.code,
      errors: run.errors,
      line: /^transit purge : \d+ fichier\(s\) en transit échu\(s\) retiré\(s\), \d+ trace\(s\) d'effacement de plus de 30 jours, \d+ objet\(s\) de fichiers supprimés partis du stockage\.$/.test(run.printed.join("\n")),
      expired: { row: await rowOf(expired), object: has(expired), trace: await traceOf(expired) },
      abandoned: { row: await rowOf(abandoned), object: has(abandoned), trace: await traceOf(abandoned) },
      alive: { row: await rowOf(alive), object: has(alive) },
      attached: { row: await rowOf(attached), object: has(attached) },
      traces: { old: await traceOf(oldTrace), recent: await traceOf(recentTrace) },
    }).toEqual({
      code: 0,
      errors: [],
      line: true,
      expired: { row: 0, object: false, trace: "expired" },
      abandoned: { row: 0, object: false, trace: null },
      alive: { row: 1, object: true },
      attached: { row: 1, object: true },
      traces: { old: null, recent: "consumed" },
    })
  })

  it("should try a refused object once a pass, exit 1 without holding the others back, and remove it at the next pass, its trace left once", async () => {
    const store = memoryFileStore()
    // Neuf objets refusés, plus d'un lot (huit) : le dixième, dernier par clé, ne part que si la passe les dépasse.
    const ids = (await Promise.all(Array.from({ length: 10 }, () => seedFile(store, { transit: true, expired: true })))).sort()
    const refused = new Set(ids.slice(0, 9).map(keyOf))
    const tried: string[] = []
    const refusing: MemoryFileStore = {
      ...store,
      async remove(key: string) {
        tried.push(key)
        if (refused.has(key)) throw new Error("storage remove refused (test)")
        await store.remove(key)
      },
    }
    const traces = () => fx.admin`select id, to_json(erased_at) as erased_at, to_json(keep_until) as keep_until, cause from platform.erased_files where id in ${fx.admin(ids)} order by id`
    const left = () => [...store.objects.keys()].sort()

    const first = await purge(refusing)
    const afterFirst = { tried: tried.filter((key) => ids.map(keyOf).includes(key)).sort(), left: left(), rows: await Promise.all(ids.map(rowOf)), traces: await traces() }
    refused.clear()
    const second = await purge(refusing)

    expect({ code: first.code, named: ids.map((id) => first.errors.join("\n").includes(keyOf(id))), ...afterFirst, traces: afterFirst.traces.length }).toEqual({
      code: 1,
      named: [...Array<boolean>(9).fill(true), false],
      tried: ids.map(keyOf),
      left: ids.slice(0, 9).map(keyOf),
      rows: Array(10).fill(0),
      traces: 10,
    })
    expect({ code: second.code, errors: second.errors, left: left(), queued: await Promise.all(ids.map(queued)), traces: await traces() }).toEqual({
      code: 0,
      errors: [],
      left: [],
      queued: Array(10).fill(0),
      traces: afterFirst.traces,
    })
  })

  it("should remove the object a request could not, and that of a file gone in cascade with its page", async () => {
    const store = memoryFileStore()
    storage.store = store
    const sent = await seedFile(store, { transit: true })
    const page = await fx.createNode(o.org.id, { parentId: o.nodes.ventes, path: "ventes/page_supprimee", title: "Page supprimée" })
    const attached = await seedFile(store, { transit: false })
    await fx.admin`update platform.files set node_id = ${page} where id = ${attached}`
    const lea = fx.as(o.people.lea)
    const identity = await resolveIdentity(lea, o.host, { userId: o.people.lea.id, email: o.people.lea.email })

    store.failing.add("remove")
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expireTransitFile(lea, identity, sent)
    const logged = loggedText(errors)
    errors.mockRestore()
    await fx.admin`delete from platform.nodes where id = ${page}`
    const before = { logged: logged.includes(`queued for removal ${keyOf(sent)}`), rows: [await rowOf(sent), await rowOf(attached)], objects: store.objects.size }
    store.failing.clear()
    const run = await purge(store)

    expect({ before, code: run.code, objects: store.objects.size }).toEqual({ before: { logged: true, rows: [0, 0], objects: 2 }, code: 0, objects: 0 })
  })

  it("should never remove the object of a file whose row is back under the same id, and leave to the next pass what was queued after its start", async () => {
    const store = memoryFileStore()
    const back = await seedFile(store, { transit: false })
    const later = await seedFile(store, { transit: false })
    const [row] = await fx.admin`delete from platform.files where id = ${back} returning org_id, node_id, name, mime, size, status, created_by`
    await fx.admin`insert into platform.files ${fx.admin({ id: back, ...row })}`
    await fx.admin.begin(async (tx) => {
      await tx`delete from platform.files where id = ${later}`
      await tx`update platform.file_removals set queued_at = now() + interval '1 day' where file_id = ${later}`
    })

    const run = await purge(store)

    expect({ code: run.code, objects: [...store.objects.keys()].sort(), queued: [await queued(back), await queued(later)] }).toEqual({
      code: 0,
      objects: [back, later].map(keyOf).sort(),
      queued: [0, 1],
    })
  })

  it("should show the queue to no member, and let none write it", async () => {
    const id = await seedFile(memoryFileStore(), { transit: false })
    // Datée de demain : aucune purge de la base partagée ne la retire pendant le test.
    await fx.admin.begin(async (tx) => {
      await tx`delete from platform.files where id = ${id}`
      await tx`update platform.file_removals set queued_at = now() + interval '1 day' where file_id = ${id}`
    })
    const codeOf = (run: Promise<unknown>) => run.then(() => "ok", (error: { code?: string }) => error.code)
    const ada = fx.as(o.people.ada)

    expect({
      read: (await ada.tx((sql) => sql`select file_id from platform.file_removals`)).length,
      insert: await codeOf(ada.tx((sql) => sql`insert into platform.file_removals (file_id, org_id) values (gen_random_uuid(), ${o.org.id})`)),
      update: await codeOf(ada.tx((sql) => sql`update platform.file_removals set queued_at = now()`)),
      delete: await codeOf(ada.tx((sql) => sql`delete from platform.file_removals`)),
      queued: await queued(id),
    }).toEqual({ read: 0, insert: "42501", update: "42501", delete: "42501", queued: 1 })
  })

  it("should purge nothing without the storage variables", async () => {
    const store = memoryFileStore()
    const expired = await seedFile(store, { transit: true, expired: true })

    const run = await purge(undefined, { PLATFORM_STORAGE_ENDPOINT: "https://s3.example.test" })

    expect({ code: run.code, errors: run.errors, row: await rowOf(expired) }).toEqual({
      code: 1,
      errors: ["transit purge : stockage non configuré : posez PLATFORM_STORAGE_ENDPOINT, PLATFORM_STORAGE_BUCKET, PLATFORM_STORAGE_REGION, PLATFORM_STORAGE_ACCESS_KEY_ID, PLATFORM_STORAGE_SECRET_ACCESS_KEY"],
      row: 1,
    })
    await fx.admin`delete from platform.files where id = ${expired}`
  })
})
