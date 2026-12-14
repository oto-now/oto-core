// @vitest-environment node
// La purge périodique des fichiers en transit sur une vraie base (fichiers et stockage, § Fichier en transit) :
// `oto-platform transit purge`, lancée par la tâche planifiée de l'hôte, retire les fichiers en transit échus de toute
// organisation, même sans activité depuis, ligne puis objet, laisse la trace d'un fichier `ready` échu, ne touche ni à
// un fichier qui n'est pas encore échu ni à un fichier joint à une page, et retire les traces passé leurs 30 jours. Un
// objet que le stockage refuse de supprimer est nommé, code 1 ; sans stockage configuré, rien n'est purgé. La base
// est le sujet ; le bucket est l'adaptateur en mémoire. La purge vaut pour toute la base : les assertions portent sur
// les lignes de cette suite, jamais sur un total. Suite portable : le job `bare-postgres` la joue.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { transitPurgeCommand } from "../../packages/plateforme/cli/transit-purge.mjs"
import { memoryFileStore, type MemoryFileStore } from "../../packages/plateforme/server/files/memory"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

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
      line: /^transit purge : \d+ fichier\(s\) en transit échu\(s\) retiré\(s\), \d+ trace\(s\) d'effacement de plus de 30 jours\.$/.test(run.printed.join("\n")),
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

  it("should name an object the storage did not remove, and exit 1, the row being gone", async () => {
    const store = memoryFileStore()
    const expired = await seedFile(store, { transit: true, expired: true })
    store.failing.add("remove")

    const run = await purge(store)

    expect({ code: run.code, named: run.errors.some((line) => line.includes(`${o.org.id}/${expired}`)), row: await rowOf(expired) }).toEqual({ code: 1, named: true, row: 0 })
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
