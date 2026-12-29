// @vitest-environment node
// Export d'une organisation (`administration-et-cellule.md` § Export et import d'une organisation), sur une vraie base :
// la carte face au catalogue ; une organisation inventée A, semée dans chaque table, avec le Privé d'Ada hérité à
// plusieurs niveaux et un mot témoin dans tout ce qui le suit et dans chaque secret ; une organisation B, pleine d'un
// autre mot témoin, dont les personnes sont aussi celles de A. L'archive s'ouvre comme le fera son destinataire, par
// `gpg` et `tar`, et chaque octet du dossier est relu. Suite portable : le job `bare-postgres` la joue.
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { orgExportCommand } from "../../packages/plateforme/cli/org-export.mjs"
import { EXPORTED, LEFT } from "../../packages/plateforme/cli/org-map.mjs"
import { effectiveOwners, splitScopes } from "../../packages/plateforme/cli/org-scope.mjs"
import { ORG_TABLES } from "../../packages/plateforme/cli/org-tables.mjs"
import { seedEveryTable } from "../helpers/every-table"
import { filesOf, openpgpKey } from "../helpers/openpgp"
import { pendingMigrations, pendingReason, privateFolderPending, privateFolderSuite } from "../helpers/pending-migrations"
import { platformTables } from "../helpers/platform-tables"
import { hex } from "../helpers/plateforme"
import { seedPrivateSpace } from "../helpers/private-space"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

const privatePending = await privateFolderPending()
const SETUP_TIMEOUT = 240_000
const name = (suite: string) => privateFolderSuite(sqlConfigured ? suite : `${suite} (${SQL_SKIP_REASON})`, privatePending)

const PRIVATE_WORD = "Zyrtopaline"
const SECRET_WORD = "Quarvexion"
const OTHER_WORD = "Bolmifrange"
/** Une clé de forme connue, inventée, écrite par une personne dans une page partagée. */
const WRITTEN_KEY = `sk_live_${"a1B2".repeat(6)}`

type Run = { code: number; printed: string[]; out: string }

describe.skipIf(!sqlConfigured)(name("organisation export: the map against the database"), () => {
  it("should put every table and every column on the map, exported or left with its reason, and no secret column among the exported ones", async (ctx) => {
    const pending = await pendingMigrations()
    ctx.skip(pending.length > 0, pendingReason(pending))
    const tables = await platformTables()
    expect([...EXPORTED.map((table) => table.name), ...Object.keys(LEFT)].sort()).toEqual(ORG_TABLES.map((table) => table.name).sort())
    const placed = Object.fromEntries(EXPORTED.map((table) => [table.name, { columns: [...table.columns, ...Object.keys(table.excluded)].sort(), key: [...table.key].sort() }]))
    expect(placed).toEqual(Object.fromEntries(EXPORTED.map(({ name: table }) => [table, { columns: [...tables[table].columns].sort(), key: [...tables[table].primaryKey].sort() }])))
    const secret = /ciphertext|hash|token|secret|salt|linked_id|scopes|^(?:args|error|ctx|host|user_agent)$/
    expect(EXPORTED.flatMap((table) => table.columns.filter((column) => secret.test(column) && !(table.name === "org_domains" && column === "host")).map((column) => `${table.name}.${column}`))).toEqual([])
  })
})

