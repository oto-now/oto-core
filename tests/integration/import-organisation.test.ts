// @vitest-environment node
// Import d'une organisation (`administration-et-cellule.md` § Export et import d'une organisation), sur une vraie base :
// une organisation inventée, semée dans chaque table, exportée, importée sous un autre nom, exportée de nouveau ; les deux
// dossiers sont les mêmes, aux identifiants près et à ce que l'import ferme. Puis les gardes d'un dossier venu du
// dehors : empreintes, liens, noms, références à une autre organisation, personnes. Suite portable.
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { orgExportCommand } from "../../packages/plateforme/cli/org-export.mjs"
import { importLines, importOrg } from "../../packages/plateforme/cli/org-import.mjs"
import { EXPORTED } from "../../packages/plateforme/cli/org-map.mjs"
import { countOrgRows } from "../../packages/plateforme/cli/org-tables.mjs"
import { forgetAgreementsOf } from "../helpers/accords"
import { seedEveryTable } from "../helpers/every-table"
import { filesOf, openpgpKey, WINDOWS } from "../helpers/openpgp"
import { privateFolderPending, privateFolderSuite } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { erpDefinition } from "../helpers/private-connectors"
import { seedPrivateSpace } from "../helpers/private-space"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

const privatePending = await privateFolderPending()
const SETUP_TIMEOUT = 240_000
const name = (suite: string) => privateFolderSuite(sqlConfigured ? suite : `${suite} (${SQL_SKIP_REASON})`, privatePending)

type Row = Record<string, unknown>

/** Une adresse IP publique, qui se juge sans résolution. */
const PUBLIC = "93.184.215.14"

/** Ce que l'import change ou ferme, colonne par colonne : le reste doit revenir égal. */
const CHANGED: Record<string, string[]> = {
  orgs: ["created_at", "slug", "prefix", "name", "flags", "rules_version", "updated_at"],
  members: ["last_sign_in_at", "email", "role"],
  accounts: ["status", "status_reason"],
  connector_activations: ["state", "updated_at"],
}

