// @vitest-environment node
// Les connecteurs privés sur une vraie base (`docs/conception/connecteurs-prives.md`) : écrits par l'équipe plateforme
// seule, lus par les membres de leur organisation ; une définition refusée laisse servie la précédente et rend tous ses
// problèmes ; chaque enregistrement ajoute une version, le retour à une version passée aussi ; un retrait garde
// l'historique, un nouvel enregistrement rouvre le connecteur. Puis la base : aucune écriture sous une session de
// personne, aucune lecture hors de l'organisation. Organisation de référence jetable. Suite portable.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { resolveIdentity, type Identity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import {
  checkPrivateConnector,
  listPrivateConnectors,
  readPrivateConnector,
  removePrivateConnector,
  restorePrivateConnector,
  savePrivateConnector,
} from "../../packages/plateforme/server/private-connectors/service"
import { purgeLine, purgeVersion } from "../../packages/plateforme/cli/private-connector-purge.mjs"
import { pendingMigrations } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { ERP, erpDefinition } from "../helpers/private-connectors"
import { codeOf, createSqlFixtures, spyDb, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg } from "../helpers/sql"

/**
 * La résolution des adresses jugées : toutes publiques, les domaines de test ne se résolvant pas. `during` : ce qu'un
 * test fait pendant la résolution d'un contrôle (une purge entre le contrôle et l'écriture d'un retour).
 */
const resolution = vi.hoisted(() => ({ during: null as null | (() => Promise<unknown>) }))
vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()),
  resolutionFault: async () => {
    const during = resolution.during
    resolution.during = null
    await during?.()
    return null
  },
}))

const VERSION = "20261127170000"
const pending = (await pendingMigrations()).includes(VERSION)
const SETUP_TIMEOUT = 180_000
const SUITE = "private connectors on a real database"
const skipReason = !sqlConfigured ? SQL_SKIP_REASON : `skipped: migration ${VERSION} not applied`

type Session = { db: PlatformDb; identity: Identity }