describe.skipIf(!sqlConfigured)(name("organisation export"), () => {
  let fx: SqlFixtures
  let staff: SqlUser
  let a: SqlReferenceOrg
  let b: SqlReferenceOrg
  let ada: Awaited<ReturnType<typeof seedPrivateSpace>>
  let page: string
  let attached: string
  let otherIds: string[]
  let key: ReturnType<typeof openpgpKey>
  const objects = new Map<string, Buffer>()
  const store = { read: async (id: string) => objects.get(id) ?? null }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "exp-"))

  async function run(request: Record<string, unknown> = {}, connect: typeof postgres = postgres): Promise<Run> {
    const printed: string[] = []
    const out = path.join(work, hex(6))
    const code = await orgExportCommand({
      dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "",
      request: { slug: a.org.slug, out, by: staff.email, publicKey: key.publicKey, privateSpaces: false, dryRun: false, ...request },
      withoutStorage: false,
      env: {},
      print: (line) => printed.push(line),
      printError: (line) => printed.push(line),
      connect,
      store,
    })
    return { code, printed, out }
  }

  const rowsIn = (files: Record<string, Buffer>, table: string): Record<string, unknown>[] =>
    files[`donnees/${table}.jsonl`].toString().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  const manifestIn = (files: Record<string, Buffer>) => JSON.parse(files["manifeste.json"].toString())
  /** Où un mot apparaît, quelle que soit sa casse : noms et octets des fichiers. */
  const found = (files: Record<string, Buffer>, word: string) =>
    Object.entries(files).filter(([file, bytes]) => `${file}\n${bytes.toString("latin1")}`.toLowerCase().includes(word.toLowerCase())).map(([file]) => file)
  const exportLines = () =>
    fx.admin<{ ts: string; user_id: string; args: Record<string, unknown> }[]>`
      select to_json(ts) #>> '{}' as ts, user_id, args from platform.admin_journal where org_id = ${a.org.id} and method = 'cli' and op = 'export' order by id`

  beforeAll(async () => {
    key = openpgpKey()
    fx = createSqlFixtures()
    const { admin } = fx
    staff = await fx.createUser({ fullName: "Sol Équipe" })
    await fx.makeStaff(staff.id)
    a = await fx.buildReferenceOrg()
    b = await fx.buildReferenceOrg(a.people)
    ;({ page, file: attached } = await seedEveryTable(fx, a, staff))
    const other = await seedEveryTable(fx, b, staff, OTHER_WORD)
    ada = await seedPrivateSpace(fx, a, { who: "ada", word: PRIVATE_WORD, faq: `Une clé oubliée :\n${WRITTEN_KEY}` })
    await seedPrivateSpace(fx, b, { who: "ada", word: OTHER_WORD })
    // Un mot témoin dans chaque secret que oto enregistre.
    await admin`update platform.accounts set secret_ciphertext = ${SECRET_WORD}, secret_origin = ${SECRET_WORD}, token_ciphertext = ${SECRET_WORD}, linked_id = ${SECRET_WORD} || left(id::text, 8), granted_scopes = ${[SECRET_WORD]} where org_id = ${a.org.id}`
    await admin`update platform.private_connector_applications set client_secret_ciphertext = ${`v2:${SECRET_WORD}`} where org_id = ${a.org.id}`
    await admin`update platform.host_apis set refused_address = ${`https://${SECRET_WORD}.example.test`}, etag = ${SECRET_WORD}, address = 'https://api.example.test/openapi.json', document = '{"openapi": "3.1.0"}'::jsonb, version = '1', served_at = now() where org_id = ${a.org.id}`
    for (const id of ada.files) objects.set(`${a.org.id}/${id}`, Buffer.from(PRIVATE_WORD))
    objects.set(`${a.org.id}/${attached}`, Buffer.from([0, 1, 255]))
    objects.set(`${b.org.id}/${other.file}`, Buffer.from(OTHER_WORD))
    // Tout identifiant que porte une ligne de B et aucune de A, hors des personnes.
    const uuids = async (org: SqlReferenceOrg) => {
      const ids = new Set<string>()
      for (const table of ORG_TABLES) {
        const where = table.parent ? admin`${admin(table.parent.column)} in (select id from ${admin(`platform.${table.parent.table}`)} where org_id = ${org.org.id})` : admin`${admin(table.name === "orgs" ? "id" : "org_id")} = ${org.org.id}`
        const rows = await admin<{ line: string }[]>`select to_jsonb(t)::text as line from ${admin(`platform.${table.name}`)} t where ${where}`
        for (const { line } of rows) for (const [id] of line.matchAll(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g)) ids.add(id)
      }
      return ids
    }
    const mine = await uuids(a)
    otherIds = [...(await uuids(b))].filter((id) => !mine.has(id))
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    key?.close()
    fs.rmSync(work, { recursive: true, force: true })
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  it("should judge a page on its effective owner, inherited from any depth, and stop on a page whose owner cannot be computed", async () => {
    const back = new Error("rollback")
    const seen: Record<string, unknown> = {}
    await fx.admin
      .begin(async (tx) => {
        await tx`set local lock_timeout = '10s'`
        // Un propriétaire laissé vide sous un ancêtre qui le porte : la base l'écrit aujourd'hui sur chaque page, la commande ne s'y fie pas.
        await tx`alter table platform.nodes drop constraint nodes_owner_written_check`
        await tx`alter table platform.nodes drop constraint nodes_root_owner_check`
        await tx`alter table platform.nodes disable trigger user`
        await tx`update platform.nodes set owner_kind = null, owner_user_id = null where id in ${tx(ada.nodes.slice(1))}`
        const owners = await effectiveOwners(tx as unknown as postgres.Sql, a.org.id)
        seen.inherited = ada.nodes.map((id) => owners.find((row) => row.id === id)?.person)
        const { shared } = await splitScopes(tx as unknown as postgres.Sql, a.org.id)
        seen.leaked = ada.nodes.filter((id) => shared.nodes.includes(id))
        await tx`update platform.nodes set owner_kind = null where org_id = ${a.org.id} and path = 'guide'`
        await tx`update platform.nodes set owner_kind = null, owner_team_id = null where id = ${a.nodes.contexte}`
        seen.stopped = await splitScopes(tx as unknown as postgres.Sql, a.org.id).catch((error: Error) => error.message)
        throw back
      })
      .catch((error) => {
        if (error !== back) throw error
      })
    expect(seen).toEqual({
      inherited: ada.nodes.map(() => a.people.ada.id),
      leaked: [],
      stopped: "le propriétaire d'une page ne se calcule pas : rien n'est exporté, son contenu pourrait être privé",
    })
  })

  it("should export the organisation whole, encrypted, without a private word, a secret or anything of another organisation", async () => {
    const { code, printed, out } = await run()
    expect({ code, printed: printed.slice(1, -2) }).toMatchObject({ code: 0, printed: [expect.stringMatching(/^ {2}organisation\.tar\.gpg : \d+ ligne/)] })
    expect(fs.readdirSync(out)).toEqual(["organisation.tar.gpg"])
    expect({ dir: fs.statSync(out).mode & 0o777, file: fs.statSync(path.join(out, "organisation.tar.gpg")).mode & 0o777, left: fs.existsSync(`${out}.partiel`) }).toEqual({ dir: 0o700, file: 0o600, left: false })
    const files = filesOf(key.open(path.join(out, "organisation.tar.gpg")))

    // Rien de privé, aucun secret, rien de l'autre organisation ; un mot présent, pour que la recherche ait un sens.
    expect(found(files, "Offre tarifaire")).toContain("donnees/nodes.jsonl")
    // L'adresse d'un lien reste telle que les lecteurs de la page partagée la voient ; aucune page privée n'y est nommée.
    expect({ private: found(files, PRIVATE_WORD), secret: found(files, SECRET_WORD), other: found(files, OTHER_WORD) }).toEqual({ private: [], secret: [], other: [] })
    const whole = Object.values(files).map((bytes) => bytes.toString("latin1")).join("\n")
    expect(otherIds.length).toBeGreaterThan(30)
    expect(otherIds.filter((id) => whole.includes(id))).toEqual([])
    expect([...ada.nodes, ...ada.files, ada.account].filter((id) => whole.includes(id))).toEqual([])

    // Les comptes du manifeste, chaque empreinte, et une ligne par table hors de celles que le Privé vide.
    const manifest = manifestIn(files)
    const counted = Object.fromEntries(Object.keys(manifest.lignes).map((table) => [table, rowsIn(files, table).length]))
    expect(manifest.lignes).toEqual(counted)
    expect(Object.entries(counted).filter(([, count]) => count === 0)).toEqual([])
    expect(Object.keys(manifest.lignes).sort()).toEqual(EXPORTED.map((table) => table.name).filter((table) => table !== "feedback").sort())
    const sealed = Object.fromEntries(Object.entries(files).filter(([file]) => file !== "manifeste.json").map(([file, bytes]) => [file, { sha256: createHash("sha256").update(bytes).digest("hex"), octets: bytes.length }]))
    expect(manifest.fichiers).toEqual(sealed)
    // Les espaces privés sont comptés, sans nom : celui de chaque membre et celui d'Ada.
    expect(manifest.laisse).toMatchObject({ espaces_prives: 5, comptes_personnels: 1, retours_non_montres: 1 })
    const [independent] = await fx.admin<{ nodes: number; blocks: number; journal: number }[]>`
      select (select count(*)::int from platform.nodes where org_id = ${a.org.id} and owner_kind <> 'user') as nodes,
             (select count(*)::int from platform.blocks x join platform.nodes n on n.id = x.node_id where n.org_id = ${a.org.id} and n.owner_kind <> 'user') as blocks,
             (select count(*)::int from platform.journal where org_id = ${a.org.id}) as journal`
    expect({ nodes: counted.nodes, blocks: counted.blocks, journal: counted.journal }).toEqual(independent)

    const [link] = await fx.admin<{ target_node_id: string }[]>`select target_node_id from platform.links where source_node_id = ${a.nodes.faq}`
    expect(link.target_node_id).toBe(ada.nodes[1])

    // Fichier joint, références coupées, journaux, personnes.
    expect(files[`fichiers/${attached}`]).toEqual(Buffer.from([0, 1, 255]))
    expect(rowsIn(files, "nodes").find((row) => row.id === ada.shared)).toMatchObject({ parent_id: null, title: "Page partagée" })
    expect(rowsIn(files, "links").filter((row) => row.source_node_id === a.nodes.faq)).toEqual([expect.objectContaining({ target_node_id: null })])
    const journal = rowsIn(files, "journal")
    expect(journal.filter((row) => row.target !== null).map((row) => row.target)).toEqual([])
    expect(Object.keys(journal[0]).sort()).toEqual(["called", "duration_ms", "is_error", "method", "org_id", "target", "team_id", "tool", "ts", "user_id"])
    const people = files["personnes.jsonl"].toString().trim().split("\n").map((line) => JSON.parse(line))
    expect(people.find((person) => person.id === a.people.ada.id)).toEqual({ id: a.people.ada.id, membre: true, nom: "Ada Martin", adresse: a.people.ada.email })
    expect(people.find((person) => person.id === staff.id)).toEqual({ id: staff.id, membre: false, nom: null, adresse: null })

    // Ce que la notice et le manifeste disent des secrets, et la clé écrite dans une page, comptée sans être située.
    const said = "Les secrets enregistrés par oto n’y sont pas ; ceux écrits dans vos contenus y sont, changez-les."
    expect(files["LISEZ-MOI.md"].toString()).toContain(said)
    expect(manifest.secrets).toEqual({ avis: said, formes_reconnues_dans_les_contenus: 2 })
    expect([printed.join("\n"), JSON.stringify(manifest), files["LISEZ-MOI.md"].toString()].filter((text) => text.includes(WRITTEN_KEY))).toEqual([])
  })

  it("should keep a journal target only when it named an exported page at the time, and a called function only in a known namespace", async () => {
    await fx.admin`update platform.nodes set created_at = now() - interval '2 days' where id = ${page}`
    await fx.admin`update platform.node_aliases set created_at = now() - interval '1 day' where node_id = ${page}`
    const at = (days: number) => new Date(Date.now() - days * 86_400_000)
    const lines: [Date, string | null][] = [[at(0.5), "ventes/offre"], [at(1.5), "ventes/offre"], [at(0.5), "ventes/offre_ancienne"], [at(1.5), "ventes/offre_ancienne"], [at(0.5), "mail.create_draft"], [at(0.5), "custom_erp.lire"], [at(0.5), "prenom.nom"]]
    const tool = `t_${hex(3)}`
    for (const [ts, target] of lines) await fx.admin`insert into platform.journal (ts, org_id, user_id, method, tool, target) values (${ts}, ${a.org.id}, ${a.people.lea.id}, 'tools/call', ${tool}, ${target})`
    const { out } = await run()
    const kept = rowsIn(filesOf(key.open(path.join(out, "organisation.tar.gpg"))), "journal").filter((row) => row.tool === tool)
    expect(kept.map((row) => row.target).filter(Boolean).sort()).toEqual(["ventes/offre", "ventes/offre_ancienne"])
    expect(kept.map((row) => row.called).filter(Boolean).sort()).toEqual(["custom_erp.lire", "mail.create_draft"])
  })

  it("should write the journal line before the reading opens, and read nothing when it cannot", async () => {
    let opened = 0
    const counting = ((url: string, options: postgres.Options<Record<string, never>>) => {
      opened += 1
      return postgres(url, options)
    }) as unknown as typeof postgres
    const before = await exportLines()
    const refused = await run({ by: a.people.ada.email }, counting)
    expect({ code: refused.code, printed: refused.printed, opened, out: fs.existsSync(refused.out), partial: fs.existsSync(`${refused.out}.partiel`) }).toEqual({
      code: 1,
      printed: [`org export : --by : ${a.people.ada.email} n'est pas un membre de l'équipe plateforme (platform_staff)`],
      opened: 1,
      out: false,
      partial: false,
    })
    expect(await exportLines()).toEqual(before)
    const { out } = await run({ reason: "Fin de contrat", request: "Courrier 12" })
    const [first, last] = (await exportLines()).slice(before.length)
    const manifest = manifestIn(filesOf(key.open(path.join(out, "organisation.tar.gpg"))))
    expect(Date.parse(first.ts)).toBeLessThan(Date.parse(manifest.instantane))
    expect({ first, last }).toMatchObject({
      first: { user_id: staff.id, args: { phase: "debut", essai: false, espaces_prives: false, motif: "Fin de contrat", demande: "Courrier 12" } },
      last: { args: { phase: "fin", archives: 1, fichiers_absents: 0 } },
    })
  })

  it("should refuse private spaces without a reason, a request or an author, and any export without its key, before any connection", async () => {
    const never = (() => {
      throw new Error("connected")
    }) as unknown as typeof postgres
    const full = { privateSpaces: true, reason: "Demande", request: "Courrier 12" }
    const said = async (request: Record<string, unknown>) => (await run(request, never)).printed.join()
    const attend = "org export : --private-spaces attend --reason <motif>, --request <référence de la demande> et --by <email>"
    expect(await Promise.all([{ ...full, reason: " " }, { ...full, request: undefined }, { ...full, by: undefined, dryRun: true }].map(said))).toEqual([attend, attend, attend])
    expect(await said({ publicKey: undefined })).toBe("org export : attend --out <dossier>, --by <email> et --public-key <fichier>, ou --dry-run")
    expect(await said({ publicKey: key.privateKey })).toContain("--public-key porte une clé privée")
    expect(await said({ out: work })).toContain("existe déjà")
  })

  it("should put each person's private content in an archive of their own, and the organisation's archive stays without it", async () => {
    const { code, out } = await run({ privateSpaces: true, reason: "Demande", request: "Courrier 12" })
    const mine = `prive-${a.people.ada.id}.tar.gpg`
    expect(code).toBe(0)
    expect(fs.readdirSync(out).sort()).toEqual(["organisation.tar.gpg", ...Object.values(a.people).map((person) => `prive-${person.id}.tar.gpg`)].sort())
    const files = filesOf(key.open(path.join(out, mine)))
    expect(found(filesOf(key.open(path.join(out, "organisation.tar.gpg"))), PRIVATE_WORD)).toEqual([])
    // Le mot témoin est dans chaque table qui suit une page, et dans chaque fichier joint.
    expect(found(files, PRIVATE_WORD).sort()).toEqual(
      [...["accounts", "blocks", "comments", "files", "node_aliases", "node_drafts", "node_origins", "node_versions", "nodes", "row_origins", "sim_outbox"].map((table) => `donnees/${table}.jsonl`), ...ada.files.map((id) => `fichiers/${id}`)].sort(),
    )
    expect(manifestIn(files)).toMatchObject({ contenu: "espace-prive", personne: a.people.ada.id })
    expect(found(filesOf(key.open(path.join(out, `prive-${a.people.lea.id}.tar.gpg`))), PRIVATE_WORD)).toEqual([])
  })

  it("should only count on a dry run, on the journal when it touches private spaces", async () => {
    const before = (await exportLines()).length
    const plain = await run({ dryRun: true, out: undefined, by: undefined, publicKey: undefined })
    expect({ code: plain.code, lines: (await exportLines()).length }).toEqual({ code: 0, lines: before })
    const touched = await run({ dryRun: true, privateSpaces: true, reason: "Demande", request: "Courrier 12" })
    expect({ code: touched.code, lines: (await exportLines()).length, last: touched.printed.at(-1), out: fs.existsSync(touched.out) }).toEqual({
      code: 0,
      lines: before + 1,
      last: expect.stringMatching(/^ {2}avec --private-spaces : 5 archive\(s\) de plus, une par personne, \d+ ligne\(s\)$/),
      out: false,
    })
    expect([...plain.printed, ...touched.printed].join("\n")).not.toContain(PRIVATE_WORD)
  })

  it("should name an attached file missing from the storage and end in partial failure, and leave nothing in clear after a failure", async () => {
    const id = `${a.org.id}/${attached}`
    const bytes = objects.get(id) as Buffer
    objects.delete(id)
    const partial = await run()
    expect({ code: partial.code, last: partial.printed.at(-1) }).toEqual({ code: 1, last: "org export : incomplet, 1 fichier(s) joint(s) absent(s) du stockage, nommés au manifeste." })
    expect(manifestIn(filesOf(key.open(path.join(partial.out, "organisation.tar.gpg")))).fichiers_absents_du_stockage).toEqual([attached])
    objects.set(id, bytes)
    const read = store.read
    store.read = () => Promise.reject(new Error("storage GET answered HTTP 500"))
    const failed = await run().finally(() => (store.read = read))
    expect({ code: failed.code, printed: failed.printed, left: fs.readdirSync(work).filter((entry) => entry.startsWith(path.basename(failed.out))) }).toEqual({ code: 1, printed: ["org export : storage GET answered HTTP 500"], left: [] })
  })
})
