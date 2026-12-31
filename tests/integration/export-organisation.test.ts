// @vitest-environment node
// Export d'une organisation (`administration-et-cellule.md` § Export et import d'une organisation), sur une vraie base :
// la carte face au catalogue ; une organisation inventée A, semée dans chaque table, avec le Privé d'Ada hérité à
// plusieurs niveaux et un mot témoin dans tout ce qui le suit et dans chaque secret ; une organisation B, pleine d'un
// autre mot témoin, dont les personnes sont aussi celles de A. L'archive s'ouvre comme le fera son destinataire, par
// `gpg` et `tar`, et chaque octet du dossier est relu. Suite portable : le job `bare-postgres` la joue.
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { openSealer } from "../../packages/plateforme/cli/org-archive.mjs"
import { STARTED_KEY, startedMethod } from "../../packages/plateforme/server/journal-marks"
import { orgExportCommand } from "../../packages/plateforme/cli/org-export.mjs"
import { FIELDS, PEOPLE_FIELDS, PRIVATE_FIELDS } from "../../packages/plateforme/cli/org-fields.mjs"
import { fieldsDocument } from "../../packages/plateforme/cli/org-format.mjs"
import { EXPORTED, LEFT, OWN } from "../../packages/plateforme/cli/org-map.mjs"
import { effectiveOwners, splitScopes } from "../../packages/plateforme/cli/org-scope.mjs"
import { ORG_TABLES } from "../../packages/plateforme/cli/org-tables.mjs"
import { exportedSends } from "../../packages/plateforme/server/connectors/exported-sends"
import { forgetAgreementsOf } from "../helpers/accords"
import { seedEveryTable } from "../helpers/every-table"
import { filesOf, openpgpKey, WINDOWS } from "../helpers/openpgp"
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
/** Le mot témoin du Privé de Léa. */
const LEA_WORD = "Grimolane"
/** Une clé de forme connue, inventée, écrite par une personne dans une page partagée. */
const WRITTEN_KEY = `sk_live_${"a1B2".repeat(6)}`

type Run = { code: number; printed: string[]; out: string }

describe.skipIf(!sqlConfigured)(name("organisation export: the map against the database"), () => {
  it("should put every table and every column on the map, exported or left with its reason, and no secret column among the exported ones", async (ctx) => {
    const pending = await pendingMigrations()
    ctx.skip(pending.length > 0, pendingReason(pending))
    const tables = await platformTables()
    expect([...EXPORTED.map((table) => table.name), ...Object.keys(LEFT)].sort()).toEqual(ORG_TABLES.map((table) => table.name).sort())
    // Une table que seule l'archive d'une personne porte est laissée par celle de l'organisation.
    expect(OWN.map((table) => table.name).filter((table) => !(table in LEFT))).toEqual([])
    const mapped = [...EXPORTED, ...OWN]
    const placed = Object.fromEntries(mapped.map((table) => [table.name, { columns: [...table.columns, ...Object.keys(table.excluded)].sort(), key: [...table.key].sort() }]))
    expect(placed).toEqual(Object.fromEntries(mapped.map(({ name: table }) => [table, { columns: [...tables[table].columns].sort(), key: [...tables[table].primaryKey].sort() }])))
    const secret = /ciphertext|hash|token|secret|salt|linked_id|scopes|provider_grant|^terms_|^(?:args|error|ctx|host|user_agent)$/
    expect(mapped.flatMap((table) => table.columns.filter((column) => secret.test(column) && !(table.name === "org_domains" && column === "host")).map((column) => `${table.name}.${column}`))).toEqual([])
  })
})

