// @vitest-environment node
// Une équipe désigne son dossier par son identifiant (`teams.root_node_id`, `noeuds-et-arbre.md`, #445) : la base l'écrit
// quand le dossier naît, à la création de l'équipe comme à l'import d'une organisation, qui insère les équipes avant
// l'arbre ; aucune session ne l'écrit. Le dossier de Ventes est ici déplacé par l'outillage à une adresse qui n'est plus
// le slug de l'équipe : tout ce qui le retrouve (Contexte, invités, partages, droit d'y passer un contenu, suppression)
// le retrouve encore ; relu par l'adresse, chacun de ces gestes serait vide ou refusé.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { structureOf } from "../../packages/plateforme/server/nodes/move"
import { guestTeams } from "../../packages/plateforme/server/nodes/guest-entries"
import { refuseDestination } from "../../packages/plateforme/server/nodes/space-pass"
import { findNode } from "../../packages/plateforme/server/nodes/lookup"
import { nodeTeamGuests } from "../../packages/plateforme/server/team-guests"
import { teamPanel } from "../../packages/plateforme/server/team-panel"
import { teamShares } from "../../packages/plateforme/server/team-shares"
import { createTeam, deleteTeam, describeTeamDeletion } from "../../packages/plateforme/server/teams"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { failureOf, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData, type TestSql } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
/** L'adresse du dossier de Ventes après son déplacement : ni son slug, ni le premier niveau. */
const FOLDER = "commun/ventes_france"