describe.skipIf(!sqlConfigured)(name("organisation import"), () => {
  let fx: SqlFixtures
  let staff: SqlUser
  let a: SqlReferenceOrg
  let other: SqlReferenceOrg
  let ada: Awaited<ReturnType<typeof seedPrivateSpace>>
  let attached: string
  /** Une page au texte et aux nombres que JSON peut écrire de plusieurs façons. */
  let odd: string
  /** La clé de l'organisation d'origine, et celle de l'organisation importée. */
  let key: ReturnType<typeof openpgpKey>
  let secondKey: ReturnType<typeof openpgpKey>
  let source: string
  const objects = new Map<string, Uint8Array>()
  /** Les envois au stockage, retirés depuis ou non. */
  let writes = 0
  const store = {
    list: async (prefix: string) => [...objects.keys()].filter((id) => id.startsWith(prefix)),
    remove: async (id: string) => void objects.delete(id),
    read: async (id: string) => objects.get(id) ?? null,
    write: async (id: string, bytes: Uint8Array) => {
      writes += 1
      objects.set(id, bytes)
    },
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "imp-"))

  async function exported(slug: string, pair = key): Promise<string> {
    const out = path.join(work, hex(6))
    const said: string[] = []
    const say = (line: string) => void said.push(line)
    const request = { slug, out, by: staff.email, publicKey: pair.publicKey, contact: "contact@example.test", dryRun: false }
    const code = await orgExportCommand({ dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", request, withoutStorage: false, env: {}, print: say, printError: say, store })
    if (code !== 0) throw new Error(said.join("\n"))
    return pair.open(path.join(out, "organisation.tar.gpg"))
  }
  async function bring(dir: string, apply = true, slug = `t${hex(4)}`, admins: string[] = []) {
    const report = await importOrg({ sql: fx.admin, store }, { dir, slug, prefix: slug, by: staff.email, apply, admins })
    if (apply) fx.trackOrg(report.org.id)
    return { slug, report }
  }
  /** Le refus d'un dossier, et la preuve que rien n'est resté : ni organisation, ni objet. */
  async function refusal(dir: string) {
    const before = objects.size
    const slug = `t${hex(4)}`
    const message = await bring(dir, true, slug).then(() => "imported", (error: Error) => error.message)
    expect({ objects: objects.size, orgs: (await fx.admin`select 1 from platform.orgs where slug = ${slug}`).length }).toEqual({ objects: before, orgs: 0 })
    return message
  }
  /** Une copie du dossier, changée puis rescellée au manifeste, comme le ferait qui veut tromper l'import. */
  function forged(change: (rows: (table: string, edit: (row: Row) => Row | Row[]) => void, dir: string) => void, reseal = true): string {
    const dir = path.join(work, hex(6))
    fs.cpSync(source, dir, { recursive: true })
    change((table, edit) => {
      const file = path.join(dir, `donnees/${table}.jsonl`)
      const rows = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((line) => edit(JSON.parse(line))).map((row) => JSON.stringify(row))
      fs.writeFileSync(file, rows.map((row) => `${row}\n`).join(""))
      if (!reseal) return
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifeste.json"), "utf8"))
      const bytes = fs.readFileSync(file)
      manifest.fichiers[`donnees/${table}.jsonl`] = { sha256: createHash("sha256").update(bytes).digest("hex"), octets: bytes.length }
      fs.writeFileSync(path.join(dir, "manifeste.json"), JSON.stringify(manifest))
    }, dir)
    return dir
  }
  const rowsIn = (files: Record<string, Buffer>, table: string): Row[] => files[`donnees/${table}.jsonl`].toString().split("\n").filter(Boolean).map((line) => JSON.parse(line))

  beforeAll(async () => {
    ;[key, secondKey] = [openpgpKey(), openpgpKey()]
    fx = createSqlFixtures()
    staff = await fx.createUser({ fullName: "Sol Équipe" })
    await fx.makeStaff(staff.id)
    a = await fx.buildReferenceOrg()
    other = await fx.buildReferenceOrg()
    ;({ file: attached } = await seedEveryTable(fx, a, staff))
    ada = await seedPrivateSpace(fx, a, { who: "ada", word: "Zyrtopaline" })
    objects.set(`${a.org.id}/${attached}`, new Uint8Array([0, 1, 255]))
    // Marc ne s'est jamais connecté : son adresse n'est confirmée par rien. Les autres, si.
    await fx.admin`update platform.members set last_sign_in_at = now() where org_id = ${a.org.id} and user_id <> ${a.people.marc.id}`
    await fx.admin`update platform.orgs set settings = settings || '{"open_entry": {"enabled": "true", "email_domains": ["example.invalid"]}}'::jsonb, flags = '{"feedback_visible": true}'::jsonb where id = ${a.org.id}`
    await fx.admin`update platform.orgs set settings = settings || '{"domains": "Achats, ventes", "routing": {"threshold": 0.4}, "autre_reglage": {"ouvert": true}}'::jsonb where id = ${a.org.id}`
    // Un lien désactivé depuis longtemps ; une mention de Marc, qui n'est pas de l'instance, et de Claire, qui en est.
    await fx.admin`insert into platform.node_shares (org_id, node_id, created_by, revoked_at) values (${a.org.id}, ${a.nodes.faq}, ${a.people.claire.id}, '2026-02-03T04:05:06Z')`
    await fx.admin`update platform.comments set mentions = ${[a.people.marc.id, a.people.claire.id]}::uuid[] where org_id = ${a.org.id}`
    await fx.admin`update platform.blocks set provenance = ${fx.admin.json({ origin: "agent", by: a.people.claire.id, at: "2026-03-02T10:00:00Z", ctx: "abc", host: "logiciel" })} where org_id = ${a.org.id} and type = 'paragraph'`
    // La mémoire de service part et revient avec son bloc (`content for content`, plus bas) ; deux colonnes de tout bloc.
    await fx.admin`update platform.blocks set last_claimed_at = '2026-03-02T10:00:00Z', unwritten_claims = 2 where org_id = ${a.org.id} and type = 'paragraph'`
    // Une équipe dont le dossier n'est pas à l'adresse de son nom court.
    const place = await fx.createNode(a.org.id, { parentId: a.nodes.support, path: "support/atelier", title: "Atelier" })
    const [team] = await fx.admin<{ id: string }[]>`insert into platform.teams (org_id, slug, name, root_node_id) values (${a.org.id}, 'atelier_france', 'Atelier', ${place}) returning id`
    await fx.admin`update platform.nodes set owner_kind = 'team', owner_team_id = ${team.id} where id = ${place}`
    odd = await fx.createNode(a.org.id, { parentId: a.nodes.support, path: "support/nombres", title: "Nombres" })
    const { blockIds } = await fx.publishBlocks(odd, [{ type: "paragraph", text: "Une ligne\u2028et sa suite." }])
    await fx.admin`update platform.blocks set data = jsonb_build_object('grand', 12345678901234567890, 'exact', 1.50, ${odd}::text, ${`voir ${odd}`}::text) where id = ${blockIds[0]}`
    const erp = erpDefinition()
    erp.connector.base_url = `https://${PUBLIC}/api`
    await fx.admin`update platform.private_connector_versions set document = ${fx.admin.json(erp)} where org_id = ${a.org.id}`
    await fx.addRule({ orgId: a.org.id, nodeId: a.nodes.faq, userId: a.people.lea.id, level: "manage" })
    await fx.addRule({ orgId: a.org.id, nodeId: a.nodes.faq, teamId: a.teams.ventes, level: "write" })
    await fx.addRule({ orgId: a.org.id, nodeId: a.nodes.faq, userId: a.people.marc.id, level: "manage" })
    await fx.admin`insert into platform.access_rules (org_id, node_id, subject_org, level) values (${a.org.id}, ${odd}, true, 'write')`
    source = await exported(a.org.slug)
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    key?.close()
    secondKey?.close()
    fs.rmSync(work, { recursive: true, force: true })
    if (fx && a) await forgetAgreementsOf(fx.admin, [a.org.id])
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  it("should bring back the same organisation, content for content, and open no access", async () => {
    const { slug, report } = await bring(source)
    expect(report).toMatchObject({ members: 4, absent: 1, attached: 1, missing: 0, moved: 1 })
    expect(objects.get(`${report.org.id}/${report.ids.get(attached)}`)).toEqual(new Uint8Array([0, 1, 255]))

    // Rien d'ouvert : comptes, connecteurs, liens publics, entrée par domaine, invitations, accès de l'équipe.
    const [open] = await fx.admin<Row[]>`
      select (select count(*)::int from platform.accounts where org_id = ${report.org.id} and (status <> 'disabled' or secret_ciphertext is not null)) as accounts,
             (select count(*)::int from platform.connector_activations where org_id = ${report.org.id} and state = 'active') as connectors,
             (select count(*)::int from platform.node_shares where org_id = ${report.org.id} and revoked_at is null) as shares,
             (select count(*)::int from platform.invitations where org_id = ${report.org.id}) as invitations,
             (select count(*)::int from platform.platform_grants where org_id = ${report.org.id}) as grants,
             (select settings ? 'open_entry' from platform.orgs where id = ${report.org.id}) as entry,
             (select count(*)::int from platform.second_factor_orgs where org_id = ${report.org.id}) as second_factor`
    expect(open).toEqual({ accounts: 0, connectors: 0, shares: 0, invitations: 0, grants: 0, entry: false, second_factor: 1 })
    // L'espace privé de chaque membre renaît vide ; les pages privées de l'origine n'y sont pas.
    const spaces = await fx.admin<{ path: string }[]>`select path from platform.nodes where org_id = ${report.org.id} and owner_kind = 'user' and path !~ '/contexte$' order by path`
    expect(spaces.map((node) => node.path)).toEqual(["ada", "claire", "lea", "paul"].map((who) => `private/${a.people[who as "ada"].handle}`).sort())

    // Réexportée : les mêmes lignes, l'identifiant de l'une pour celui de l'autre.
    const [before, after] = [filesOf(source), filesOf(await exported(slug, secondKey))]
    const marc = a.people.marc.id
    const [cutNode] = rowsIn(before, "nodes").filter((row) => row.id === ada.shared)
    for (const table of EXPORTED.filter((spec) => !spec.load.left)) {
      const canonical = (rows: Row[]) =>
        rows.map((row) => JSON.stringify(Object.entries(row).filter(([column]) => !(CHANGED[table.name] ?? []).includes(column)).sort(([x], [y]) => (x < y ? -1 : 1)))).sort()
      const renamed = rowsIn(before, table.name)
        // Marc est absent de l'instance : ce qui n'existe que par lui n'entre pas, ce qu'il a signé n'a plus d'auteur.
        .filter((row) => !table.load.skip?.some((column) => row[column] === marc))
        .map((row) => (table.name === "comments" ? { ...row, mentions: (row.mentions as string[]).filter((who) => who !== marc) } : row))
        // Un lien public déjà fermé garde sa date ; un lien ouvert se ferme à l'import, vérifié plus bas.
        .map((row) => (table.name === "node_shares" ? { ...row, revoked_at: row.revoked_at ?? "fermé" } : row))
        .map((row) => ({ ...row, ...Object.fromEntries(table.people.filter((column) => row[column] === marc).map((column) => [column, null])) }))
        .map((row) => (row.id === ada.shared ? { ...row, parent_id: rowsIn(before, "nodes").find((node) => node.path === "guide")?.id, path: "partagee" } : row))
        .map((row) => (table.name === "orgs" ? { ...row, settings: Object.fromEntries(Object.entries(row.settings as Row).filter(([setting]) => ["domains", "routing"].includes(setting))) } : row))
        .map((row) => JSON.parse(JSON.stringify(row).replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|\b(?:custom|sim)_[0-9a-f]{8}\b/g, (id) => report.ids.get(id) ?? id)))
      // Le lien public désactivé garde sa ligne ; l'historique des partages de comptes et les journaux ne sont pas repris.
      const closed = new Set(rowsIn(before, "node_shares").filter((row) => row.revoked_at === null).map((row) => report.ids.get(String(row.id))))
      const got = rowsIn(after, table.name).map((row) => (table.name === "node_shares" && closed.has(String(row.id)) ? { ...row, revoked_at: "fermé" } : row))
      expect({ table: table.name, rows: canonical(got) }).toEqual({ table: table.name, rows: canonical(renamed) })
    }
    // Les réglages de la liste seuls ; chaque commentaire repris est plus ancien que l'organisation, ce que lit l'email groupé.
    expect(rowsIn(after, "orgs")[0].settings).toMatchObject({ domains: "Achats, ventes", routing: { threshold: 0.4 } })
    expect(rowsIn(after, "orgs")[0].settings).not.toHaveProperty("autre_reglage")
    expect(rowsIn(after, "comments")[0].mentions).toEqual([a.people.claire.id])
    const [mails] = await fx.admin<Row[]>`
      select (select count(*)::int from platform.comments where org_id = ${report.org.id}) as comments,
             (select count(*)::int from platform.comments c join platform.orgs o on o.id = c.org_id where c.org_id = ${report.org.id} and c.created_at >= o.created_at) as recent`
    expect(mails).toEqual({ comments: 1, recent: 0 })
    // Un nombre garde ses chiffres, un texte son séparateur de ligne, un nom de champ suit son identifiant.
    const page = String(report.ids.get(odd))
    const [block] = await fx.admin<{ text: string; data: string }[]>`select text, data::text as data from platform.blocks where node_id = ${page}`
    expect(block.text).toBe("Une ligne\u2028et sa suite.")
    expect(block.data).toContain('"grand": 12345678901234567890')
    expect(block.data).toContain('"exact": 1.50')
    expect(JSON.parse(block.data)[page]).toBe(`voir ${page}`)
    expect(cutNode).toMatchObject({ parent_id: null })
    expect(after[`fichiers/${report.ids.get(attached)}`]).toEqual(before[`fichiers/${attached}`])
    expect(importLines(report).join("\n")).not.toMatch(/Offre tarifaire|example\.invalid/)
  })

  it("should bring a folder written before the service memory of a row: never served, a count of 0", async () => {
    const memory = (row: Row) => row.last_claimed_at !== null && row.unwritten_claims === 2
    expect(rowsIn(filesOf(source), "blocks").some(memory)).toBe(true)
    const older = forged((rows) =>
      rows("blocks", (row) => Object.fromEntries(Object.entries(row).filter(([column]) => !["last_claimed_at", "unwritten_claims"].includes(column)))),
    )
    const { report } = await bring(older)
    const rows = await fx.admin`select distinct last_claimed_at, unwritten_claims from platform.blocks where org_id = ${report.org.id}`
    expect([...rows]).toEqual([{ last_claimed_at: null, unwritten_claims: 0 }])
  })

  it("should bring neither an agreement nor a send, even from a folder that writes one on an account", async () => {
    const dir = forged((rows) => rows("accounts", (row) => ({ ...row, terms_version: "2026-01", terms_accepted_at: "2026-01-02T03:04:05Z", terms_agreements: [a.people.claire.id], linked_id: "tiers" })))
    for (const folder of [source, dir]) {
      const { report } = await bring(folder)
      const accounts = await fx.admin<Row[]>`select distinct status, terms_version, terms_accepted_at, terms_agreements, linked_id from platform.accounts where org_id = ${report.org.id}`
      expect([...accounts]).toEqual([{ status: "disabled", terms_version: null, terms_accepted_at: null, terms_agreements: [], linked_id: null }])
      expect(await countOrgRows(fx.admin, report.org.id)).toMatchObject({ connector_sends: 0, terms_agreements: 0, hosted_link_requests: 0 })
    }
  })

  it("should check everything and write nothing without --yes", async () => {
    const before = objects.size
    const { slug, report } = await bring(source, false)
    expect(importLines(report)).toEqual([
      `org import : dossier vérifié ; rien n'est écrit sans --yes. Serait créée : ${slug}.`,
      "  membres : 4 rapproché(s) par leur adresse, 1 absent(s) de cette instance (à inviter)",
      ...report.matched.map(({ email }) => {
        const who = Object.entries(a.people).find(([, person]) => person.email.toLowerCase() === email)?.[0]
        const role = { ada: "administrateur", claire: "membre, responsable de 1 équipe(s)", paul: "membre, responsable de 1 équipe(s)", lea: "membre" }[String(who)]
        return `    ${email} : ${role} dans le dossier ; entrerait simple membre`
      }),
      "  aucun administrateur : les nommer avec --admin <email>",
      "  droits que donnent les règles du dossier :",
      `    ${a.people.lea.email.toLowerCase()} : gestion sur support/faq`,
      "    toute l’organisation : écriture sur support/nombres",
      "    équipe « Ventes » : écriture sur support/faq",
      "  second facteur : exigé",
      `  connecteur privé custom_erp (${PUBLIC}) : définition acceptée`,
      "  fichiers joints : 1",
    ])
    expect({ objects: objects.size, orgs: (await fx.admin`select 1 from platform.orgs where slug = ${slug}`).length }).toEqual({ objects: before, orgs: 0 })
  })

  it("should enter everyone as a member, except the administrators the operator names", async () => {
    // Le dossier dit tout le monde administrateur.
    const claimed = forged((rows) => rows("members", (row) => ({ ...row, role: "admin" })))
    const roles = async (id: string) => Object.fromEntries((await fx.admin<{ user_id: string; role: string }[]>`select user_id, role from platform.members where org_id = ${id}`).map((row) => [row.user_id, row.role]))
    const { ada: admin, claire, lea, paul } = a.people
    expect(await roles((await bring(claimed)).report.org.id)).toEqual({ [admin.id]: "member", [claire.id]: "member", [lea.id]: "member", [paul.id]: "member" })
    const { report } = await bring(claimed, true, undefined, [lea.email.toUpperCase()])
    expect(await roles(report.org.id)).toEqual({ [admin.id]: "member", [claire.id]: "member", [lea.id]: "admin", [paul.id]: "member" })
    expect(importLines(report)).toContain("  administrateurs : 1")
    // Une adresse que le dossier ne rapproche de personne n'entre pas par là.
    expect(await bring(source, true, undefined, [staff.email]).then(() => "imported", (error: Error) => error.message)).toBe(`--admin : ${staff.email.toLowerCase()} n'est pas un membre rapproché`)
  })

  it("should replace an identifier however the file spells it, and refuse a private connector the folder does not hold", async () => {
    // Le premier chiffre de l'identifiant d'une page, écrit en échappement Unicode dans le fichier.
    const spelled = forged((_rows, dir) => {
      const file = path.join(dir, "donnees/blocks.jsonl")
      const escaped = `\\u${a.nodes.faq.charCodeAt(0).toString(16).padStart(4, "0")}${a.nodes.faq.slice(1)}`
      const rows = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Row)
      const bytes = Buffer.from(rows.map((row) => `${JSON.stringify(row.node_id === odd ? { ...row, text: "IDENTIFIANT" } : row).replace("IDENTIFIANT", escaped)}\n`).join(""))
      expect(bytes.toString()).toContain(escaped)
      fs.writeFileSync(file, bytes)
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifeste.json"), "utf8"))
      manifest.fichiers["donnees/blocks.jsonl"] = { sha256: createHash("sha256").update(bytes).digest("hex"), octets: bytes.length }
      fs.writeFileSync(path.join(dir, "manifeste.json"), JSON.stringify(manifest))
    })
    const { report } = await bring(spelled)
    const [block] = await fx.admin<{ text: string }[]>`select text from platform.blocks where node_id = ${String(report.ids.get(odd))}`
    expect(block.text).toBe(report.ids.get(a.nodes.faq))
    const [theirs] = await fx.admin<{ name: string }[]>`
      with c as (insert into platform.private_connectors (org_id, name, namespace, version) values (${other.org.id}, ${`custom_${hex(4)}`}, 'custom_autre', 1) returning id, org_id, name),
           v as (insert into platform.private_connector_versions (private_connector_id, org_id, version, document) select id, org_id, 1, '{}'::jsonb from c)
      select name from c`
    for (const table of ["accounts", "connector_activations", "sim_outbox"]) {
      const foreign = forged((rows) => rows(table, (row) => ({ ...row, connector: theirs.name })))
      expect(await refusal(foreign)).toBe("le dossier désigne un connecteur privé qu’il ne porte pas")
    }
  })

  it("should bring a team on its own folder, wherever it is, with one context", async () => {
    const { report } = await bring(source)
    const rows = await fx.admin<Row[]>`
      select n.path, n.id = t.root_node_id as folder from platform.teams t join platform.nodes n on n.owner_team_id = t.id
       where t.org_id = ${report.org.id} and t.slug = 'atelier_france' order by n.path`
    expect(rows.map((row) => ({ ...row }))).toEqual([{ path: "support/atelier", folder: true }, { path: "support/atelier/contexte", folder: false }])
  })

  it("should date the organisation of its arrival, later than any comment of the folder whatever date it claims", async () => {
    const claimed = forged((rows) => rows("comments", (row) => ({ ...row, created_at: "2099-01-01T00:00:00Z" })))
    const { report } = await bring(claimed)
    const [dates] = await fx.admin<Row[]>`
      select o.created_at > now() - interval '5 minutes' as today, (select bool_and(c.created_at < o.created_at) from platform.comments c where c.org_id = o.id) as older
        from platform.orgs o where o.id = ${report.org.id}`
    expect(dates).toEqual({ today: true, older: true })
  })

  it("should refuse a repeated identifier, a row nested too deep and too many pages, on a dry run as well and before anything is sent", async () => {
    const before = writes
    const said = async (dir: string) => [await bring(dir, false).then(() => "checked", (error: Error) => error.message), await refusal(dir)]
    for (const table of ["files", "nodes", "blocks", "comments", "access_rules", "teams"]) {
      const twice = forged((rows) => rows(table, (row) => [row, row]))
      expect(await said(twice)).toEqual(Array(2).fill(`${table} : un identifiant est répété`))
    }
    const nest = (levels: number): unknown => (levels === 0 ? 1 : [nest(levels - 1)])
    const deep = forged((rows) => rows("blocks", (row) => ({ ...row, data: { a: nest(200) } })))
    expect(await said(deep)).toEqual(Array(2).fill("blocks : une ligne emboîte trop d'objets ou de listes, 100 niveaux au plus"))
    const loop = forged((rows) => rows("nodes", (row) => (row.path === "support/faq" ? { ...row, parent_id: row.id } : row)))
    expect(await said(loop)).toEqual(Array(2).fill("nodes : des pages se rangent en boucle"))
    const large = forged((_rows, dir) => {
      const file = path.join(dir, "manifeste.json")
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"))
      manifest.fichiers["donnees/nodes.jsonl"].octets = 300_000_000
      fs.writeFileSync(file, JSON.stringify(manifest))
    })
    expect(await said(large)).toEqual(Array(2).fill("donnees/nodes.jsonl est trop gros : 268435456 octets au plus"))
    expect(writes).toBe(before)
  })

  it("should show each private connector and its hosts, and bring removed the one its registration would refuse", async () => {
    const inner = forged((rows) =>
      rows("private_connector_versions", (row) => {
        const document = row.document as ReturnType<typeof erpDefinition>
        return { ...row, document: { ...document, connector: { ...document.connector, name: "custom_autre", base_url: "https://10.0.0.1/api" } } }
      }),
    )
    const { report } = await bring(inner)
    const line = importLines(report).find((said) => said.includes("connecteur privé"))
    expect(line).toMatch(/^ {2}connecteur privé custom_erp \(10\.0\.0\.1\) : définition refusée, il arrive retiré : private_connector_namespace_mismatch \(connector\.name\), .*private_connector_address_internal \(connector\.base_url\)/)
    const removed = async (id: string) => (await fx.admin<{ removed: boolean }[]>`select removed_at is not null as removed from platform.private_connectors where org_id = ${id}`).map((row) => row.removed)
    expect(await removed(report.org.id)).toEqual([true])
    expect(await removed((await bring(source)).report.org.id)).toEqual([false])
    const missing = forged((rows) => rows("private_connector_versions", () => []))
    expect(await refusal(missing)).toBe("private_connectors : la version servie d’un connecteur manque au dossier")
  })

  it("should bring removed, with its reason, a private connector saved before the rule on classes, and everything else with it", async () => {
    const inner = forged((rows) =>
      rows("private_connector_versions", (row) => {
        const document = row.document as ReturnType<typeof erpDefinition>
        const { name, description, input, examples, call } = document.functions[1]
        return { ...row, document: { ...document, functions: [document.functions[0], { name, description, input, examples, class: "write", call: { ...call, method: "DELETE" } }] } }
      }),
    )
    const { report } = await bring(inner)
    const line = importLines(report).find((said) => said.includes("connecteur privé"))
    expect(line).toContain("définition refusée, il arrive retiré : private_connector_class_destroy (functions.1.class)")
    const [connector] = await fx.admin<{ removed: boolean }[]>`select removed_at is not null as removed from platform.private_connectors where org_id = ${report.org.id}`
    expect(connector).toEqual({ removed: true })
    const pages = async (id: string) => (await fx.admin<{ n: number }[]>`select count(*)::int as n from platform.nodes where org_id = ${id}`)[0].n
    expect(await pages(report.org.id)).toBeGreaterThan(0)
    expect(await pages(report.org.id)).toBe(await pages((await bring(source)).report.org.id))
  })

  it("should refuse sizes out of bounds before it reads anything", async () => {
    const sized = (seals: (files: Record<string, { sha256: string; octets: unknown }>) => void, grow?: [string, number]) =>
      forged((_rows, dir) => {
        const file = path.join(dir, "manifeste.json")
        const manifest = JSON.parse(fs.readFileSync(file, "utf8"))
        seals(manifest.fichiers)
        fs.writeFileSync(file, JSON.stringify(manifest))
        if (grow) fs.truncateSync(path.join(dir, grow[0]), grow[1])
      })
    const object = `fichiers/${attached}`
    expect(await refusal(sized((files) => void (files[object].octets = 60_000_000), [object, 60_000_000]))).toBe(`${object} est trop gros : 52428800 octets au plus`)
    expect(await refusal(sized((files) => void (files["donnees/blocks.jsonl"].octets = 3_000_000_000)))).toBe("donnees/blocks.jsonl est trop gros : 2000000000 octets au plus")
    expect(await refusal(sized((files) => void (files["donnees/blocks.jsonl"].octets = "12")))).toBe("manifeste.json : la taille de donnees/blocks.jsonl n'en est pas une")
    expect(await refusal(sized((files) => Object.keys(files).filter((name) => name.startsWith("donnees/") && name !== "donnees/nodes.jsonl").forEach((name) => (files[name].octets = 1_900_000_000))))).toBe("le dossier est trop gros : 20000000000 octets au plus")
    // Un fichier plus gros que ce que le manifeste annonce.
    expect(await refusal(sized(() => {}, [object, 40_000_000]))).toBe(`${object} n'est pas celui du manifeste : dossier abîmé ou modifié`)
    const long = 67_108_865
    expect(await refusal(sized((files) => void (files["donnees/blocks.jsonl"].octets = long + 200_000), ["donnees/blocks.jsonl", long + 200_000]))).toBe("donnees/blocks.jsonl : une ligne est trop longue, 67108864 octets au plus")
  })

  it("should refuse a folder altered, or naming a file the format does not know", async () => {
    const altered = forged((rows) => rows("blocks", (row) => ({ ...row, text: "autre" })), false)
    expect(await refusal(altered)).toBe("donnees/blocks.jsonl n'est pas celui du manifeste : dossier abîmé ou modifié")
    const climbing = forged((_rows, dir) => {
      const file = path.join(dir, "manifeste.json")
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"))
      manifest.fichiers["fichiers/../../secret"] = { sha256: "", octets: 0 }
      fs.writeFileSync(file, JSON.stringify(manifest))
    })
    expect(await refusal(climbing)).toBe("manifeste.json nomme un fichier que le format ne connaît pas")
  })

  // Sous Windows, créer un lien symbolique demande un droit d'administrateur.
  it.skipIf(WINDOWS)("should refuse a folder linked elsewhere", async () => {
    const linked = forged((_rows, dir) => {
      const file = path.join(dir, "donnees/teams.jsonl")
      fs.renameSync(file, path.join(dir, "ailleurs"))
      fs.symlinkSync(path.join(dir, "ailleurs"), file)
    })
    expect(await refusal(linked)).toBe("donnees/teams.jsonl : absent, illisible, ou autre chose qu'un fichier ordinaire")
    const folder = forged((_rows, dir) => {
      fs.renameSync(path.join(dir, "fichiers"), path.join(dir, "ailleurs"))
      fs.symlinkSync(path.join(dir, "ailleurs"), path.join(dir, "fichiers"))
    })
    expect(await refusal(folder)).toBe("--in : fichiers manque ou n'est pas un dossier")
  })

  it("should refuse a row that points at another organisation, carries private content, or ranges pages in a loop, and undo what was sent", async () => {
    const theirs = forged((rows) => rows("access_rules", (row) => (row.node_id ? { ...row, node_id: other.nodes.faq } : row)))
    expect(await refusal(theirs)).toBe("access_rules.node_id désigne un contenu que le dossier ne porte pas")
    const secret = forged((rows) => rows("nodes", (row) => (row.path === "support/faq" ? { ...row, owner_kind: "user", owner_team_id: null, owner_user_id: a.people.ada.id } : row)))
    expect(await refusal(secret)).toBe("le dossier porte un contenu privé : un export d’organisation n’en a pas")
    const loop = forged((rows) => rows("nodes", (row) => (row.path === "support/faq" ? { ...row, parent_id: row.id } : row)))
    expect(await refusal(loop)).toBe("nodes : des pages se rangent en boucle")
    const broken = forged((rows) => rows("blocks", (row) => ({ ...row, type: "inconnu" })))
    expect(await refusal(broken)).toBe("blocks : ligne refusée par la base (23514), rien n'est importé")
  })

  it("should match a person only by an address confirmed here and held by one person, whatever the folder says", async () => {
    // Le dossier donne à Léa l'adresse d'une inconnue, et à Marc une date de connexion qu'il n'a pas.
    const claimed = forged((rows) => rows("members", (row) => ({ ...row, last_sign_in_at: new Date().toISOString(), email: "inconnue@example.invalid" })))
    const { report } = await bring(claimed)
    const members = await fx.admin<{ user_id: string; email: string; last_sign_in_at: Date | null }[]>`select user_id, email, last_sign_in_at from platform.members where org_id = ${report.org.id}`
    expect(members.map((member) => member.user_id).sort()).toEqual([a.people.ada.id, a.people.claire.id, a.people.lea.id, a.people.paul.id].sort())
    expect(members.filter((member) => member.email === "inconnue@example.invalid" || member.last_sign_in_at !== null)).toEqual([])
  })

  it("should refuse a slug or a prefix already taken, and an author outside the platform team", async () => {
    const request = { dir: source, slug: a.org.slug, prefix: `t${hex(4)}`, by: staff.email, apply: true }
    const said = (over: object) => importOrg({ sql: fx.admin, store }, { ...request, ...over }).then(() => "imported", (error: Error) => error.message)
    expect(await said({})).toBe(`slug déjà pris : ${a.org.slug} ; un import crée une organisation neuve`)
    expect(await said({ slug: `t${hex(4)}`, prefix: a.org.prefix })).toBe(`préfixe déjà pris : ${a.org.prefix} ; un import crée une organisation neuve`)
    expect(await said({ slug: `t${hex(4)}`, by: a.people.ada.email })).toContain("n'est pas un membre de l'équipe plateforme")
    expect(Object.values(await countOrgRows(fx.admin, a.org.id)).every((count) => count > 0)).toBe(true)
  })
})
