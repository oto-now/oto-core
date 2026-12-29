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
import { seedEveryTable } from "../helpers/every-table"
import { filesOf, openpgpKey } from "../helpers/openpgp"
import { privateFolderPending, privateFolderSuite } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { seedPrivateSpace } from "../helpers/private-space"
import { createSqlFixtures, SQL_SKIP_REASON, sqlConfigured, type SqlFixtures, type SqlReferenceOrg, type SqlUser } from "../helpers/sql"

const privatePending = await privateFolderPending()
const SETUP_TIMEOUT = 240_000
const name = (suite: string) => privateFolderSuite(sqlConfigured ? suite : `${suite} (${SQL_SKIP_REASON})`, privatePending)

type Row = Record<string, unknown>

/** Ce que l'import change ou ferme, colonne par colonne : le reste doit revenir égal. */
const CHANGED: Record<string, string[]> = {
  orgs: ["slug", "prefix", "name", "flags", "rules_version", "updated_at"],
  members: ["last_sign_in_at", "email"],
  accounts: ["status", "status_reason"],
  connector_activations: ["state", "updated_at"],
  node_shares: ["revoked_at"],
}

describe.skipIf(!sqlConfigured)(name("organisation import"), () => {
  let fx: SqlFixtures
  let staff: SqlUser
  let a: SqlReferenceOrg
  let other: SqlReferenceOrg
  let ada: Awaited<ReturnType<typeof seedPrivateSpace>>
  let attached: string
  let key: ReturnType<typeof openpgpKey>
  let source: string
  const objects = new Map<string, Uint8Array>()
  const store = {
    list: async (prefix: string) => [...objects.keys()].filter((id) => id.startsWith(prefix)),
    remove: async (id: string) => void objects.delete(id),
    read: async (id: string) => objects.get(id) ?? null,
    write: async (id: string, bytes: Uint8Array) => void objects.set(id, bytes),
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "imp-"))

  async function exported(slug: string): Promise<string> {
    const out = path.join(work, hex(6))
    const said: string[] = []
    const say = (line: string) => void said.push(line)
    const request = { slug, out, by: staff.email, publicKey: key.publicKey, contact: "contact@example.test", dryRun: false }
    const code = await orgExportCommand({ dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", request, withoutStorage: false, env: {}, print: say, printError: say, store })
    if (code !== 0) throw new Error(said.join("\n"))
    return key.open(path.join(out, "organisation.tar.gpg"))
  }
  async function bring(dir: string, apply = true, slug = `t${hex(4)}`) {
    const report = await importOrg({ sql: fx.admin, store }, { dir, slug, prefix: slug, by: staff.email, apply })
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
  function forged(change: (rows: (table: string, edit: (row: Row) => Row) => void, dir: string) => void, reseal = true): string {
    const dir = path.join(work, hex(6))
    fs.cpSync(source, dir, { recursive: true })
    change((table, edit) => {
      const file = path.join(dir, `donnees/${table}.jsonl`)
      const rows = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.stringify(edit(JSON.parse(line))))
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
    key = openpgpKey()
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
    source = await exported(a.org.slug)
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    key?.close()
    fs.rmSync(work, { recursive: true, force: true })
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
    const [before, after] = [filesOf(source), filesOf(await exported(slug))]
    const marc = a.people.marc.id
    const [cutNode] = rowsIn(before, "nodes").filter((row) => row.id === ada.shared)
    for (const table of EXPORTED.filter((spec) => !spec.load.left)) {
      const canonical = (rows: Row[]) =>
        rows.map((row) => JSON.stringify(Object.entries(row).filter(([column]) => !(CHANGED[table.name] ?? []).includes(column)).sort(([x], [y]) => (x < y ? -1 : 1)))).sort()
      const renamed = rowsIn(before, table.name)
        // Marc est absent de l'instance : ce qui n'existe que par lui n'entre pas, ce qu'il a signé n'a plus d'auteur.
        .filter((row) => !table.load.skip?.some((column) => row[column] === marc))
        .map((row) => ({ ...row, ...Object.fromEntries(table.people.filter((column) => row[column] === marc).map((column) => [column, null])) }))
        .map((row) => (row.id === ada.shared ? { ...row, parent_id: rowsIn(before, "nodes").find((node) => node.path === "guide")?.id, path: "partagee" } : row))
        .map((row) => (table.name === "orgs" ? { ...row, settings: Object.fromEntries(Object.entries(row.settings as Row).filter(([setting]) => setting !== "open_entry")) } : row))
        .map((row) => JSON.parse(JSON.stringify(row).replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|\b(?:custom|sim)_[0-9a-f]{8}\b/g, (id) => report.ids.get(id) ?? id)))
      // Le lien public désactivé garde sa ligne ; l'historique des partages de comptes et les journaux ne sont pas repris.
      expect({ table: table.name, rows: canonical(rowsIn(after, table.name)) }).toEqual({ table: table.name, rows: canonical(renamed) })
    }
    expect(cutNode).toMatchObject({ parent_id: null })
    expect(after[`fichiers/${report.ids.get(attached)}`]).toEqual(before[`fichiers/${attached}`])
    expect(importLines(report).join("\n")).not.toMatch(/Offre tarifaire|example\.invalid/)
  })

  it("should check everything and write nothing without --yes", async () => {
    const before = objects.size
    const { slug, report } = await bring(source, false)
    expect(importLines(report)).toEqual([
      `org import : dossier vérifié ; rien n'est écrit sans --yes. Serait créée : ${slug}.`,
      "  membres : 4 rapproché(s) par leur adresse, 1 absent(s) de cette instance (à inviter)",
      "  fichiers joints : 1",
    ])
    expect({ objects: objects.size, orgs: (await fx.admin`select 1 from platform.orgs where slug = ${slug}`).length }).toEqual({ objects: before, orgs: 0 })
  })

  it("should refuse a folder altered, linked elsewhere, or naming a file the format does not know", async () => {
    const altered = forged((rows) => rows("blocks", (row) => ({ ...row, text: "autre" })), false)
    expect(await refusal(altered)).toBe("donnees/blocks.jsonl n'est pas celui du manifeste : dossier abîmé ou modifié")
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
    const climbing = forged((_rows, dir) => {
      const file = path.join(dir, "manifeste.json")
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"))
      manifest.fichiers["fichiers/../../secret"] = { sha256: "", octets: 0 }
      fs.writeFileSync(file, JSON.stringify(manifest))
    })
    expect(await refusal(climbing)).toBe("manifeste.json nomme un fichier que le format ne connaît pas")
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