describe.skipIf(!sqlConfigured)(sqlConfigured ? "folder of a team on a real database" : `folder of a team on a real database (${SQL_SKIP_REASON})`, { timeout: SETUP_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  /** L'identité servie, relue en base : ses équipes portent le chemin réel de leur dossier. */
  const identityOf = async (person: Person) => {
    const rows = await seed.admin<{ id: string; path: string }[]>`
      select t.id, f.path from platform.teams t join platform.nodes f on f.id = t.root_node_id where t.org_id = ${ref.org.id}`
    const folders = new Map(rows.map((row) => [row.id, row.path]))
    const identity = ref.identityOf(person)
    return { ...identity, teams: identity.teams.map((team) => ({ ...team, folder: folders.get(team.id) ?? "" })) }
  }

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed, {
      nodes: [
        { path: "commun", title: "Commun" },
        { path: "ventes/devis", title: "Devis" },
        { path: "ventes/tarifs", title: "Tarifs" },
      ],
      rules: [
        { node: "ventes", user: "marc", level: "read" },
        { node: "ventes/devis", team: "support", level: "read" },
      ],
    })
    const move = (sql: TestSql) => sql`
      update platform.nodes set path = ${FOLDER}, parent_id = (select id from platform.nodes where org_id = ${ref.org.id} and path = 'commun')
       where org_id = ${ref.org.id} and path = 'ventes'`
    // La base tient le dossier en place, comme son Contexte ; la garde est levée le temps de le poser ailleurs.
    expect(await failureOf(move(seed.admin))).toMatchObject({ code: "23514", message: "a Contexte node does not move" })
    await seed.admin.begin(async (sql) => {
      await sql`alter table platform.nodes disable trigger nodes_guard`
      await move(sql as unknown as TestSql)
      await sql`alter table platform.nodes enable trigger nodes_guard`
    })
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  it("should point every team to its folder, written by the database when the folder is born, never by a session", async () => {
    const teams = await seed.admin<{ slug: string; path: string; owned: boolean }[]>`
      select t.slug, f.path, f.owner_team_id = t.id as owned from platform.teams t left join platform.nodes f on f.id = t.root_node_id
       where t.org_id = ${ref.org.id} order by t.slug`
    const refused = await failureOf((await ref.db("ada")).tx((sql) => sql`update platform.teams set root_node_id = null where org_id = ${ref.org.id}`))

    expect(teams).toEqual([
      { slug: "support", path: "support", owned: true },
      { slug: "ventes", path: FOLDER, owned: true },
    ])
    expect(refused?.code).toBe("42501")
    const [other] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = 'guide'`
    const inserted = await failureOf(
      (await ref.db("ada")).tx((sql) => sql`insert into platform.teams (org_id, slug, name, root_node_id) values (${ref.org.id}, 'pirate', 'Pirate', ${other.id})`),
    )
    expect(inserted?.code).toBe("42501")
  })

  it("should keep the Contexte of a team one of its folder, wherever the folder is", async () => {
    const paths = await seed.admin<{ path: string; context: boolean }[]>`
      select n.path, platform.is_context_path(n.org_id, n.path) as context from platform.nodes n where n.org_id = ${ref.org.id} and n.path = any(${[`${FOLDER}/contexte`, "support/contexte"]}) order by n.path`
    const [former] = await seed.admin<{ context: boolean }[]>`select platform.is_context_path(${ref.org.id}, 'ventes/contexte') as context`

    expect(paths).toEqual([
      { path: `${FOLDER}/contexte`, context: true },
      { path: "support/contexte", context: true },
    ])
    expect(former.context).toBe(false)
  })

  it("should find the folder of the team for its guests, its shares, the guest view and what holds it in place", async () => {
    const db = await ref.db("lea")
    const lea = await identityOf("lea")
    const panel = await teamPanel(db, lea, "ventes")
    const page = (await findNode(db, lea, `${FOLDER}/tarifs`))!.node
    const shares = await teamShares(db, lea, "ventes")

    expect(panel.guests.map((guest) => guest.name)).toEqual(["Marc Petit"])
    expect(await nodeTeamGuests(db, lea, page)).toMatchObject({ team: { slug: "ventes", folder: FOLDER }, guests: [{ name: "Marc Petit", here: "read" }] })
    expect(shares.opened.map((one) => one.path)).toEqual([`${FOLDER}/devis`])
    expect((await guestTeams(await ref.db("paul"), await identityOf("paul"))).map((team) => [team.slug, team.entries.map((entry) => entry.path)])).toEqual([["ventes", [`${FOLDER}/devis`, `${FOLDER}/zone`]]])
  })

  it("should let a member pass a content to the team by writing on its folder, in the service and in the database", async () => {
    const db = await ref.db("lea")
    const lea = await identityOf("lea")
    const [mine] = await seed.admin<{ id: string }[]>`
      insert into platform.nodes (org_id, parent_id, path, title, summary, owner_kind, owner_user_id, created_by)
      select org_id, id, path || '/note', 'Note', 'Une note de Léa.', 'user', owner_user_id, owner_user_id from platform.nodes
       where org_id = ${ref.org.id} and owner_user_id = ${ref.people.lea.id} and path ~ '^private/[^/]+$' returning id`
    const node = (await seed.admin`select * from platform.nodes where id = ${mine.id}`)[0] as never
    const team = { id: ref.teamOf("ventes", "lea").id, name: "Ventes" }

    await expect(refuseDestination(db, lea, node, { resolved: { kind: "team", team }, parent: FOLDER })).resolves.toBeUndefined()
    expect(await failureOf(db.tx((sql) => sql`update platform.nodes set owner_kind = 'team', owner_team_id = ${team.id}, owner_user_id = null where id = ${mine.id}`))).toBeNull()
    await seed.admin`delete from platform.nodes where id = ${mine.id}`
  })

  it("should hold the folder of a team in place at the top of the tree", async () => {
    expect(await structureOf(await ref.db("ada"), await identityOf("ada"), { path: "support", kind: "page" })).toEqual({ kind: "team", team: "Support" })
  })

  it("should name what the team still owns, then leave with its folder and its Contexte, wherever they are", async () => {
    const db = await ref.db("ada")
    const ada = await identityOf("ada")
    const id = ref.teamOf("ventes", "lea").id
    const before = await describeTeamDeletion(db, ada, "ventes")
    await seed.admin`delete from platform.nodes where org_id = ${ref.org.id} and (starts_with(path, ${`${FOLDER}/`}) or owner_team_id = ${id}) and path <> ${FOLDER} and kind <> 'context'`
    await seed.admin`delete from platform.accounts where owner_team_id = ${id}`
    await deleteTeam(db, ada, id)
    const left = await seed.admin`select path from platform.nodes where org_id = ${ref.org.id} and starts_with(path, ${FOLDER})`

    expect(before.blockedBy?.nodes.map((node) => node.path)).toEqual(expect.arrayContaining([`${FOLDER}/devis`, `${FOLDER}/tarifs`]))
    expect(before.blockedBy?.nodes.map((node) => node.path)).not.toContain(`${FOLDER}/contexte`)
    expect(left).toEqual([])
  })

  it("should serve the folder of a team just created in the identity of its lead", async () => {
    const db = await ref.db("ada")
    const { data } = await createTeam(db, await identityOf("ada"), { name: "Achats" })
    const identity = await resolveIdentity(db, { id: ref.org.id }, { userId: ref.people.ada.id, email: ref.people.ada.email })

    expect(identity.teams.find((team) => team.id === data.id)).toMatchObject({ slug: "achats", folder: "achats" })
  })
})
