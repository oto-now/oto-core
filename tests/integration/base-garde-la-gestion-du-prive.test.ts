// @vitest-environment node
// La base dit la même chose que le service sur la règle du 18/12/2026 (`droits-d-acces.md` § Niveaux et calcul, § Sécurité
// et confidentialité ; migrations 20261218010758 et 20261218091116) : la personne d'un espace personnel garde la gestion
// de ses nœuds. Sur une vraie base : les autres personnes gardent leur niveau dans un dossier Privé partagé avec une
// équipe (membre de l'équipe, autre membre, administrateur) ; une règle qui nomme la propriétaire ne s'écrit pas sous une
// session, ni à l'ajout ni au changement de niveau (`access_rules_insert_manager`, `access_rules_update_manager`) ; le
// propriétaire d'un nœud Privé ne change que sous la session de sa personne, ou par une connexion privilégiée
// (`nodes_gesture_guard`) ; la copie d'un nœud Privé ne reprend aucune règle qui nomme la personne de la copie
// (`duplicate_subtree`) ; la propriétaire partie de l'organisation n'a plus rien sur ses anciens nœuds, dans le service
// comme dans la base. Portable : O de `seedReferenceOrg`, sessions `asCaller`.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { nodeLevel } from "../../packages/plateforme/server/access"
import { describeTransfer, transferOwner } from "../../packages/plateforme/server/admin/nodes"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { removeMember } from "../../packages/plateforme/server/members"
import { writeNode, type WriteOrigin } from "../../packages/plateforme/server/nodes/write"
import { setNodeRule } from "../../packages/plateforme/server/rules"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, failureOf, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const VERSION = "20261218091116"
const pending = (await pendingMigrations()).includes(VERSION)
const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 60_000
const AGENT: WriteOrigin = { kind: "agent", ctx: null }
const NOTES = "private/claire/notes"
const PLAN = `${NOTES}/plan`
const RLS = "new row violates row-level security policy for table \"access_rules\""

