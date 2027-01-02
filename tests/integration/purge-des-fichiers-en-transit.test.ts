// @vitest-environment node
// La purge périodique des fichiers en transit sur une vraie base (fichiers et stockage, § Fichier en transit) :
// `oto-platform transit purge`, lancée par la tâche planifiée de l'hôte, retire les fichiers en transit échus de toute
// organisation, même sans activité depuis, ligne puis objet, laisse la trace d'un fichier `ready` échu, ne touche ni à
// un fichier qui n'est pas encore échu ni à un fichier joint à une page, et retire les traces passé leurs 30 jours. Toute
// ligne supprimée, par elle, par une requête ou en cascade, met son objet en file (`file_removals`) : un objet que le
// stockage refuse est nommé, code 1, et repris à la passe suivante ; sans stockage configuré, rien n'est purgé. La base
// est le sujet ; le bucket est l'adaptateur en mémoire. La commande tourne sur la connexion du serveur, sous
// `platform_server` sans personne, par les fonctions `transit_purge_*` (migration `20270102083000`). La passe est bornée aux organisations de cette suite (`only`) :
// sans borne, elle emporterait les fichiers échus et la file des suites lancées en même temps sur la même base. Que la
// commande, elle, ne pose aucune borne se lit dans ses requêtes (dernier cas). Suite portable : le job `bare-postgres` la joue.
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { duplicateNode, resolveIdentity } from "@otomata_tech/oto_platform/server"
import { connectTask, taskSession } from "../../packages/plateforme/cli/server-task.mjs"
import { purgeTransit, transitPurgeCommand } from "../../packages/plateforme/cli/transit-purge.mjs"
import { memoryFileStore, type MemoryFileStore } from "../../packages/plateforme/server/files/memory"
import { expireTransitFile } from "../../packages/plateforme/server/files/transit"
import { loggedText } from "../helpers/logs"
import { hex } from "../helpers/plateforme"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

const storage = vi.hoisted(() => ({ store: null as MemoryFileStore | null }))

vi.mock("../../packages/plateforme/server/files/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/files/store")>()),
  fileStore: () => storage.store,
}))

const SETUP_TIMEOUT = 180_000
const SUITE = "periodic purge of transit files on a real database"
const VERSION = "20270102083000"
const pending = (await pendingMigrations()).includes(VERSION)
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

type Run = { code: number; printed: string[]; errors: string[] }