describe.skipIf(!sqlConfigured || pending)(sqlConfigured && !pending ? SUITE : `${SUITE} (${skipReason})`, { timeout: 60_000 }, () => {
  let fx: SqlFixtures
  let o: SqlReferenceOrg
  let other: SqlReferenceOrg
  let staff: Session
  let lea: Session
  let outsider: Session
  let samEmail: string

  beforeAll(async () => {
    fx = createSqlFixtures()
    o = await fx.buildReferenceOrg()
    other = await fx.buildReferenceOrg()
    const sam = await fx.createUser({ fullName: "Sam Staff" })
    await fx.makeStaff(sam.id)
    samEmail = sam.email
    await fx.grantPlatformAccess(o.org.id, sam.id, null)
    const session = async (person: { id: string; email: string }, org: SqlReferenceOrg): Promise<Session> => {
      const db = fx.as(person)
      return { db, identity: await resolveIdentity(db, org.host, { userId: person.id, email: person.email }) }
    }
    staff = await session(sam, o)
    lea = await session(o.people.lea, o)
    outsider = await session(other.people.lea, other)
  }, SETUP_TIMEOUT)

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
  })

  afterAll(async () => {
    // Les lignes de purge au journal de l'équipe plateforme, avant l'organisation.
    if (o) await fx.admin`delete from platform.admin_journal where org_id = ${o.org.id} and tool = 'private_connector'`
    await fx?.cleanup()
  })

  it("should reserve every write to the platform team, refused before any query, and let members read", async () => {
    const read = "custom_lu"
    expect(await savePrivateConnector(staff.db, staff.identity, erpDefinition(read))).toMatchObject({ kind: "saved", view: { version: 1 } })
    // Le refus part avant toute requête : la RLS seule ne le prouverait pas.
    const { db, sent } = spyDb(lea.db)
    expect(await codeOf(checkPrivateConnector(db, lea.identity, erpDefinition()))).toBe("forbidden")
    expect(await codeOf(savePrivateConnector(db, lea.identity, erpDefinition()))).toBe("forbidden")
    expect(await codeOf(removePrivateConnector(db, lea.identity, read))).toBe("forbidden")
    expect(await codeOf(restorePrivateConnector(db, lea.identity, read, 1))).toBe("forbidden")
    expect(sent).toEqual([])
    expect(await listPrivateConnectors(lea.db, lea.identity)).toEqual(expect.arrayContaining([expect.objectContaining({ namespace: read, version: 1 })]))
  })

  it("should take two first saves of a namespace at once: one connector, two versions or one unchanged", async () => {
    const [a, b] = [erpDefinition("custom_course"), erpDefinition("custom_course")]
    b.connector.label = "ERP bis"
    const both = await Promise.all([savePrivateConnector(staff.db, staff.identity, a), savePrivateConnector(staff.db, staff.identity, b)])
    expect(both.map((outcome) => outcome.kind)).toEqual(["saved", "saved"])
    expect(both.map((outcome) => (outcome.kind === "refused" ? 0 : outcome.view.version)).sort()).toEqual([1, 2])
    const same = await Promise.all([0, 1].map(() => savePrivateConnector(staff.db, staff.identity, erpDefinition("custom_course_bis"))))
    expect(same.map((outcome) => outcome.kind).sort()).toEqual(["saved", "unchanged"])
    expect((await readPrivateConnector(lea.db, lea.identity, "custom_course_bis")).versions.map((item) => item.version)).toEqual([1])
  })

  it("should give back what its own write did, even when another write commits right after it", async () => {
    // La fenêtre que `Promise.all` touche rarement, rendue déterministe : l'autre écriture est validée juste après la
    // transaction du serveur, avant que l'appel ne rende sa vue.
    const after = (then: () => Promise<unknown>): PlatformDb => {
      let pending: (() => Promise<unknown>) | null = then
      return {
        tx: async (fn, session) => {
          const result = await staff.db.tx(fn, session)
          if (session === "server" && pending) {
            const run = pending
            pending = null
            await run()
          }
          return result
        },
      }
    }
    const ns = "custom_course_vue"
    const other = erpDefinition(ns)
    other.connector.label = "ERP bis"
    const saved = await savePrivateConnector(after(() => savePrivateConnector(staff.db, staff.identity, other)), staff.identity, erpDefinition(ns))
    expect(saved).toMatchObject({ kind: "saved", view: { version: 1, label: "ERP" } })
    expect((await readPrivateConnector(lea.db, lea.identity, ns)).version).toBe(2)

    const removed = await removePrivateConnector(after(() => savePrivateConnector(staff.db, staff.identity, erpDefinition(ns))), staff.identity, ns)
    expect(removed).toMatchObject({ version: 2, removedAt: expect.any(String) })
    expect((await readPrivateConnector(lea.db, lea.identity, ns)).removedAt).toBeNull()
  })

  it("should save versions, refuse a definition with all its problems while the previous one stays served, restore and remove", async () => {
    const first = await savePrivateConnector(staff.db, staff.identity, erpDefinition())
    expect(first).toMatchObject({ kind: "saved", view: { namespace: ERP, label: "ERP", version: 1, functions: 2, removedAt: null } })
    if (first.kind === "refused") throw new Error("refused")
    expect(first.view.key).toMatch(/^custom_[0-9a-f]{8}$/)
    expect(await savePrivateConnector(staff.db, staff.identity, erpDefinition())).toMatchObject({ kind: "unchanged", view: { version: 1 } })

    const broken = erpDefinition()
    broken.connector.base_url = "http://erp.exemple.test/api"
    broken.connector.label = "x".repeat(81)
    const refused = await savePrivateConnector(staff.db, staff.identity, broken)
    expect(refused).toMatchObject({
      kind: "refused",
      current: { version: 1 },
      problems: [
        { code: "custom_api_base_url_not_https", path: "connector.base_url" },
        { code: "private_connector_address_not_https", path: "connector.base_url" },
      ],
    })
    expect((await readPrivateConnector(lea.db, lea.identity, ERP)).version).toBe(1)

    const second = erpDefinition()
    second.connector.label = "ERP 2"
    expect(await savePrivateConnector(staff.db, staff.identity, second)).toMatchObject({ kind: "saved", view: { label: "ERP 2", version: 2 } })
    expect(await restorePrivateConnector(staff.db, staff.identity, ERP, 1)).toMatchObject({ kind: "saved", view: { label: "ERP", version: 3 } })
    expect(await restorePrivateConnector(staff.db, staff.identity, ERP, 3)).toMatchObject({ kind: "unchanged", view: { version: 3 } })
    expect(await codeOf(restorePrivateConnector(staff.db, staff.identity, ERP, 9))).toBe("not_found")

    const read = await readPrivateConnector(lea.db, lea.identity, ERP)
    expect(read.versions.map(({ version, restoredFrom }) => [version, restoredFrom])).toEqual([
      [3, 1],
      [2, null],
      [1, null],
    ])
    expect((await readPrivateConnector(lea.db, lea.identity, ERP, 2)).document).toEqual(second)

    const removed = await removePrivateConnector(staff.db, staff.identity, ERP)
    expect(removed).toMatchObject({ version: 3, removedAt: expect.any(String) })
    expect(await codeOf(removePrivateConnector(staff.db, staff.identity, ERP))).toBe("not_found")
    // Retiré, le connecteur garde sa clé ; réenregistré, il revient à la version suivante, sous la même clé.
    expect(await savePrivateConnector(staff.db, staff.identity, erpDefinition())).toMatchObject({ kind: "saved", view: { version: 4, removedAt: null, key: first.view.key } })
    expect((await listPrivateConnectors(lea.db, lea.identity)).filter((view) => view.namespace === ERP)).toEqual([expect.objectContaining({ version: 4 })])
  })

  it("should refuse to restore a version saved before the rule on classes, and keep the served one untouched", async () => {
    const ns = "custom_classes"
    expect(await savePrivateConnector(staff.db, staff.identity, erpDefinition(ns))).toMatchObject({ kind: "saved", view: { version: 1 } })
    const second = erpDefinition(ns)
    second.connector.label = "ERP 2"
    expect(await savePrivateConnector(staff.db, staff.identity, second)).toMatchObject({ kind: "saved", view: { version: 2 } })
    // La version 1 telle qu'une instance d'avant la règle l'aurait gardée : une suppression rangée parmi les écritures.
    const old = erpDefinition(ns)
    const { name, description, input, examples, call } = old.functions[1]
    const document = { ...old, functions: [old.functions[0], { name, description, input, examples, class: "write", call: { ...call, method: "DELETE" } }] }
    await fx.admin`
      update platform.private_connector_versions v set document = ${fx.admin.json(document as never)}
      from platform.private_connectors c where c.id = v.private_connector_id and c.org_id = ${o.org.id} and c.namespace = ${ns} and v.version = 1`
    expect(await restorePrivateConnector(staff.db, staff.identity, ns, 1)).toMatchObject({
      kind: "refused",
      current: { version: 2 },
      problems: [{ code: "private_connector_class_destroy", path: "functions.1.class", message: expect.stringContaining("effect: destroy") }],
    })
    const read = await readPrivateConnector(lea.db, lea.identity, ns)
    expect(read).toMatchObject({ version: 2, removedAt: null, document: second })
    expect(read.versions.map(({ version }) => version)).toEqual([2, 1])
  })

  it("should keep a private connector out of reach of another organisation", async () => {
    const kept = "custom_isole"
    expect(await savePrivateConnector(staff.db, staff.identity, erpDefinition(kept))).toMatchObject({ kind: "saved" })
    expect(await listPrivateConnectors(outsider.db, outsider.identity)).toEqual([])
    expect(await codeOf(readPrivateConnector(outsider.db, outsider.identity, kept))).toBe("not_found")
  })

  it("should let no session of a person write the tables, even a platform team member: the server role only", async () => {
    const insert = (db: PlatformDb) =>
      db.tx((sql) => sql`insert into platform.private_connectors (org_id, name, namespace, version) values (${o.org.id}, ${`custom_${hex(4)}`}, 'custom_autre', 1)`)
    expect(await codeOf(insert(staff.db))).toBe("42501")
    expect(await codeOf(insert(lea.db))).toBe("42501")
    const update = (db: PlatformDb) => db.tx((sql) => sql`update platform.private_connectors set version = 9 where org_id = ${o.org.id}`)
    expect(await codeOf(update(staff.db))).toBe("42501")
    const appended = (db: PlatformDb) => db.tx((sql) => sql`update platform.private_connector_versions set document = '{}'::jsonb where org_id = ${o.org.id}`)
    expect(await codeOf(appended(staff.db))).toBe("42501")
    const erase = (db: PlatformDb) => db.tx((sql) => sql`delete from platform.private_connector_versions where org_id = ${o.org.id}`)
    expect(await codeOf(erase(staff.db))).toBe("42501")
    // Sous le rôle du serveur, une organisation que l'appelant n'atteint pas reste refusée par la RLS.
    const foreign = staff.db.tx(
      (sql) => sql`insert into platform.private_connectors (org_id, name, namespace, version) values (${other.org.id}, ${`custom_${hex(4)}`}, 'custom_autre', 1)`,
      "server",
    )
    expect(await codeOf(foreign)).toBe("42501")
    // Sous le rôle du serveur, une personne hors de l'équipe plateforme n'écrit pas non plus sur sa propre organisation.
    const own = lea.db.tx(
      (sql) => sql`insert into platform.private_connectors (org_id, name, namespace, version) values (${o.org.id}, ${`custom_${hex(4)}`}, 'custom_autre', 1)`,
      "server",
    )
    expect(await codeOf(own)).toBe("42501")
    // Une ligne de version écrite telle quelle, sans dépendre d'un connecteur posé par un autre test : la RLS refuse avant la clé.
    const ownVersion = lea.db.tx(
      (sql) => sql`
        insert into platform.private_connector_versions (private_connector_id, org_id, version, document)
        values (gen_random_uuid(), ${o.org.id}, 99, '{}'::jsonb)`,
      "server",
    )
    expect(await codeOf(ownVersion)).toBe("42501")
  })

  it("should purge a version and its copies with the same content, by the host's command, journaled, never served again", async () => {
    const ns = "custom_purge"
    const purge = (version: number, apply: boolean, by?: string) =>
      purgeVersion(fx.admin, { slug: o.org.slug, namespace: ns, versions: [version], by, apply }).catch((error: Error) => error.message)
    const labelled = (label: string) => {
      const definition = erpDefinition(ns)
      definition.connector.label = label
      return definition
    }
    // 1 (A), 2 (B), 3 : retour à 1, même contenu que 1 ; 4 (C), servie.
    await savePrivateConnector(staff.db, staff.identity, labelled("A"))
    await savePrivateConnector(staff.db, staff.identity, labelled("B"))
    await restorePrivateConnector(staff.db, staff.identity, ns, 1)
    expect(await savePrivateConnector(staff.db, staff.identity, labelled("C"))).toMatchObject({ kind: "saved", view: { version: 4 } })

    expect(await purge(4, true, samEmail)).toMatch(/^la version 4 de custom_purge est servie : servez-en une autre d'abord/)
    expect(await purge(9, false)).toBe("custom_purge n'a pas de version 9")
    expect(await purge(1, false)).toMatchObject({ state: "would", requested: [1], versions: [1, 3], bytes: expect.any(Number) })
    expect(await purge(1, true, o.people.lea.email)).toMatch(/n'est pas un membre de l'équipe plateforme/)
    expect(await purge(1, true, samEmail)).toMatchObject({ state: "purged", requested: [1], versions: [1, 3] })
    expect(await purge(3, true, samEmail)).toMatchObject({ state: "already" })

    const read = await readPrivateConnector(lea.db, lea.identity, ns, 3)
    expect(read.document).toEqual({})
    expect(read.versions.filter((item) => item.purgedAt).map((item) => item.version)).toEqual([3, 1])
    expect(await codeOf(restorePrivateConnector(staff.db, staff.identity, ns, 1))).toBe("conflict")
    expect(await codeOf(restorePrivateConnector(staff.db, staff.identity, ns, 3))).toBe("conflict")

    // Une copie servie protège la version qu'elle reprend : 5 reprend 2, la purge de 2 est refusée.
    expect(await restorePrivateConnector(staff.db, staff.identity, ns, 2)).toMatchObject({ kind: "saved", view: { version: 5 } })
    expect(await purge(2, true, samEmail)).toMatch(/^la version 5, au même contenu que la version 2, de custom_purge est servie/)
    // Retiré, le connecteur laisse purger sa dernière version et ses copies ; un nouvel enregistrement le sert à la suivante.
    await removePrivateConnector(staff.db, staff.identity, ns)
    expect(await purge(2, true, samEmail)).toMatchObject({ state: "purged", versions: [2, 5] })
    expect(await savePrivateConnector(staff.db, staff.identity, erpDefinition(ns))).toMatchObject({ kind: "saved", view: { version: 6, removedAt: null } })

    const lines = await fx.admin<{ op: string; target: string; args: unknown }[]>`
      select op, target, args from platform.admin_journal where org_id = ${o.org.id} and tool = 'private_connector' and target like ${`private_connector:${ns} %`} order by id`
    expect(lines).toEqual([
      { op: "purge_version", target: `private_connector:${ns} v1,v3 purged`, args: { namespace: ns, requested: [1], versions: [1, 3] } },
      { op: "purge_version", target: `private_connector:${ns} v2,v5 purged`, args: { namespace: ns, requested: [2], versions: [2, 5] } },
    ])
  })

  it("should purge several versions at once, and name the unpurged versions that carry the same value at the place named", async () => {
    const ns = "custom_meme_valeur"
    const purge = (versions: number[], options: { place?: string; apply?: boolean } = {}) =>
      purgeVersion(fx.admin, { slug: o.org.slug, namespace: ns, versions, place: options.place, by: samEmail, apply: options.apply ?? false }).catch((error: Error) => error.message)
    // 1 : sans la valeur ; 2 : la valeur à une place ; 3 : la même, le libellé changé ; 4, servie : la même, libellé encore changé.
    const carrying = (label: string, value?: string) => {
      const definition = erpDefinition(ns)
      definition.connector.label = label
      if (value) Object.assign(definition.functions[0].call, { constants: { query: { format: value } } })
      return definition
    }
    const value = `v_${hex(8)}`
    await savePrivateConnector(staff.db, staff.identity, carrying("A"))
    await savePrivateConnector(staff.db, staff.identity, carrying("B", value))
    await savePrivateConnector(staff.db, staff.identity, carrying("C", value))
    expect(await savePrivateConnector(staff.db, staff.identity, carrying("D", value))).toMatchObject({ kind: "saved", view: { version: 4 } })
    const place = "functions.0.call.constants.query.format"
    // La purge de 2 seule purgerait 2 : 3 et la servie 4 portent la même valeur, ni 1 ni une autre place.
    const one = await purge([2], { place })
    expect(one).toMatchObject({ state: "would", requested: [2], versions: [2], place, sharing: [3, 4], served: 4 })
    expect(purgeLine(one as Parameters<typeof purgeLine>[0])).toContain(`même valeur à ${place}, non purgées : versions 3, 4 (servie)`)
    expect(JSON.stringify(one)).not.toContain(value)
    expect(await purge([2], { place: "connector.headers.X-Absent" })).toBe("la version 2 de custom_meme_valeur n'a aucune valeur à connector.headers.X-Absent")
    expect(await purge([2, 9])).toBe("custom_meme_valeur n'a pas de version 9")
    // 2 et 3 ensemble, en une ligne du journal ; la servie 4 reste à remplacer avant d'être purgée.
    expect(await purge([3, 2], { place, apply: true })).toMatchObject({ state: "purged", requested: [2, 3], versions: [2, 3], sharing: [4] })
    expect(await purge([2, 3])).toMatchObject({ state: "already" })
    expect(await purge([2, 4], { apply: true })).toMatch(/^la version 4 de custom_meme_valeur est servie/)
    const [line] = await fx.admin<{ target: string; args: unknown }[]>`
      select target, args from platform.admin_journal where org_id = ${o.org.id} and tool = 'private_connector' and target like ${`private_connector:${ns} %`}`
    expect(line).toEqual({ target: `private_connector:${ns} v2,v3 purged`, args: { namespace: ns, requested: [2, 3], versions: [2, 3] } })
  })

  it("should make a return wait for a purge that holds the connector, then read the state the purge left (db.tx in read committed)", async () => {
    const ns = "custom_attente"
    const second = erpDefinition(ns)
    second.connector.label = "ERP 2"
    await savePrivateConnector(staff.db, staff.identity, erpDefinition(ns))
    expect(await savePrivateConnector(staff.db, staff.identity, second)).toMatchObject({ kind: "saved", view: { version: 2 } })
    // La purge de 1 tient le verrou du connecteur (`for update`), ses écritures faites et pas encore validées : le retour
    // à 1 part alors, lit la version 1 non purgée (une lecture n'attend pas), puis attend le verrou à son écriture.
    let restoring: Promise<string | null> = Promise.resolve(null)
    const holding = {
      begin: <T>(work: (tx: typeof fx.admin) => Promise<T>) =>
        fx.admin.begin(async (tx) => {
          const done = await work(tx as never)
          const [{ pid }] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`
          restoring = codeOf(restorePrivateConnector(staff.db, staff.identity, ns, 1))
          const deadline = Date.now() + 10_000
          for (;;) {
            const [{ waiting }] = await fx.admin<{ waiting: boolean }[]>`
              select exists (select 1 from pg_catalog.pg_stat_activity where ${pid} = any (pg_catalog.pg_blocking_pids(pid))) as waiting`
            if (waiting) break
            if (Date.now() > deadline) throw new Error("the return never waited for the lock of the purge")
            await new Promise((resolve) => setTimeout(resolve, 20))
          }
          return done
        }),
    }
    expect(await purgeVersion(holding as never, { slug: o.org.slug, namespace: ns, versions: [1], by: samEmail, apply: true })).toMatchObject({ state: "purged", versions: [1] })
    // Le verrou rendu, le retour relit sa source dans l'état validé par la purge : purgée, refusée.
    expect(await restoring).toBe("conflict")
    const read = await readPrivateConnector(lea.db, lea.identity, ns)
    expect(read.versions.map((item) => [item.version, item.purgedAt !== null])).toEqual([
      [2, false],
      [1, true],
    ])
  })

  it("should read the source of a return again under lock: a purge between its check and its write refuses it", async () => {
    const ns = "custom_retour"
    const second = erpDefinition(ns)
    second.connector.label = "ERP 2"
    await savePrivateConnector(staff.db, staff.identity, erpDefinition(ns))
    expect(await savePrivateConnector(staff.db, staff.identity, second)).toMatchObject({ kind: "saved", view: { version: 2 } })
    // La purge de 1 passe pendant le contrôle du retour à 1, après sa lecture.
    resolution.during = () => purgeVersion(fx.admin, { slug: o.org.slug, namespace: ns, versions: [1], by: samEmail, apply: true })
    expect(await codeOf(restorePrivateConnector(staff.db, staff.identity, ns, 1))).toBe("conflict")
    expect(resolution.during).toBeNull()
    const read = await readPrivateConnector(lea.db, lea.identity, ns)
    expect(read).toMatchObject({ version: 2, label: "ERP 2" })
    expect(read.versions.map((item) => [item.version, item.purgedAt !== null])).toEqual([
      [2, false],
      [1, true],
    ])
  })
})