const suite = !sqlConfigured
  ? `the base keeps the owner of a private space at manage (${SQL_SKIP_REASON})`
  : pending
    ? `the base keeps the owner of a private space at manage (${pendingReason([VERSION])})`
    : "the base keeps the owner of a private space at manage, as the service does (20261218091116)"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  const dbOf = (person: Person) => asCaller(ref.people[person].id, ref.people[person].email)
  const userOf = (person: Person) => ref.people[person].id
  const write = (person: Person, path: string) => writeNode(dbOf(person), ref.identityOf(person), { path, title: "Page", summary: "Une page." }, AGENT)

  async function nodeAt(path: string) {
    const [row] = await seed.admin<{ id: string; lpath: string; owner_kind: string; owner_team_id: string | null; owner_user_id: string | null }[]>`
      select id, lpath::text as lpath, owner_kind, owner_team_id, owner_user_id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    if (!row) throw new Error(`no node ${path}`)
    return row
  }

  /** Le niveau du service et celui de la base (`node_level_for`), sous la même session. */
  async function levels(person: Person, path: string): Promise<[number, number]> {
    const { id } = await nodeAt(path)
    const service = await nodeLevel(dbOf(person), ref.identityOf(person), id)
    const [base] = await dbOf(person).tx((sql) => sql<{ level: number }[]>`
      select coalesce((select platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id)
                         from platform.nodes n where n.id = ${id}), 0) as level`)
    return [service, base?.level ?? -1]
  }

  /** Une écriture directe dans `access_rules` sous la session de la personne (RLS) : `null` ou le refus de la base. */
  async function insertRule(person: Person, path: string, subject: Person, level: string) {
    const { id } = await nodeAt(path)
    return failureOf(
      dbOf(person).tx((sql) => sql`
        insert into platform.access_rules (org_id, node_id, subject_user_id, level, created_by)
        values (${ref.org.id}, ${id}, ${userOf(subject)}, ${level}, ${userOf(person)})`),
    )
  }

  /** Les règles d'un nœud qui nomment une personne, lues par la connexion d'administration. */
  async function peopleRules(nodeId: string) {
    return seed.admin<{ subject_user_id: string; level: string }[]>`
      select subject_user_id, level from platform.access_rules where node_id = ${nodeId} and subject_user_id is not null order by level, subject_user_id`
  }

  /** Le changement de propriétaire d'un nœud sous la session de la personne : `null` ou le refus de la base. */
  async function giveToTeam(person: Person, path: string, team: string) {
    const { id } = await nodeAt(path)
    return failureOf(
      dbOf(person).tx((sql) => sql`update platform.nodes set owner_kind = 'team', owner_team_id = ${team}, owner_user_id = null where id = ${id}`),
    )
  }

  it("should keep the other people at their level in a private folder shared with a team: team member, other member, administrator", async () => {
    const shared = await setNodeRule(dbOf("claire"), ref.identityOf("claire"), { path: NOTES, subject: { kind: "team", id: ref.id("team-ventes") }, level: "write" })
    expect(shared.data).toMatchObject({ path: NOTES, level: "write", created: true })
    // Claire porte le dossier ; Léa est membre de Ventes ; Marc et Paul n'en sont pas ; Ada administre O, sans règle.
    expect({
      claire: await levels("claire", NOTES),
      lea: await levels("lea", NOTES),
      marc: await levels("marc", NOTES),
      paul: await levels("paul", NOTES),
      ada: await levels("ada", NOTES),
    }).toEqual({ claire: [3, 3], lea: [2, 2], marc: [0, 0], paul: [0, 0], ada: [0, 0] })
  })

  it("should refuse under the RLS a rule naming the owner of the private space, added or changed by her or by another manager", async () => {
    const { id } = await nodeAt(NOTES)
    // Paul gère le dossier par une règle `manage`, posée par la connexion d'administration.
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${id}, ${userOf("paul")}, 'manage')`
    expect(await levels("paul", NOTES)).toEqual([3, 3])
    const before = await peopleRules(id)

    expect(await insertRule("claire", NOTES, "claire", "read")).toMatchObject({ code: "42501", message: RLS })
    expect(await insertRule("paul", NOTES, "claire", "none")).toMatchObject({ code: "42501", message: RLS })
    expect(await peopleRules(id)).toEqual(before)
    // Une autre personne s'y nomme comme avant ; la propriétaire se nomme hors de son Privé (Ventes, qu'elle mène).
    expect(await insertRule("paul", NOTES, "marc", "read")).toBeNull()
    expect(await insertRule("claire", "ventes", "claire", "write")).toBeNull()

    // Une règle déjà en base qui la nomme reste, sans changer de niveau ; celle d'une autre personne change.
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${id}, ${userOf("claire")}, 'none')`
    const update = (person: Person, subject: Person) =>
      failureOf(dbOf(person).tx((sql) => sql`update platform.access_rules set level = 'write' where node_id = ${id} and subject_user_id = ${userOf(subject)}`))
    expect(await update("claire", "claire")).toMatchObject({ code: "42501", message: RLS })
    expect(await update("claire", "marc")).toBeNull()
    expect(await peopleRules(id)).toEqual([
      { subject_user_id: userOf("paul"), level: "manage" },
      { subject_user_id: userOf("claire"), level: "none" },
      { subject_user_id: userOf("marc"), level: "write" },
    ])
    expect(await levels("claire", NOTES)).toEqual([3, 3])
  })

  it("should let only the person of a private space change the space of its node in the service, before any write", async () => {
    await write("claire", PLAN)
    const { id } = await nodeAt(PLAN)
    expect(await nodeAt(PLAN)).toMatchObject({ owner_kind: "user", owner_user_id: userOf("claire") })
    // Paul gère le nœud (règle `manage` héritée de son dossier) et mène Support, où il écrit : le service le refuse, à
    // l'aperçu comme à l'écriture, sans rien écrire.
    expect(await levels("paul", PLAN)).toEqual([3, 3])
    const refused = { code: "forbidden", message: `${PLAN} is in the private space of ${ref.people.claire.name}: only that person changes its space.` }
    const byPaul = { path: PLAN, owner: "team:support" }
    expect(await describeTransfer(dbOf("paul"), ref.identityOf("paul"), byPaul).catch((error: unknown) => error)).toMatchObject(refused)
    expect(await transferOwner(dbOf("paul"), ref.identityOf("paul"), byPaul).catch((error: unknown) => error)).toMatchObject(refused)
    expect(await nodeAt(PLAN)).toMatchObject({ owner_kind: "user", owner_user_id: userOf("claire") })

    // Claire, sa personne, le donne à Ventes, qu'elle mène ; la connexion d'administration le lui rend.
    const done = await transferOwner(dbOf("claire"), ref.identityOf("claire"), { path: PLAN, owner: "team:ventes" })
    expect(done).toMatchObject({ path: PLAN, changed: 1 })
    expect(await nodeAt(PLAN)).toMatchObject({ owner_kind: "team", owner_team_id: ref.id("team-ventes"), owner_user_id: null })
    await seed.admin`update platform.nodes set owner_kind = 'user', owner_team_id = null, owner_user_id = ${userOf("claire")} where id = ${id}`
  })

  it("should change the owner of a private node only under the session of its person, or by a privileged connection", async () => {
    const { id } = await nodeAt(PLAN)
    expect(await nodeAt(PLAN)).toMatchObject({ owner_kind: "user", owner_user_id: userOf("claire") })
    // La même écriture, directe en base sous la session de Paul : `nodes_gesture_guard` la refuse.
    expect(await giveToTeam("paul", PLAN, ref.id("team-support"))).toEqual({
      code: "42501",
      message: `platform.nodes: the owner of ${PLAN} changes only under the session of the person of its private space`,
    })
    expect(await nodeAt(PLAN)).toMatchObject({ owner_kind: "user", owner_user_id: userOf("claire") })

    // Claire, sous sa session, le donne à Ventes, qu'elle mène.
    expect(await giveToTeam("claire", PLAN, ref.id("team-ventes"))).toBeNull()
    expect(await nodeAt(PLAN)).toMatchObject({ owner_kind: "team", owner_team_id: ref.id("team-ventes"), owner_user_id: null })
    // La connexion d'administration n'est pas jugée : le nœud revient à Claire.
    await seed.admin`update platform.nodes set owner_kind = 'user', owner_team_id = null, owner_user_id = ${userOf("claire")} where id = ${id}`
    expect(await nodeAt(PLAN)).toMatchObject({ owner_kind: "user", owner_user_id: userOf("claire") })
  })

  it("should not copy a rule naming the person of a private copy (duplicate_subtree)", async () => {
    await write("claire", "private/claire/brouillon")
    const { id } = await nodeAt("private/claire/brouillon")
    // Deux masquages déjà en base : l'un nomme Léa, l'autre Claire, la personne du Privé.
    await seed.admin`
      insert into platform.access_rules (org_id, node_id, subject_user_id, level)
      values (${ref.org.id}, ${id}, ${userOf("lea")}, 'none'), (${ref.org.id}, ${id}, ${userOf("claire")}, 'none')`
    const [copy] = await dbOf("claire").tx((sql) => sql<{ copy_id: string; copy_path: string }[]>`
      select copy_id, copy_path from platform.duplicate_subtree(${id}, '{}'::uuid[], 'brouillon_copie', 'Brouillon (copie)', 1)`)
    expect(copy?.copy_path).toBe("private/claire/brouillon_copie")
    expect(await nodeAt("private/claire/brouillon_copie")).toMatchObject({ owner_kind: "user", owner_user_id: userOf("claire") })
    // Le masquage de Léa reste ; celui qui nommait Claire, la personne de la copie, n'est pas repris.
    expect(await peopleRules(copy?.copy_id ?? "")).toEqual([{ subject_user_id: userOf("lea"), level: "none" }])
    expect(await levels("claire", "private/claire/brouillon_copie")).toEqual([3, 3])
  })

  it("should give nothing to the owner of a private space once she left the organisation, in the service and in the base", async () => {
    const carnet = "private/marc/carnet"
    await write("marc", carnet)
    expect(await levels("marc", carnet)).toEqual([3, 3])
    await removeMember(dbOf("ada"), ref.identityOf("ada"), userOf("marc"))
    const node = await nodeAt(carnet)
    // Le nœud garde sa personne : il n'est plus à elle de le gérer.
    expect(node).toMatchObject({ owner_kind: "user", owner_user_id: userOf("marc") })

    const entry = await resolveIdentity(dbOf("marc"), ref.org.host, { userId: userOf("marc"), email: ref.people.marc.email }).catch((error: unknown) => error)
    expect(entry).toMatchObject({ code: "not_member" })
    // Avec l'identité d'avant son départ, le service ne lit plus rien ; la base non plus, sous sa session comme hors session.
    expect(await levels("marc", carnet)).toEqual([0, 0])
    const [direct] = await seed.admin<{ level: number }[]>`
      select platform.node_level_of(${userOf("marc")}::uuid, n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) as level
        from platform.nodes n where n.id = ${node.id}`
    expect(direct).toEqual({ level: 0 })
  })
})