describe.skipIf(!sqlConfigured)(name("organisation export"), () => {
  let fx: SqlFixtures
  let staff: SqlUser
  let a: SqlReferenceOrg
  let b: SqlReferenceOrg
  let ada: Awaited<ReturnType<typeof seedPrivateSpace>>
  let lea: Awaited<ReturnType<typeof seedPrivateSpace>>
  /** Une page d'Ada rangée sous le dossier privé de Léa. */
  let guest: string
  let page: string
  let attached: string
  let otherIds: string[]
  /** Les envois et les accords de A : aucun identifiant ne sort. */
  let neverIds: string[]
  /** La clé de l'organisation, celle d'Ada, celle de Léa. */
  let key: ReturnType<typeof openpgpKey>
  let adaKey: ReturnType<typeof openpgpKey>
  let leaKey: ReturnType<typeof openpgpKey>
  const objects = new Map<string, Buffer>()
  const store = { read: async (id: string) => objects.get(id) ?? null }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "exp-"))

  async function run(request: Record<string, unknown> = {}, connect: typeof postgres = postgres): Promise<Run> {
    const printed: string[] = []
    const out = path.join(work, hex(6))
    const code = await orgExportCommand({
      dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "",
      request: { slug: a.org.slug, out, by: staff.email, publicKey: key.publicKey, contact: "contact@example.test", dryRun: false, ...request },
      withoutStorage: false,
      env: {},
      print: (line) => printed.push(line),
      printError: (line) => printed.push(line),
      connect,
      store,
      // Comme un script de l'hôte (`exportOrganization`) : la commande seule refuse l'archive d'une personne qui a des envois.
      hosted: exportedSends,
    })
    return { code, printed, out }
  }

  const rowsIn = (files: Record<string, Buffer>, table: string): Record<string, unknown>[] =>
    files[`donnees/${table}.jsonl`].toString().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  const manifestIn = (files: Record<string, Buffer>) => JSON.parse(files["manifeste.json"].toString())
  /** Où un mot apparaît, quelle que soit sa casse : noms et octets des fichiers. */
  const found = (files: Record<string, Buffer>, word: string) =>
    Object.entries(files).filter(([file, bytes]) => `${file}\n${bytes.toString("latin1")}`.toLowerCase().includes(word.toLowerCase())).map(([file]) => file)
  /** La demande de l'espace privé d'Ada, vers sa clé. */
  const adaRequest = () => ({ privateSpace: a.people.ada.email, publicKey: adaKey.publicKey, reason: "Demande", request: "Courrier 12" })
  const exportLines = () =>
    fx.admin<{ ts: string; user_id: string; args: Record<string, unknown> }[]>`
      select to_json(ts) #>> '{}' as ts, user_id, args from platform.admin_journal where org_id = ${a.org.id} and method = 'cli' and op = 'export' order by id`

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    // Les envois semés portent un chiffré illisible : chaque lecture le dit au log.
    vi.spyOn(console, "error").mockImplementation(() => {})
    ;[key, adaKey, leaKey] = [openpgpKey(), openpgpKey(), openpgpKey()]
    fx = createSqlFixtures()
    const { admin } = fx
    staff = await fx.createUser({ fullName: "Sol Équipe" })
    await fx.makeStaff(staff.id)
    a = await fx.buildReferenceOrg()
    b = await fx.buildReferenceOrg(a.people)
    ;({ page, file: attached } = await seedEveryTable(fx, a, staff))
    const other = await seedEveryTable(fx, b, staff, OTHER_WORD)
    lea = await seedPrivateSpace(fx, a, { who: "lea", word: LEA_WORD })
    guest = await fx.createNode(a.org.id, { parentId: lea.nodes[1], path: `ventes/coffre_${LEA_WORD.toLowerCase()}/dessous/visite`, title: "Visite", summary: "Visite.", ownerKind: "user", ownerUserId: a.people.ada.id })
    ada = await seedPrivateSpace(fx, a, { who: "ada", word: PRIVATE_WORD, faq: `Une clé oubliée :\n${WRITTEN_KEY}` })
    await fx.publishBlocks(ada.nodes[0], [{ type: "paragraph", text: PRIVATE_WORD }], { links: [{ block: 0, path: `ventes/coffre_${LEA_WORD.toLowerCase()}/dessous` }] })
    await seedPrivateSpace(fx, b, { who: "ada", word: OTHER_WORD })
    // Un mot témoin dans chaque secret que oto enregistre.
    await admin`update platform.accounts set secret_ciphertext = ${SECRET_WORD}, secret_origin = ${SECRET_WORD}, token_ciphertext = ${SECRET_WORD}, linked_id = ${SECRET_WORD} || left(id::text, 8), granted_scopes = ${[SECRET_WORD]}, provider_grant = ${SECRET_WORD} where org_id = ${a.org.id}`
    await admin`update platform.private_connector_applications set client_secret_ciphertext = ${`v2:${SECRET_WORD}`} where org_id = ${a.org.id}`
    await admin`update platform.host_apis set refused_address = ${`https://${SECRET_WORD}.example.test`}, etag = ${SECRET_WORD}, address = 'https://api.example.test/openapi.json', document = '{"openapi": "3.1.0"}'::jsonb, version = '1', served_at = now() where org_id = ${a.org.id}`
    // Un envoi et un accord pour chaque compte, partagé ou personnel : empreinte, message, adresse et texte portent le mot des secrets. Le
    // destinataire est nul : illisible, il rendrait l'archive incomplète (`envois-dans-l-archive.test.ts`).
    await admin`
      insert into platform.connector_sends (id, org_id, user_id, account_id, connector, linked_id, function, kind, target_digest, target_ciphertext, message_ciphertext, reserved_at)
      select gen_random_uuid(), org_id, coalesce(owner_user_id, ${a.people.claire.id}), id, connector, ${SECRET_WORD}, 'mail.send', 'reply', ${SECRET_WORD}, null, ${SECRET_WORD}, now() from platform.accounts where org_id = ${a.org.id}`
    await admin`insert into platform.terms_texts (connector, version, content) values ('mail', ${SECRET_WORD}, ${admin.json({ text: SECRET_WORD })}) on conflict do nothing`
    await admin`
      with g as (insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale)
        select ${a.people.ada.id}, ${`${SECRET_WORD}@example.invalid`}, ${a.org.id}, 'mail', ${SECRET_WORD}, ${[SECRET_WORD]}::text[], 'fr' returning id)
      update platform.accounts set terms_version = ${SECRET_WORD}, terms_accepted_at = now(), terms_agreements = array[g.id] from g where org_id = ${a.org.id}`
    neverIds = (await admin<{ id: string }[]>`select id from platform.connector_sends where org_id = ${a.org.id} union all select id from platform.terms_agreements where org_id = ${a.org.id}`).map((row) => row.id)
    // Le relevé : un appel d'Ada par son compte personnel, arrêté, et un appel de Léa en cours. Les consultations : une page partagée lue par trois
    // personnes un jour et par deux un autre, une page lue par trois à des jours différents, une page privée lue par trois. Les retours : ceux d'Ada, dans les deux organisations.
    await admin`
      insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, settled_from, expires_at, settled_at, client_key_bypassed)
      values (gen_random_uuid(), ${a.org.id}, ${a.people.ada.id}, ${ada.account}, 'mail', 'mail.ada', 'requests', 71234, 3, 'settled', 'worst_case', now(), now(), true),
             (gen_random_uuid(), ${a.org.id}, ${a.people.lea.id}, ${ada.account}, 'mail', 'mail.lea', 'requests', 71234, 71234, 'held', null, now() + interval '1 hour', null, false)`
    await admin`
      insert into platform.node_views (org_id, node_id, user_id, day, views)
      values (${a.org.id}, ${page}, ${a.people.ada.id}, '2026-03-02', 4), (${a.org.id}, ${page}, ${a.people.lea.id}, '2026-03-02', 5), (${a.org.id}, ${a.nodes.faq}, ${a.people.ada.id}, '2026-03-02', 6), (${a.org.id}, ${a.nodes.faq}, ${a.people.lea.id}, '2026-03-03', 7), (${a.org.id}, ${a.nodes.faq}, ${a.people.claire.id}, '2026-03-04', 8),
             (${a.org.id}, ${page}, ${a.people.claire.id}, '2026-03-02', 1), (${a.org.id}, ${page}, ${a.people.claire.id}, '2026-03-05', 1), (${a.org.id}, ${page}, ${a.people.lea.id}, '2026-03-05', 1),
             (${a.org.id}, ${ada.nodes[0]}, ${a.people.ada.id}, '2026-03-02', 6), (${a.org.id}, ${ada.nodes[0]}, ${a.people.lea.id}, '2026-03-02', 6), (${a.org.id}, ${ada.nodes[0]}, ${a.people.claire.id}, '2026-03-02', 6)`
    await admin`insert into platform.feedback (org_id, user_id, type, text, number) values (${a.org.id}, ${a.people.ada.id}, 'gap', ${PRIVATE_WORD}, 0), (${b.org.id}, ${a.people.ada.id}, 'gap', ${OTHER_WORD}, 0)`
    for (const id of ada.files) objects.set(`${a.org.id}/${id}`, Buffer.from(PRIVATE_WORD))
    for (const id of lea.files) objects.set(`${a.org.id}/${id}`, Buffer.from(LEA_WORD))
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
    for (const pair of [key, adaKey, leaKey]) pair?.close()
    fs.rmSync(work, { recursive: true, force: true })
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    if (fx) await forgetAgreementsOf(fx.admin, [a, b].filter(Boolean).map((org) => org.org.id))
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
    expect({ dir: fs.statSync(out).mode & 0o777, file: fs.statSync(path.join(out, "organisation.tar.gpg")).mode & 0o777, left: fs.existsSync(`${out}.partiel`) }).toEqual({ dir: WINDOWS ? expect.any(Number) : 0o700, file: WINDOWS ? expect.any(Number) : 0o600, left: false })
    const files = filesOf(key.open(path.join(out, "organisation.tar.gpg")))

    // Rien de privé, aucun secret, rien de l'autre organisation ; un mot présent, pour que la recherche ait un sens.
    expect(found(files, "Offre tarifaire")).toContain("donnees/nodes.jsonl")
    expect({ private: [...found(files, PRIVATE_WORD), ...found(files, LEA_WORD)], secret: found(files, SECRET_WORD), other: found(files, OTHER_WORD) }).toEqual({ private: [], secret: [], other: [] })
    const whole = Object.values(files).map((bytes) => bytes.toString("latin1")).join("\n")
    expect(otherIds.length).toBeGreaterThan(30)
    expect(otherIds.filter((id) => whole.includes(id))).toEqual([])
    expect({ seeded: neverIds.length > 3, told: neverIds.filter((id) => whole.includes(id)) }).toEqual({ seeded: true, told: [] })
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
    expect(manifest.laisse).toMatchObject({ espaces_prives: 5, comptes_personnels: 2, retours_non_montres: 2 })
    const [independent] = await fx.admin<{ nodes: number; blocks: number; journal: number }[]>`
      select (select count(*)::int from platform.nodes where org_id = ${a.org.id} and owner_kind <> 'user') as nodes,
             (select count(*)::int from platform.blocks x join platform.nodes n on n.id = x.node_id where n.org_id = ${a.org.id} and n.owner_kind <> 'user') as blocks,
             (select count(*)::int from platform.journal where org_id = ${a.org.id}) as journal`
    expect({ nodes: counted.nodes, blocks: counted.blocks, journal: counted.journal }).toEqual(independent)

    const [link] = await fx.admin<{ target_node_id: string }[]>`select target_node_id from platform.links where source_node_id = ${a.nodes.faq}`
    expect(link.target_node_id).toBe(ada.nodes[1])

    // Fichier joint, références coupées, journaux, personnes.
    expect(files[`fichiers/${attached}`]).toEqual(Buffer.from([0, 1, 255]))
    expect(rowsIn(files, "nodes").find((row) => row.id === ada.shared)).toMatchObject({ parent_id: null, path: "partagee_2", title: "Page partagée" })
    // Une adresse ne dit que des dossiers exportés : la fin suit, le lien et le journal la reprennent, l'ancienne adresse d'une page sortie du Privé n'y est pas.
    expect(rowsIn(files, "nodes").filter((row) => String(row.path).startsWith("partagee")).map((row) => row.path).sort()).toEqual(["partagee", "partagee/suite", "partagee_2", "partagee_2/suite"])
    expect(rowsIn(files, "links").filter((row) => row.source_node_id === ada.shared).map((row) => row.target_path)).toEqual(["partagee_2/suite"])
    expect(rowsIn(files, "links").filter((row) => row.source_node_id === a.nodes.faq)).toEqual([])
    // Des six sources de la page partagée, quatre mènent à du Privé : les deux autres seules partent, leur rang recompté.
    expect(await fx.admin`select 1 from platform.citations where node_id = ${a.nodes.faq}`).toHaveLength(6)
    expect(rowsIn(files, "citations").filter((row) => row.node_id === a.nodes.faq).map((row) => [row.position, row.target_url])).toEqual([[1, "https://sources.example.test/lea"], [2, "https://sources.example.test/ada"]])
    expect(rowsIn(files, "citations").filter((row) => row.node_id === ada.nodes[1])).toEqual([])
    expect(rowsIn(files, "citations").find((row) => row.target_file_id === attached)).toMatchObject({ state: "published", position: 2, dated_on: "2026-03-04" })
    expect(rowsIn(files, "nodes").find((row) => row.id === ada.moved)).toMatchObject({ path: "ventes/sortie_ada" })
    expect(rowsIn(files, "node_aliases").map((row) => row.old_path)).toEqual(["support/offre"])
    const journal = rowsIn(files, "journal")
    expect(journal.filter((row) => row.target !== null).map((row) => row.target).sort()).toEqual(["partagee", "partagee_2", "ventes/sortie_ada", "ventes/sortie_lea"])
    expect(Object.keys(journal[0]).sort()).toEqual(["called", "duration_ms", "is_error", "method", "org_id", "target", "team_id", "tool", "ts", "user_id"])
    const people = files["personnes.jsonl"].toString().trim().split("\n").map((line) => JSON.parse(line))
    expect(people.find((person) => person.id === a.people.ada.id)).toEqual({ id: a.people.ada.id, membre: true, nom: "Ada Martin", adresse: a.people.ada.email })
    expect(people.find((person) => person.id === staff.id)).toEqual({ id: staff.id, membre: false, nom: null, adresse: null })

    // Ce que la notice et le manifeste disent des secrets, et la clé écrite dans une page, comptée sans être située.
    const said = "Les secrets enregistrés par oto n’y sont pas ; ceux écrits dans vos contenus y sont, changez-les."
    expect(files["LISEZ-MOI.md"].toString()).toContain(said)
    // Les fichiers que l'export laisse (temporaires, envoi inachevé) sont annoncés.
    expect(manifest.laisse.fichiers).toMatch(/^Les fichiers temporaires.*n’est pas allé au bout\.$/)
    expect(files["LISEZ-MOI.md"].toString()).toContain(`- ${manifest.laisse.fichiers}`)
    expect(manifest.secrets).toEqual({ avis: said, formes_reconnues_dans_les_contenus: 2 })
    expect([printed.join("\n"), JSON.stringify(manifest), files["LISEZ-MOI.md"].toString()].filter((text) => text.includes(WRITTEN_KEY))).toEqual([])
  })

  it("should describe every field it writes, under the type the database gives it", async () => {
    const files = filesOf(key.open(path.join((await run()).out, "organisation.tar.gpg")))
    const written = Object.keys(manifestIn(files).lignes)
    const { version } = JSON.parse(fs.readFileSync("packages/plateforme/package.json", "utf8")) as { version: string }
    expect(files["CHAMPS.md"].toString()).toBe(fieldsDocument({ tables: written, sends: false, kind: "organisation", version, snapshot: manifestIn(files).instantane }))
    // Chaque ligne écrite porte exactement les champs décrits, dans leur ordre.
    for (const table of written) for (const row of rowsIn(files, table)) expect({ table, fields: Object.keys(row) }).toEqual({ table, fields: Object.keys(FIELDS[table]) })
    for (const line of files["personnes.jsonl"].toString().trim().split("\n")) expect(Object.keys(JSON.parse(line) as Record<string, unknown>)).toEqual(Object.keys(PEOPLE_FIELDS))
    const columns = await fx.admin<{ table: string; name: string; type: string }[]>`
      select c.relname as table, a.attname as name, format_type(a.atttypid, null) as type
        from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relnamespace = 'platform'::regnamespace and c.relkind = 'r' and a.attnum > 0`
    const READ: Record<string, string[]> = {
      uuid: ["identifiant"], text: ["texte"], smallint: ["nombre"], integer: ["nombre"], bigint: ["nombre"], numeric: ["nombre"], "double precision": ["nombre"], boolean: ["vrai ou faux"],
      "timestamp with time zone": ["date et heure"], date: ["jour"], jsonb: ["objet", "liste"], "uuid[]": ["liste"], "text[]": ["liste"],
    }
    const typeOf = new Map(columns.map((column) => [`${column.table}.${column.name}`, column.type]))
    const wrong = [...EXPORTED, ...OWN].flatMap((table) => table.columns.filter((column) => !READ[typeOf.get(`${table.name}.${column}`) ?? ""]?.includes(FIELDS[table.name][column][0])).map((column) => `${table.name}.${column}`))
    expect(wrong).toEqual([])
  })

  it("should give the usage statement without amounts, personal accounts nor what the instance estimated, and views as totals without a person", async () => {
    const { out } = await run()
    const files = filesOf(key.open(path.join(out, "organisation.tar.gpg")))
    const usage = rowsIn(files, "usage_ledger")
    const of = (called: string) => usage.find((row) => row.function === called)
    expect(of("mail.ada")).toEqual({ held_at: expect.any(String), settled_at: expect.any(String), org_id: a.org.id, user_id: a.people.ada.id, account_id: null, connector: "mail", function: "mail.ada", unit: "requests", quantity: 3, state: "settled" })
    expect(of("mail.lea")).toMatchObject({ user_id: a.people.lea.id, account_id: null, quantity: null, state: "held" })
    // Un compte partagé reste désigné.
    expect(of("mail.create_draft")?.account_id).toEqual(expect.any(String))
    expect(files["donnees/usage_ledger.jsonl"].toString()).not.toContain("71234")
    const views = rowsIn(files, "node_views")
    expect(views).toEqual([{ org_id: a.org.id, node_id: page, day: "2026-03-02", views: 10 }])
    // Ni le jour où deux personnes seulement ont lu cette page, ni la page que trois ont lue des jours différents, ni la page privée.
    expect(manifestIn(files).lignes.node_views).toBe(views.length)
  })

  it("should give a call and its start as one line, and a start that nothing ends without saying whether it succeeded", async () => {
    const word = `sonde${hex(6)}`
    const line = (method: string, mark: string, target: string, tool = `${word}_call`) => ({ org_id: a.org.id, user_id: a.people.lea.id, method, tool, target, args: fx.admin.json({ [STARTED_KEY]: mark }) })
    const begun = startedMethod("tools/call")
    for (const row of [line(begun, `${word}1`, "essai.fini"), line("tools/call", `${word}1`, "essai.fini"), line(begun, `${word}2`, "essai.inconnu"), line(begun, `${word}3`, "essai.inconnu", `${word}_autre`)]) await fx.admin`insert into platform.journal ${fx.admin(row)}`
    await fx.admin`insert into platform.journal ${fx.admin({ ...line(begun, "", "essai.vide"), args: null })}`
    const files = filesOf(key.open(path.join((await run()).out, "organisation.tar.gpg")))
    const lines = rowsIn(files, "journal").filter((row) => row.method === begun || row.tool === `${word}_call`)
    // Un nom d'outil ou de fonction qu'aucun appel achevé ne prouve ne sort pas.
    expect(lines.map((row) => [row.method, row.tool, row.called, row.is_error]).sort()).toEqual([
      ["tools/call", `${word}_call`, "essai.fini", false],
      [begun, null, null, null],
      [begun, `${word}_call`, null, null],
    ])
  })

  it("should leave the conversation and the software out of what tells who wrote, and keep a column that bears their name", async () => {
    const said = (word: string) => ({ origin: "agent", by: a.people.claire.id, at: "2026-03-02T10:00:00Z", ctx: `code${word}`, host: `logiciel${word}` })
    const kept = { origin: "agent", by: a.people.claire.id, at: "2026-03-02T10:00:00Z" }
    const table = await fx.createNode(a.org.id, { parentId: a.nodes.ventes, path: `ventes/t${hex(4)}`, kind: "table", title: "Suivi", summary: "Suivi." })
    await fx.admin`insert into platform.blocks (org_id, node_id, state, type, key, data, provenance) values (${a.org.id}, ${table}, 'published', 'row', 'k', '{"ctx": "a", "nom": "b"}'::jsonb, ${fx.admin.json({ ctx: said("Un"), nom: { ...said("Deux"), worker: "agent-1" } })})`
    await fx.admin`update platform.blocks set provenance = ${fx.admin.json(said("Trois"))} where node_id = ${page}`
    await fx.admin`update platform.node_versions set blocks = (select jsonb_agg(b || ${fx.admin.json({ provenance: said("Quatre") })}::jsonb) from jsonb_array_elements(blocks) b) where node_id = ${page}`
    const files = filesOf(key.open(path.join((await run()).out, "organisation.tar.gpg")))
    expect([...found(files, "codeUn"), ...found(files, "codeDeux"), ...found(files, "codeTrois"), ...found(files, "codeQuatre"), ...found(files, "logiciel")].filter((file) => file.startsWith("donnees/"))).toEqual([])
    expect(rowsIn(files, "blocks").find((row) => row.node_id === table)?.provenance).toEqual({ ctx: kept, nom: { ...kept, worker: "agent-1" } })
    expect(rowsIn(files, "blocks").filter((row) => row.node_id === page).map((row) => row.provenance)).toEqual(expect.arrayContaining([kept]))
    const [version] = rowsIn(files, "node_versions").filter((row) => row.node_id === page)
    expect((version.blocks as { text: string; provenance: unknown }[]).map((block) => [block.text, block.provenance])).toEqual([["Premier paragraphe publié.", kept], ["Second.", kept]])
    expect(manifestIn(files).colonnes_laissees.node_versions).toHaveProperty(["blocks.provenance.ctx"])
  })

  it("should say in the notice, word for word, what is not there, who to ask, and what the folder holds", async () => {
    const { out } = await run()
    const notice = filesOf(key.open(path.join(out, "organisation.tar.gpg")))["LISEZ-MOI.md"].toString()
    for (const said of [
      "Un éditeur de texte les ouvre, et la plupart des outils de données les lisent.",
      "Les espaces privés (5) et les comptes personnels (2) : ils appartiennent à l’usage de chaque personne, qui peut demander le sien à contact@example.test.",
      "2 retour(s) envoyé(s) à l’équipe d’oto, que vos administrateurs ne voient pas. Chaque personne peut demander les siens.",
      "Les arguments n’y sont pas, car ils peuvent citer un contenu privé.",
      "Une page partagée sans avoir changé d’adresse garde les lectures du temps où elle était privée : rien ne date ce partage.",
      "`connector_sends` : les envois faits depuis un compte personnel, que seules les personnes concernées peuvent lire.",
      "`terms_agreements` : la preuve des accords donnés avant de relier un compte ou une clé : elle contient l’adresse de la personne et son identifiant, le texte accepté, les cases cochées, la langue et les dates. L’éditeur du service la garde comme preuve, pendant la durée indiquée dans sa politique de confidentialité ; la personne peut en demander une copie",
      "Il ne porte aucun montant : vos factures se téléchargent à part.",
    ]) expect(notice).toContain(said)
    expect(notice.trimEnd().split("\n").at(-1)).toBe("Ce dossier contient des données personnelles : noms, adresses, activité de vos membres. Gardez-le en lieu sûr et limitez qui peut l’ouvrir. Vos factures se téléchargent à part. Une question, ou un manque : contact@example.test.")
    expect(notice).not.toContain("Fichiers joints manquants")
  })

  it("should keep a journal target only when it named an exported page at the time, and a tool or a called function only under a name once served", async () => {
    await fx.admin`update platform.nodes set created_at = now() - interval '2 days' where id = ${page}`
    await fx.admin`update platform.node_aliases set created_at = now() - interval '1 day' where node_id = ${page}`
    const at = (days: number) => new Date(Date.now() - days * 86_400_000)
    const lines: [Date, string | null][] = [[at(0.5), "ventes/offre"], [at(1.5), "ventes/offre"], [at(0.5), "support/offre"], [at(1.5), "support/offre"], [at(0.5), "mail.create_draft"], [at(0.5), "mail.prenom_nom"]]
    const tool = `t${hex(3)}_read`
    // Un nom n'est connu que servi : par un appel réussi pour une fonction, par toute ligne réussie pour un outil.
    await fx.admin`insert into platform.journal (org_id, user_id, method, tool, target, is_error) values (${a.org.id}, ${a.people.lea.id}, 'tools/call', 't_call', 'mail.create_draft', false), (${a.org.id}, ${a.people.lea.id}, 'tools/call', ${`${tool}.cherche`}, 'cherche.moi', false), (${a.org.id}, ${a.people.lea.id}, 'tools/call', 'jamais_servi', 'mail.create_draft', true)`
    for (const [ts, target] of lines) await fx.admin`insert into platform.journal (ts, org_id, user_id, method, tool, target) values (${ts}, ${a.org.id}, ${a.people.lea.id}, 'tools/call', ${tool}, ${target})`
    const { out } = await run()
    const all = rowsIn(filesOf(key.open(path.join(out, "organisation.tar.gpg"))), "journal")
    const kept = all.filter((row) => row.tool === tool)
    expect(kept.map((row) => row.target).filter(Boolean).sort()).toEqual(["ventes/offre", "ventes/offre"])
    expect(kept.map((row) => row.called).filter(Boolean).sort()).toEqual(["mail.create_draft"])
    expect(all.filter((row) => row.tool === "jamais_servi")).toEqual([])
    expect(all.filter((row) => row.tool === null).length).toBeGreaterThan(0)
    expect(all.map((row) => row.called)).not.toContain("cherche.moi")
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
      first: { user_id: staff.id, args: { phase: "debut", essai: false, personne: null, cles: expect.any(Array), motif: "Fin de contrat", demande: "Courrier 12" } },
      last: { args: { phase: "fin", fichiers_absents: 0 } },
    })
  })

  it("should refuse private spaces without a reason, a request or an author, and any export without its key, before any connection", async () => {
    const never = (() => {
      throw new Error("connected")
    }) as unknown as typeof postgres
    const full = { privateSpace: "ada@example.test", reason: "Demande", request: "Courrier 12" }
    const said = async (request: Record<string, unknown>) => (await run(request, never)).printed.join()
    const attend = "org export : --private-space attend l’adresse d’une personne, --reason <motif>, --request <référence de la demande> et --by <email>"
    expect(await Promise.all([{ ...full, reason: " " }, { ...full, request: undefined }, { ...full, by: undefined, dryRun: true }, { ...full, privateSpace: " " }].map(said))).toEqual([attend, attend, attend, attend])
    const needed = "org export : attend --out <dossier>, --by <email>, --public-key <fichier> et --contact <adresse>, ou --dry-run"
    expect([await said({ publicKey: undefined }), await said({ contact: undefined })]).toEqual([needed, needed])
    expect(await said({ contact: "écrivez-nous" })).toContain("--contact attend une adresse email")
    expect(await said({ publicKey: key.privateKey })).toContain("--public-key porte une clé privée")
    expect(await said({ out: work })).toContain("existe déjà")
  })

  it("should make the archive of one private space alone, that the organisation's key does not open", async () => {
    const { code, out, printed } = await run(adaRequest())
    expect({ code, printed: printed.join() }).toMatchObject({ code: 0 })
    const mine = path.join(out, `prive-${a.people.ada.id}.tar.gpg`)
    expect(fs.readdirSync(out)).toEqual([path.basename(mine)])
    expect(() => key.open(mine)).toThrow()
    const files = filesOf(adaKey.open(mine))
    // Le mot témoin est dans chaque table qui suit une page, dans chaque fichier joint, dans le retour qu'elle a envoyé, dans ce qu'elle a demandé, et dans ses envois : le nom de son compte.
    expect(found(files, PRIVATE_WORD).sort()).toEqual(
      [...["accounts", "blocks", "comments", "feedback", "files", "journal", "node_drafts", "node_origins", "node_versions", "nodes", "row_origins", "sim_outbox"].map((table) => `donnees/${table}.jsonl`), ...ada.files.map((id) => `fichiers/${id}`), "envois.jsonl"].sort(),
    )
    expect(manifestIn(files)).toMatchObject({ contenu: "espace-prive", personne: a.people.ada.id })
    // Ses retours, et eux seuls ; ni consultation, ni relevé ; rien de l'autre organisation, dont elle est membre aussi.
    expect(rowsIn(files, "feedback").map((row) => row.user_id)).toEqual([a.people.ada.id])
    expect(["node_views", "usage_ledger"].filter((table) => `donnees/${table}.jsonl` in files)).toEqual([])
    expect({ other: found(files, OTHER_WORD), secret: found(files, SECRET_WORD) }).toEqual({ other: [], secret: [] })
    // Rien du Privé de Léa, adresses comprises : ni sa page, ni le dossier où la page d'Ada est rangée, ni le lien qui y mène.
    expect(found(files, LEA_WORD)).toEqual([])
    const whole = Object.values(files).map((bytes) => bytes.toString("latin1")).join("\n")
    expect([...lea.nodes, ...lea.files, lea.account, ...neverIds].filter((id) => whole.includes(id))).toEqual([])
    expect(manifestIn(files).colonnes_laissees.accounts).toHaveProperty("terms_agreements")
    expect(rowsIn(files, "nodes").find((row) => row.id === guest)).toMatchObject({ parent_id: null, path: "visite" })
    expect(rowsIn(files, "nodes").find((row) => row.id === ada.nodes[0])).toMatchObject({ path: `ventes/coffre_${PRIVATE_WORD.toLowerCase()}` })
    expect((await exportLines()).at(-1)?.args).toMatchObject({ phase: "fin", personne: a.people.ada.id })
  })

  it("should give a member the content of their own requests, in their archive alone, and none of it once they have left", async () => {
    const OWN = `Demande${hex(6)}`
    const HERS = `Autre${hex(6)}`
    const ADDED = `Ajout${hex(6)}`
    const line = (user: string, org: string, tool: string, args: Record<string, unknown> | null) => ({ org_id: org, user_id: user, method: "tools/call", tool, target: "mail.search", args: args && fx.admin.json(args as never), error: `invalid_arguments: ${ADDED}`, user_agent: ADDED })
    const me = a.people.ada.id
    const lines = [
      line(me, a.org.id, "t_call", { function: "mail.search", arguments: { query: OWN, _kept: true }, _outcome: ADDED, _lent_by: ADDED, _cost: ADDED, _refused: ADDED }),
      line(me, a.org.id, "t_context", { phrase: ADDED, ctx: "ABCD-EFGHJ" }),
      line(me, a.org.id, "find", { query: ADDED, limit: 3 }),
      line(me, a.org.id, "t_find", { _truncated: true, head: ADDED }),
      line(me, a.org.id, "t_write", { _truncated: true, head: `{"path":"${OWN}` }),
      line(me, a.org.id, "t_write", { _withheld: true }),
      // Même masquage que l'écran, à tous les niveaux.
      line(me, a.org.id, "t_call", { function: "mail.search", arguments: { a: [{ b: { c: { d: { password: ADDED, note: OWN } } } }] } }),
      // Un appel du serveur de l'hôte en son nom (`callFunction`), et un geste de l'écran.
      { ...line(me, a.org.id, "call", { function: "mail.search", arguments: { query: ADDED } }), method: "api" },
      { ...line(me, a.org.id, "call", { function: "mail.search", arguments: { query: ADDED }, [STARTED_KEY]: hex(8) }), method: startedMethod("api") },
      { ...line(me, a.org.id, "comment.create", { text: OWN }), method: "api" },
      line(me, a.org.id, "t_write", null),
      line(a.people.lea.id, a.org.id, "t_call", { function: "mail.search", arguments: { query: HERS } }),
      line(me, b.org.id, "t_call", { function: "mail.search", arguments: { query: HERS } }),
    ]
    for (const row of lines) await fx.admin`insert into platform.journal ${fx.admin(row)}`
    const own = async () => {
      const { code, out, printed } = await run(adaRequest())
      expect({ code, printed: printed.join() }).toMatchObject({ code: 0 })
      return filesOf(adaKey.open(path.join(out, `prive-${me}.tar.gpg`)))
    }
    const files = await own()
    const journal = rowsIn(files, "journal")
    expect(new Set(journal.map((row) => `${row.org_id} ${row.user_id}`))).toEqual(new Set([`${a.org.id} ${me}`]))
    expect(journal.slice(-lines.filter((row) => row.user_id === me && row.org_id === a.org.id).length).map((row) => row.args)).toEqual([
      { function: "mail.search", arguments: { query: OWN, _kept: true } }, {}, { limit: 3 }, { _truncated: true }, { _truncated: true }, { _withheld: true },
      { function: "mail.search", arguments: { a: [{ b: { c: { d: { password: "[masked]", note: OWN } } } }] } }, null, null, { text: OWN }, null,
    ])
    expect(Object.keys(journal[0])).toEqual([...Object.keys(FIELDS.journal), ...Object.keys(PRIVATE_FIELDS.journal)])
    expect({ hers: found(files, HERS), added: found(files, ADDED) }).toEqual({ hers: [], added: [] })
    expect(files["LISEZ-MOI.md"].toString()).toContain("Le champ `args` donne ce que vous, ou votre assistant, avez demandé")
    expect(manifestIn(files).colonnes_laissees.journal).not.toHaveProperty("args")
    // L'archive de l'organisation porte les mêmes lignes, sans ce qui a été demandé.
    const whole = filesOf(key.open(path.join((await run()).out, "organisation.tar.gpg")))
    expect([OWN, HERS, ADDED].map((word) => found(whole, word))).toEqual([[], [], []])
    // Partie, une personne garde ses lignes, sans leur contenu : il peut reprendre celui de l'organisation, qu'elle ne lit plus.
    const [member] = await fx.admin`select * from platform.members where org_id = ${a.org.id} and user_id = ${me}`
    await fx.admin`delete from platform.members where org_id = ${a.org.id} and user_id = ${me}`
    try {
      await fx.admin`insert into platform.invitations (org_id, email, role, token_hash, invited_by, expires_at, accepted_at, accepted_by) values (${a.org.id}, ${a.people.ada.email}, 'member', ${hex(32)}, ${a.people.claire.id}, now(), now(), ${me})`
      const gone = await own()
      expect(rowsIn(gone, "journal").filter((row) => row.args !== null)).toEqual([])
      expect(rowsIn(gone, "journal")).toHaveLength(journal.length)
      expect(found(gone, OWN)).toEqual([])
      expect(manifestIn(gone).colonnes_laissees.journal).toHaveProperty("args")
      expect(gone["LISEZ-MOI.md"].toString()).toContain("Vous n’êtes plus membre de l’organisation")
    } finally {
      await fx.admin`insert into platform.members ${fx.admin(member as never)}`
    }
  })

  it("should give a person their own favorites and what their assistant read, for the contents they still read, and nobody else's", async () => {
    const { lea: me, claire } = a.people
    const HIDDEN = `Retire${hex(6)}`
    const add = (path: string, title: string, node: Record<string, unknown> = {}) => fx.createNode(a.org.id, { parentId: a.nodes.ventes, path, title, summary: title, ownerKind: "org", ...node })
    const shown = await add("ventes/lisible", "Page lisible")
    const closed = await add(`ventes/${HIDDEN.toLowerCase()}`, HIDDEN)
    const below = await add(`ventes/${HIDDEN.toLowerCase()}/ouverte`, "Page rouverte", { parentId: closed })
    const binned = await add("ventes/jetee", `${HIDDEN} jetée`)
    await fx.addRule({ orgId: a.org.id, nodeId: closed, userId: me.id, level: "none" })
    await fx.addRule({ orgId: a.org.id, nodeId: below, userId: me.id, level: "read" })
    await fx.admin`update platform.nodes set deleted_at = now() where id = ${binned}`
    // Une page du Privé d'Ada, partagée avec Léa, sous un dossier qui ne l'est pas.
    const lent = await add(`ventes/coffre_${PRIVATE_WORD.toLowerCase()}/pretee`, "Page prêtée", { parentId: ada.nodes[0], ownerKind: "user", ownerUserId: a.people.ada.id })
    await fx.addRule({ orgId: a.org.id, nodeId: lent, userId: me.id, level: "read" })
    const organisation = async () => {
      const files = filesOf(key.open(path.join((await run()).out, "organisation.tar.gpg")))
      return { data: Object.fromEntries(Object.entries(files).filter(([file]) => !["manifeste.json", "LISEZ-MOI.md", "CHAMPS.md"].includes(file)).map(([file, bytes]) => [file, bytes.toString("latin1")])), left: manifestIn(files).laisse, notice: files["LISEZ-MOI.md"].toString().split("## Lire ce dossier")[1] }
    }
    const before = await organisation()

    const seen = [shown, below, lent, lea.nodes[1]]
    const unseen = [closed, binned, ada.nodes[1]]
    const threads = new Map<string, string>()
    const keep = async (org: string, user: string, node: string) => {
      await fx.admin`insert into platform.node_favorites (org_id, user_id, node_id, created_at) values (${org}, ${user}, ${node}, '2026-03-02T10:00:00Z') on conflict do nothing`
    }
    for (const node of [...seen, ...unseen]) await keep(a.org.id, me.id, node)
    await keep(a.org.id, claire.id, a.nodes.faq)
    await keep(b.org.id, me.id, b.nodes.faq)
    // Les fils partent avec l'archive de l'organisation, pas ce que chacun en a lu : elle est relue entre les deux.
    for (const node of [shown, closed, binned]) {
      const [thread] = await fx.admin<{ id: string }[]>`insert into platform.comment_threads (org_id, node_id, created_by) values (${a.org.id}, ${node}, ${claire.id}) returning id`
      threads.set(node, thread.id)
    }
    const withThreads = await organisation()
    for (const thread of threads.values()) {
      for (const user of [me.id, claire.id]) await fx.admin`insert into platform.comment_assistant_reads (thread_id, user_id, org_id, last_comment_at, read_at) values (${thread}, ${user}, ${a.org.id}, '2026-03-02T10:00:00Z', '2026-03-02T11:00:00Z')`
      for (const user of [me.id, claire.id]) await fx.admin`insert into platform.comment_reads (thread_id, user_id, org_id, read_through, marked_at) values (${thread}, ${user}, ${a.org.id}, null, '2026-03-02T12:00:00Z')`
    }

    const mine = async () => filesOf(leaKey.open(path.join((await run({ ...adaRequest(), privateSpace: me.email, publicKey: leaKey.publicKey })).out, `prive-${me.id}.tar.gpg`)))
    const files = await mine()
    const favorites = rowsIn(files, "node_favorites")
    const line = { org_id: a.org.id, user_id: me.id }
    // L'adresse d'une page à elle est celle de `nodes.jsonl` ; celle d'une autre ne nomme aucun dossier qu'elle ne lit pas.
    const own = rowsIn(files, "nodes").find((row) => row.id === lea.nodes[1])
    const expected = [[shown, "ventes/lisible", "Page lisible"], [below, "ouverte", "Page rouverte"], [lent, "pretee", "Page prêtée"], [lea.nodes[1], own?.path, own?.title]]
    const byId = (rows: Record<string, unknown>[]) => [...rows].sort((x, y) => String(x.node_id).localeCompare(String(y.node_id)))
    expect(byId(favorites)).toEqual(byId(expected.map(([node_id, address, title]) => ({ ...line, node_id, created_at: "2026-03-02T10:00:00+00:00", path: address, title }))))
    const reads = rowsIn(files, "comment_assistant_reads")
    expect(reads).toEqual([{ thread_id: threads.get(shown), ...line, last_comment_at: "2026-03-02T10:00:00+00:00", read_at: "2026-03-02T11:00:00+00:00", path: "ventes/lisible", title: "Page lisible" }])
    const marks = rowsIn(files, "comment_reads")
    expect(marks).toEqual([{ thread_id: threads.get(shown), ...line, read_through: null, screen_through: null, marked_at: "2026-03-02T12:00:00+00:00", path: "ventes/lisible", title: "Page lisible" }])
    expect(Object.keys(marks[0])).toEqual(Object.keys(FIELDS.comment_reads))
    expect([Object.keys(favorites[0]), Object.keys(reads[0])]).toEqual([Object.keys(FIELDS.node_favorites), Object.keys(FIELDS.comment_assistant_reads)])
    // Ni nom, ni identifiant d'un contenu qu'elle ne lit pas, ni une autre personne, ni une autre organisation, dans ces fichiers comme dans les autres.
    const whole = Object.values(files).map((bytes) => bytes.toString("latin1")).join("\n")
    expect([...unseen, threads.get(closed) ?? "", threads.get(binned) ?? "", claire.id, b.org.id].filter((id) => whole.includes(id))).toEqual([])
    expect([HIDDEN, PRIVATE_WORD, OTHER_WORD].map((word) => found(files, word))).toEqual([[], [], []])
    expect(manifestIn(files).lignes).toMatchObject({ node_favorites: 4, comment_assistant_reads: 1, comment_reads: 1 })
    expect(files["CHAMPS.md"].toString()).toContain("## `donnees/node_favorites.jsonl`")
    expect(files["LISEZ-MOI.md"].toString()).toContain("Seuls y sont les contenus que vous lisez encore")

    // L'archive de l'organisation ne porte rien de ces lignes, et le dit avec les mêmes raisons.
    expect(withThreads.left).toEqual(before.left)
    expect(await organisation()).toEqual(withThreads)
    expect(Object.keys(withThreads.data).filter((file) => /favorites|comment_reads|assistant_reads/.test(file))).toEqual([])
    expect(withThreads.left.tables).toMatchObject({ node_favorites: LEFT.node_favorites, comment_assistant_reads: LEFT.comment_assistant_reads, comment_reads: LEFT.comment_reads })

    // Une page fermée à la personne depuis : ses lignes ne partent plus.
    await fx.addRule({ orgId: a.org.id, nodeId: shown, userId: me.id, level: "none" })
    const later = await mine()
    expect(rowsIn(later, "node_favorites").map((row) => row.node_id).sort()).toEqual([below, lent, lea.nodes[1]].sort())
    expect([rowsIn(later, "comment_assistant_reads"), rowsIn(later, "comment_reads"), found(later, "Page lisible")]).toEqual([[], [], []])
  })

  it("should refuse an address that does not name exactly one owner of a private space here, and leave nothing", async () => {
    const before = await exportLines()
    const refused = "org export : --private-space : cette adresse ne désigne pas exactement un propriétaire d'espace privé de cette organisation"
    const said = async (privateSpace: string) => (await run({ ...adaRequest(), privateSpace })).printed
    expect(await said("inconnue@example.invalid")).toEqual([refused])
    // Membre de l'équipe plateforme, sans espace ici ; puis une adresse que deux personnes de l'organisation portent.
    expect(await said(staff.email)).toEqual([refused])
    await fx.admin`update platform.members set email = ${a.people.ada.email} where org_id = ${a.org.id} and user_id = ${a.people.lea.id}`
    try {
      expect(await said(a.people.ada.email)).toEqual([refused])
    } finally {
      await fx.admin`update platform.members set email = ${a.people.lea.email} where org_id = ${a.org.id} and user_id = ${a.people.lea.id}`
    }
    expect(await exportLines()).toEqual(before)
  })

  it("should refuse a key already used for another recipient, even one that only shares a subkey", async () => {
    const reused = "org export : --public-key : cette clé, ou une de ses sous-clés, a déjà servi pour un autre destinataire ; chaque personne et chaque organisation donne la sienne"
    const lea = { ...adaRequest(), privateSpace: a.people.lea.email }
    expect([(await run()).code, (await run(adaRequest())).code]).toEqual([0, 0])
    expect((await run({ ...adaRequest(), publicKey: key.publicKey })).printed).toEqual([reused])
    expect((await run({ ...lea, publicKey: adaKey.publicKey })).printed).toEqual([reused])
    expect((await run({ publicKey: adaKey.publicKey })).printed).toEqual([reused])
    // La sous-clé seule de Léa, employée ailleurs, sous une clé principale inconnue ici.
    const { keys } = await openSealer(leaKey.publicKey).then(async (sealer) => (await sealer.close(), sealer))
    expect(keys).toHaveLength(4)
    await fx.admin`insert into platform.admin_journal (org_id, user_id, method, tool, op, target, args) values (${b.org.id}, ${staff.id}, 'cli', 'org', 'export', 'org:b', ${fx.admin.json({ phase: "debut", personne: null, cles: keys.slice(-1) })})`
    expect((await run({ ...lea, publicKey: leaKey.publicKey })).printed).toEqual([reused])
    // La clé d'une organisation ne sert pas à une autre ; à la même, de nouveau.
    expect((await run({ slug: b.org.slug })).printed).toEqual([reused])
    expect((await run()).code).toBe(0)
    // La même personne redemande le sien avec sa clé.
    expect((await run(adaRequest())).code).toBe(0)
  })

  it("should only count on a dry run, on the journal when it touches private spaces", async () => {
    const before = (await exportLines()).length
    const plain = await run({ dryRun: true, out: undefined, by: undefined, publicKey: undefined })
    expect({ code: plain.code, lines: (await exportLines()).length }).toEqual({ code: 0, lines: before })
    const touched = await run({ dryRun: true, ...adaRequest(), publicKey: undefined })
    expect({ code: touched.code, lines: (await exportLines()).length, first: touched.printed[0], out: fs.existsSync(touched.out) }).toEqual({
      code: 0,
      lines: before + 1,
      first: `org export : ${a.org.slug}, un espace privé, essai à blanc, rien n'est écrit sur le disque :`,
      out: false,
    })
    expect([...plain.printed, ...touched.printed].join("\n")).not.toContain(PRIVATE_WORD)
  })

  it("should refuse a database that holds a table or a column nobody placed, before the journal and any content", async () => {
    const before = await exportLines()
    const altered = ((url: string, options: postgres.Options<Record<string, never>>) => {
      const sql = postgres(url, options)
      const begin = sql.begin.bind(sql) as (run: (tx: postgres.TransactionSql) => Promise<unknown>) => Promise<unknown>
      // Une base plus récente que le paquet, le temps d'une transaction que le refus annule.
      return Object.assign(sql, {
        begin: (...args: unknown[]) =>
          begin(async (tx) => {
            await tx`create table platform.zz_neuve (id int)`
            await tx`alter table platform.row_origins add column zz_neuve text`
            return (args.at(-1) as (tx: postgres.TransactionSql) => Promise<unknown>)(tx)
          }),
      })
    }) as unknown as typeof postgres
    const said = "org export : la base n'est pas celle que ce paquet connaît, rien n'est lu : colonne inconnue row_origins.zz_neuve, table inconnue zz_neuve ; mettez le paquet et la base à la même version"
    expect((await run({}, altered)).printed).toEqual([said])
    expect((await run({ dryRun: true }, altered)).printed).toEqual([said])
    expect(await exportLines()).toEqual(before)
  })

  it("should read the output path once normalised, and erase only the folder it created", async () => {
    const out = path.join(work, hex(6))
    fs.mkdirSync(`${out}.partiel`)
    expect((await run({ out: `${out}/` })).printed.join()).toContain(`${path.resolve(out)}.partiel existe déjà`)
    // Le dossier de quelqu'un d'autre, apparu une fois la demande vérifiée.
    fs.rmdirSync(`${out}.partiel`)
    const racing = ((url: string, options: postgres.Options<Record<string, never>>) => {
      fs.mkdirSync(`${out}.partiel`, { recursive: true })
      fs.writeFileSync(`${out}.partiel/a-quelqu-un`, "")
      return postgres(url, options)
    }) as unknown as typeof postgres
    expect((await run({ out: `${out}/` }, racing)).code).toBe(1)
    expect(fs.readdirSync(`${out}.partiel`)).toEqual(["a-quelqu-un"])
    fs.rmSync(`${out}.partiel`, { recursive: true })
  })

  // Windows n'a pas de signaux : le processus y est tué sans rien pouvoir effacer.
  it.skipIf(WINDOWS)("should erase the clear content when stopped by a signal, from the keyboard included", async () => {
    // Un stockage qui ne répond pas : la commande attend, le dossier clair sur le disque.
    const asked: (() => void)[] = []
    const server = createServer(() => asked.forEach((tell) => tell()))
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const env = {
      ...process.env,
      PLATFORM_STORAGE_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      PLATFORM_STORAGE_BUCKET: "b",
      PLATFORM_STORAGE_REGION: "r",
      PLATFORM_STORAGE_ACCESS_KEY_ID: "k",
      PLATFORM_STORAGE_SECRET_ACCESS_KEY: "s",
    }
    const bin = path.resolve(__dirname, "../../packages/plateforme/cli/bin.mjs")
    try {
      for (const signal of ["SIGQUIT", "SIGTERM"] as const) {
        const out = path.join(work, hex(6))
        const waiting = new Promise<void>((resolve) => asked.push(resolve))
        const child = spawn(process.execPath, [bin, "org", "export", "--org", a.org.slug, "--out", out, "--by", staff.email, "--public-key", key.publicKey, "--contact", "contact@example.test"], { env, stdio: "ignore" })
        const ended = new Promise<number | null>((resolve) => child.on("close", resolve))
        await Promise.race([waiting, ended])
        const during = fs.existsSync(`${out}.partiel/clair/donnees/nodes.jsonl`)
        child.kill(signal)
        expect({ signal, during, code: await ended, after: fs.existsSync(`${out}.partiel`), out: fs.existsSync(out) }).toEqual({ signal, during: true, code: 130, after: false, out: false })
      }
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it("should name an attached file missing from the storage and end in partial failure, and leave nothing in clear after a failure", async () => {
    const id = `${a.org.id}/${attached}`
    const bytes = objects.get(id) as Buffer
    objects.delete(id)
    const partial = await run()
    expect({ code: partial.code, last: partial.printed.at(-1) }).toEqual({ code: 1, last: "org export : incomplet, 1 fichier(s) joint(s) absent(s) du stockage, nommés dans la notice et au manifeste." })
    const incomplete = filesOf(key.open(path.join(partial.out, "organisation.tar.gpg")))
    expect(manifestIn(incomplete).fichiers_absents_du_stockage).toEqual([attached])
    const [{ name: lost }] = await fx.admin<{ name: string }[]>`select name from platform.files where id = ${attached}`
    expect(incomplete["LISEZ-MOI.md"].toString()).toContain(`Cet export est incomplet : 1 fichier(s) joint(s) manquent, leur contenu n’est plus dans notre stockage.\n\n- \`${lost}\` (${attached})`)
    objects.set(id, bytes)
    const read = store.read
    store.read = () => Promise.reject(new Error("storage GET answered HTTP 500"))
    const failed = await run().finally(() => (store.read = read))
    expect({ code: failed.code, printed: failed.printed, left: fs.readdirSync(work).filter((entry) => entry.startsWith(path.basename(failed.out))) }).toEqual({ code: 1, printed: ["org export : storage GET answered HTTP 500"], left: [] })
  })
})