describe.skipIf(!sqlConfigured || pending)(suite, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let app: postgres.Sql

  beforeAll(async () => {
    fx = createSqlFixtures()
    o = await fx.buildReferenceOrg()
    app = connectTask(postgres, { url: process.env.PLATFORM_DATABASE_URL ?? "", role: "server", name: "oto-platform tests" })
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await app?.end({ timeout: 5 })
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

  async function purge(store: MemoryFileStore | undefined, env: Record<string, string> = {}, only: string[] = [o.org.id], connection: { role?: "server" | "admin"; connect?: typeof postgres } = {}): Promise<Run> {
    const printed: string[] = []
    const errors: string[] = []
    const code = await transitPurgeCommand({
      dbUrl: (connection.role === "admin" ? process.env.PLATFORM_ADMIN_DATABASE_URL : process.env.PLATFORM_DATABASE_URL) ?? "",
      ...connection,
      env,
      print: (line: string) => printed.push(line),
      printError: (line: string) => errors.push(line),
      store,
      only,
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
      line: /^transit purge : \d+ fichier\(s\) en transit échu\(s\) retiré\(s\), \d+ envoi\(s\) de fichier jamais confirmé\(s\), \d+ trace\(s\) d'effacement de plus de 30 jours, \d+ objet\(s\) de fichiers supprimés partis du stockage, \d+ export\(s\) échu\(s\) retiré\(s\)\.$/.test(run.printed.join("\n")),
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

  it("should remove an upload to a page left unconfirmed for 24 hours, row and object, and leave a recent one and every ready file", async () => {
    const store = memoryFileStore()
    const aged = async (status: "ready" | "pending", hours: number) => {
      const id = await seedFile(store, { transit: false, status })
      await fx.admin`update platform.files set created_at = now() - make_interval(hours => ${hours}) where id = ${id}`
      return id
    }
    const [abandoned, recent, ready] = [await aged("pending", 25), await aged("pending", 23), await aged("ready", 25)]

    const run = await purge(store)

    const state = async (id: string) => ({ row: await rowOf(id), object: store.objects.has(keyOf(id)) })
    expect({ code: run.code, counted: run.printed[0].includes(" 1 envoi(s) de fichier jamais confirmé(s)"), abandoned: await state(abandoned), recent: await state(recent), ready: await state(ready), trace: await traceOf(abandoned) }).toEqual({
      code: 0,
      counted: true,
      abandoned: { row: 0, object: false },
      recent: { row: 1, object: true },
      ready: { row: 1, object: true },
      trace: null,
    })
  })

  it("should remove, 24 hours after, the file a duplicated page cites but whose copy failed, and leave the original and its page", async () => {
    const store = memoryFileStore()
    storage.store = store
    vi.spyOn(console, "error").mockImplementation(() => {})
    const path = `ventes/copie_${hex(3)}`
    const node = await fx.createNode(o.org.id, { parentId: o.nodes.ventes, path, title: "Copie" })
    const original = await seedFile(store, { transit: false })
    await fx.admin`update platform.files set node_id = ${node} where id = ${original}`
    await fx.publishBlocks(node, [{ type: "file", data: { file_id: original, name: "releve.csv", size: 3, mime: "text/csv" } }])
    store.failing.add("copy")
    const db = fx.as(o.people.lea)
    const { data } = await duplicateNode(db, await resolveIdentity(db, o.host, { userId: o.people.lea.id, email: o.people.lea.email }), { path })
    const cited = async (at: string) =>
      (await fx.admin<{ id: string }[]>`select b.data ->> 'file_id' as id from platform.blocks b join platform.nodes n on n.id = b.node_id where n.org_id = ${o.org.id} and n.path = ${at} and b.state = 'published' and b.data ? 'file_id'`).map(({ id }) => id)
    const [copy] = await cited(data.path)
    const statusOf = async (id: string) => (await fx.admin<{ status: string }[]>`select status from platform.files where id = ${id}`)[0]?.status ?? null
    // Le bloc de la page copiée cite déjà la copie, restée `pending`.
    expect([copy === original, await statusOf(copy)]).toEqual([false, "pending"])

    const early = await purge(store)
    const kept = await statusOf(copy)
    await fx.admin`update platform.files set created_at = now() - interval '25 hours' where id in (${copy}, ${original})`
    const run = await purge(store)

    expect({ codes: [early.code, run.code], kept, counted: run.printed[0].includes(" 1 envoi(s) de fichier jamais confirmé(s)"), copy: await statusOf(copy), copyPage: await cited(data.path), original: await statusOf(original), object: store.objects.has(keyOf(original)), page: await cited(path) }).toEqual({
      codes: [0, 0],
      kept: "pending",
      counted: true,
      copy: null,
      copyPage: [copy],
      original: "ready",
      object: true,
      page: [original],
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
    // L'adresse d'envoi expirée : l'entrée part avec son objet.
    await fx.admin`update platform.file_removals set queued_at = now() - interval '11 minutes' where file_id in ${fx.admin(ids)}`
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

  it("should stop after three batches refused in a row, exports not tried, keep the queue, and take it up at the next pass", async () => {
    const store = memoryFileStore()
    const ids = await Promise.all(Array.from({ length: 40 }, () => seedFile(store, { transit: true, expired: true })))
    const calls = { list: 0, remove: 0 }
    let silent = true
    const bucket: MemoryFileStore = {
      ...store,
      list: (prefix) => (calls.list++, store.list(prefix)),
      remove: (key) => (calls.remove++, silent ? Promise.reject(new Error("storage silent (test)")) : store.remove(key)),
    }
    const waiting = async () => (await Promise.all(ids.map(queued))).reduce((total, count) => total + count, 0)

    const first = await purge(bucket)
    const afterFirst = { code: first.code, lines: first.errors.length, said: first.errors.join().includes("arrêtée après 3 lots de suite"), batches: Math.ceil(calls.remove / 8), list: calls.list, waiting: await waiting(), objects: store.objects.size }
    silent = false
    await fx.admin`update platform.file_removals set queued_at = now() - interval '11 minutes' where file_id in ${fx.admin(ids)}`
    const second = await purge(bucket)

    expect({ afterFirst, second: { code: second.code, waiting: await waiting(), objects: store.objects.size } }).toEqual({
      afterFirst: { code: 1, lines: 1, said: true, batches: 3, list: 0, waiting: 40, objects: 40 },
      second: { code: 0, waiting: 0, objects: 0 },
    })
  })

  it("should count a batch again from zero once one removal passes, and reach past objects always refused by starting elsewhere", async () => {
    const store = memoryFileStore()
    const ids = (await Promise.all(Array.from({ length: 41 }, () => seedFile(store, { transit: true, expired: true })))).sort()
    // Un sur huit passe : aucun lot entier n'est refusé ; puis seul le dernier par clé passe, derrière quarante refus.
    const passing = new Set(ids.filter((_, at) => at % 8 === 0).map(keyOf))
    const bucket: MemoryFileStore = { ...store, remove: (key) => (passing.has(key) || !store.objects.has(key) ? store.remove(key) : Promise.reject(new Error("storage remove refused (test)"))) }
    const pass = (from: string) => purgeTransit({ session: taskSession(app, "server"), store: bucket, from, only: [o.org.id] })
    const first = "00000000-0000-0000-0000-000000000000"

    // Une file à lui, où les entrées récentes des cas d'avant ne se mêlent pas aux lots ; adresses d'envoi expirées :
    // l'entrée d'un objet retiré part avec lui.
    await fx.admin`delete from platform.file_removals where org_id = ${o.org.id}`
    await fx.admin`delete from platform.files where id in ${fx.admin(ids)}`
    await fx.admin`update platform.file_removals set queued_at = now() - interval '11 minutes' where file_id in ${fx.admin(ids)}`

    const isolated = await pass(first)
    const left = ids.filter((_, at) => at % 8 !== 0)
    const last = left[left.length - 1]
    passing.add(keyOf(last))
    const blocked = await pass(first)
    const stillThere = store.objects.has(keyOf(last))
    await pass(left[left.length - 2])

    expect({ isolated: isolated.stopped === "queue", kept: isolated.refused.length, blocked: blocked.stopped, stillThere, reached: !store.objects.has(keyOf(last)) }).toEqual({
      isolated: false,
      kept: 35,
      blocked: "queue",
      stillThere: true,
      reached: true,
    })
    await fx.admin`delete from platform.file_removals where file_id in ${fx.admin(ids)}`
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

  it("should remove the expired exports of an organisation with no further activity, past a refused one, and take it up at the next pass", async () => {
    const store = memoryFileStore()
    const past = Math.floor(Date.now() / 1000) - 60
    const key = (expires: number, name: string) => `${o.org.id}/exports/${expires}-${name.repeat(8)}-0000-4000-8000-000000000000.json`
    const [refusedKey, expired, running] = [key(past - 1, "a"), key(past, "b"), key(past + 3_600, "c")]
    for (const each of [refusedKey, expired, running]) await store.put(each, new Uint8Array([1]), "application/json")
    let refusing = true
    const bucket: MemoryFileStore = {
      ...store,
      async remove(each: string) {
        if (refusing && each === refusedKey) throw new Error("storage remove refused (test)")
        await store.remove(each)
      },
    }
    const left = () => [...store.objects.keys()].sort()

    const first = await purge(bucket)
    const afterFirst = { code: first.code, named: first.errors.join("\n").includes(refusedKey), left: left() }
    refusing = false
    const second = await purge(bucket)
    const unlisted = await purge({ ...store, list: (prefix) => (prefix.startsWith(o.org.id) ? Promise.reject(new Error("storage list refused (test)")) : store.list(prefix)) })

    expect({ afterFirst, second: { code: second.code, left: left() }, unlisted: { code: unlisted.code, named: unlisted.errors.join("\n").includes(`${o.org.id}/exports/`) } }).toEqual({
      afterFirst: { code: 1, named: true, left: [refusedKey, running].sort() },
      second: { code: 0, left: [running] },
      unlisted: { code: 1, named: true },
    })
  })

  it("should stop purging exports after three lists refused in a row, and go on when they are not", async () => {
    const orgs = [o.org.id]
    for (let added = 0; added < 4; added++) orgs.push((await fx.createOrg()).id)
    const store = memoryFileStore()
    let calls = 0
    const listing = (refuse: (call: number) => boolean): MemoryFileStore => ({
      ...store,
      list: () => (refuse(++calls) ? Promise.reject(new Error("storage list refused (test)")) : Promise.resolve([])),
    })

    const silent = await purge(listing(() => true), {}, orgs)
    const silentCalls = calls
    calls = 0
    const uneven = await purge(listing((call) => call % 3 !== 0), {}, orgs)

    const stopped = (run: Run) => run.errors.some((line) => line.includes("arrêtée après 3 refus de suite"))
    expect({ silent: { code: silent.code, calls: silentCalls, lines: silent.errors.length, stopped: stopped(silent) }, uneven: { code: uneven.code, beyond: calls > 3, stopped: stopped(uneven) } }).toEqual({
      silent: { code: 1, calls: 3, lines: 1, stopped: true },
      uneven: { code: 1, beyond: true, stopped: false },
    })
  })

  it("should remove both objects of a file stored apart once its entry has settled, and never the one its row still names", async () => {
    const store = memoryFileStore()
    const apartOf = (id: string) => `transit/${keyOf(id)}`
    /** Un fichier rangé sous `transit/`, et la copie qu'une garde interrompue a laissée. */
    const seedApart = async () => {
      const id = await seedFile(store, { transit: true })
      await store.put(apartOf(id), new Uint8Array([1, 2, 3]), "text/csv")
      await fx.admin`update platform.files set transit_object = true where id = ${id}`
      return id
    }
    const settle = (id: string) => fx.admin`update platform.file_removals set queued_at = now() - interval '11 minutes' where file_id = ${id}`
    const [gone, recent, kept, back] = [await seedApart(), await seedApart(), await seedApart(), await seedApart()]
    await fx.admin`delete from platform.files where id in ${fx.admin([gone, recent])}`
    await fx.admin`update platform.files set node_id = ${o.nodes.ventes}, expires_at = null, transit_object = false where id = ${kept}`
    await fx.admin`insert into platform.file_removals (file_id, org_id, transit_object) values (${kept}, ${o.org.id}, true), (${back}, ${o.org.id}, true)`
    for (const id of [gone, kept, back]) await settle(id)

    const run = await purge(store)

    const has = (id: string) => ({ joined: store.objects.has(keyOf(id)), apart: store.objects.has(apartOf(id)) })
    expect({ code: run.code, gone: has(gone), recent: has(recent), kept: has(kept), back: has(back), queued: await Promise.all([gone, recent, kept, back].map(queued)) }).toEqual({
      code: 0,
      gone: { joined: false, apart: false },
      recent: { joined: true, apart: true },
      kept: { joined: true, apart: false },
      back: { joined: true, apart: true },
      queued: [0, 1, 0, 0],
    })
  })

  it("should leave to the next pass the entry of a kept file whose page goes during this one", async () => {
    const store = memoryFileStore()
    const id = await seedFile(store, { transit: true })
    await fx.admin`update platform.files set node_id = ${o.nodes.ventes}, expires_at = null where id = ${id}`
    const settle = () => fx.admin`update platform.file_removals set queued_at = now() - interval '11 minutes' where file_id = ${id}`
    await fx.admin`insert into platform.file_removals (file_id, org_id, transit_object) values (${id}, ${o.org.id}, true)`
    await settle()
    const remove = store.remove.bind(store)
    // La ligne part entre la lecture du lot et la suppression de son entrée.
    const during = vi.spyOn(store, "remove").mockImplementation(async (key) => {
      if (key === `transit/${keyOf(id)}`) await fx.admin`delete from platform.files where id = ${id}`
      await remove(key)
    })

    await purge(store)
    during.mockRestore()
    const first = { queued: await queued(id), object: store.objects.has(keyOf(id)) }
    await settle()
    await purge(store)

    expect({ first, then: { queued: await queued(id), object: store.objects.has(keyOf(id)) } }).toEqual({ first: { queued: 1, object: true }, then: { queued: 0, object: false } })
  })

  it("should remove again an object sent back to its address after its removal, and let its entry go once the address has expired", async () => {
    const store = memoryFileStore()
    const id = await seedFile(store, { transit: false })
    await fx.admin`delete from platform.files where id = ${id}`
    await purge(store)
    const first = { queued: await queued(id), object: store.objects.has(keyOf(id)) }
    await store.put(keyOf(id), new Uint8Array([9]), "text/csv")
    await fx.admin`update platform.file_removals set queued_at = now() - interval '11 minutes' where file_id = ${id}`
    await purge(store)

    expect({ first, then: { queued: await queued(id), object: store.objects.has(keyOf(id)) } }).toEqual({ first: { queued: 1, object: false }, then: { queued: 0, object: false } })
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

  it("should neither return nor remove what the purge does not concern when its functions are called directly, whatever the arguments", async () => {
    const store = memoryFileStore()
    const asTask = taskSession(app, "server")
    const queueOf = async (id: string) => (await fx.admin<{ at: string; apart: boolean }[]>`select queued_at::text as at, transit_object as apart from platform.file_removals where file_id = ${id}`)[0]
    const alive = await seedFile(store, { transit: true })
    const sending = await seedFile(store, { transit: false, status: "pending" })
    const attached = await seedFile(store, { transit: false })
    const trace = await seedTrace("1 day")
    // Trois entrées de la file : un fichier supprimé à l'instant, un autre rangé à part, et une entrée datée de demain.
    const [recent, apart, tomorrow] = [await seedFile(store, { transit: false }), await seedFile(store, { transit: true }), await seedFile(store, { transit: false })]
    await fx.admin`update platform.files set transit_object = true where id = ${apart}`
    await fx.admin.begin(async (tx) => {
      await tx`delete from platform.files where id in ${tx([recent, apart, tomorrow])}`
      await tx`update platform.file_removals set queued_at = now() + interval '1 day' where file_id = ${tomorrow}`
    })

    const [counts] = await asTask((tx) => tx`select files::int, unconfirmed::int, traces::int from platform.transit_purge_rows(${[o.org.id]}::uuid[])`)
    // Une heure de passe à venir, ou nulle : l'horloge de la base borne.
    const seen = async (started: string | null) => {
      const ids: string[] = []
      for (let after: string | null = null; ; after = ids[ids.length - 1]) {
        const rows = await asTask((tx) => tx<{ file_id: string }[]>`select file_id from platform.transit_purge_queue(now() + ${started}::interval, ${after}::uuid, null, ${[o.org.id]}::uuid[])`)
        if (rows.length === 0) return ids
        ids.push(...rows.map((row) => row.file_id))
      }
    }
    const future = await seen("2 days")
    const none = await seen(null)
    for (const id of [recent, apart, tomorrow]) {
      const { at, apart: inTransit } = await queueOf(id)
      // Dite présente à tort, à une heure de passe à venir : ni l'une ni l'autre ne suffit.
      for (const present of [true, false, null])
        await asTask((tx) => tx`select platform.transit_purge_settle(${id}::uuid, ${at}::text::timestamptz, ${inTransit}, ${present}::boolean, now() + interval '2 days')`)
    }
    // Passé son délai, l'entrée ne part encore qu'à l'heure et à l'adresse lues.
    await fx.admin`update platform.file_removals set queued_at = now() - interval '11 minutes' where file_id = ${recent}`
    const { at } = await queueOf(recent)
    await asTask((tx) => tx`select platform.transit_purge_settle(${recent}::uuid, ${at}::text::timestamptz - interval '1 second', false, false, now())`)
    await asTask((tx) => tx`select platform.transit_purge_settle(${recent}::uuid, ${at}::text::timestamptz, true, false, now())`)

    expect({
      counts,
      rows: await Promise.all([alive, sending, attached].map(rowOf)),
      trace: await traceOf(trace),
      future: [recent, apart, tomorrow].map((id) => future.includes(id)),
      none,
      queued: await Promise.all([recent, apart, tomorrow].map(queued)),
    }).toEqual({
      counts: { files: 0, unconfirmed: 0, traces: 0 },
      rows: [1, 1, 1],
      trace: "consumed",
      future: [true, false, false],
      none: [],
      queued: [1, 1, 1],
    })
    await fx.admin`delete from platform.file_removals where file_id in ${fx.admin([recent, apart, tomorrow])}`
  })

  it("should give the ids of the organisations alone, eight entries of the queue at most, and nothing of another organisation when bounded", async () => {
    const asTask = taskSession(app, "server")
    const other = await fx.createOrg()
    const store = memoryFileStore()
    const ids = await Promise.all(Array.from({ length: 9 }, () => seedFile(store, { transit: false })))
    await fx.admin`delete from platform.files where id in ${fx.admin(ids)}`
    const queue = (org: string) => asTask((tx) => tx`select org_id from platform.transit_purge_queue(now(), null, null, ${[org]}::uuid[])`)

    expect({
      orgs: (await asTask((tx) => tx<{ id: string }[]>`select id from platform.transit_purge_orgs(null) as id`)).filter(({ id }) => [o.org.id, other.id].includes(id)).length,
      bounded: [...(await asTask((tx) => tx`select id from platform.transit_purge_orgs(${[other.id]}::uuid[]) as id`))],
      own: (await queue(o.org.id)).length,
      other: (await queue(other.id)).length,
    }).toEqual({ orgs: 2, bounded: [{ id: other.id }], own: 8, other: 0 })
  })

  it("should remove each row once when two passes run at the same time, both without error", async () => {
    const store = memoryFileStore()
    const ids = await Promise.all(Array.from({ length: 20 }, () => seedFile(store, { transit: true, expired: true })))

    const runs = await Promise.all([purge(store), purge(store)])
    const counted = runs.map((run) => Number(/^transit purge : (\d+) fichier/.exec(run.printed[0])?.[1]))
    await fx.admin`update platform.file_removals set queued_at = now() - interval '11 minutes' where file_id in ${fx.admin(ids)}`
    const last = await Promise.all([purge(store), purge(store)])

    expect({ codes: [...runs, ...last].map((run) => run.code), total: counted[0] + counted[1], rows: (await Promise.all(ids.map(rowOf))).filter(Boolean), objects: store.objects.size, queued: (await Promise.all(ids.map(queued))).filter(Boolean) }).toEqual({
      codes: [0, 0, 0, 0],
      total: 20,
      rows: [],
      objects: 0,
      queued: [],
    })
  })

  it("should still purge on the administration connection while the host moves", async () => {
    const store = memoryFileStore()
    const expired = await seedFile(store, { transit: true, expired: true })
    const run = await purge(store, {}, [o.org.id], { role: "admin" })
    expect({ code: run.code, errors: run.errors, row: await rowOf(expired), object: store.objects.has(keyOf(expired)) }).toEqual({ code: 0, errors: [], row: 0, object: false })
  })

  it("should say to apply the migrations on a database that lacks them, and remove nothing", async () => {
    const store = memoryFileStore()
    const expired = await seedFile(store, { transit: true, expired: true })
    // La base de la suite a la fonction : un autre nom à sa place rend la même erreur de Postgres (42883).
    const connect = ((url: string, options: postgres.Options<Record<string, never>>) => {
      const sql = postgres(url, options)
      const begin = (fn: (tx: unknown) => unknown) =>
        sql.begin((tx) => fn((strings: TemplateStringsArray, ...values: never[]) => (strings.join("").includes("transit_purge_rows") ? tx`select * from platform.transit_purge_rows_absente()` : tx(strings, ...values))))
      return { begin, end: () => sql.end() }
    }) as never

    const run = await purge(store, {}, [o.org.id], { connect })

    expect({ ...run, row: await rowOf(expired), object: store.objects.has(keyOf(expired)) }).toEqual({
      code: 1,
      printed: [],
      errors: ["transit purge : la base n'a pas toutes les migrations de ce paquet : appliquez-les (« oto-platform migrations apply » ou « supabase db push »), puis relancez"],
      row: 1,
      object: true,
    })
    await fx.admin`delete from platform.files where id = ${expired}`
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
  it("should bound no query to an organisation when the host's command runs it", async () => {
    const calls: { query: string; values: unknown[] }[] = []
    // Une base qui rend une file vide : seuls le texte des requêtes et leurs valeurs comptent.
    const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ query: strings.join("?"), values })
      return strings.join("").includes("transit_purge_rows") ? [{ files: 0, unconfirmed: 0, traces: 0, started: "2026-12-24" }] : []
    }
    const sql = { begin: (run: (tx: unknown) => unknown) => run(tag), end: async () => {} }
    const code = await transitPurgeCommand({ dbUrl: "postgresql://x@localhost/x", env: {}, print: () => {}, printError: () => {}, store: memoryFileStore(), connect: (() => sql) as never })
    // Le dernier argument de chaque fonction borne aux organisations : nul, toutes.
    const bounds = calls.flatMap(({ query, values }) => (/transit_purge_(?:rows|queue|orgs)/.test(query) ? [values.at(-1)] : []))
    expect({ code, bounds }).toEqual({ code: 0, bounds: [null, null, null, null] })
  })
})
