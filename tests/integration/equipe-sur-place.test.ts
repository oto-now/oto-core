// @vitest-environment node
// Un dossier de Tout le monde devient une équipe sur place, à tout niveau (`team.from_folder`, `noeuds-et-arbre.md`, #445),
// sur une vraie base. Trois preuves : l'aperçu annonce exactement les niveaux que le geste donne ; le calcul TypeScript et
// celui de la base s'accordent sur l'équipe rangée en profondeur, dont les règles se comptent depuis son dossier ; et
// aucun droit ne change pour les équipes existantes, comparées au calcul de la migration d'avant.
import { readFileSync } from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { nodeDecisions } from "../../packages/plateforme/server/access"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { transferOwner } from "../../packages/plateforme/server/admin/nodes"
import { resolveIdentity } from "../../packages/plateforme/server/identity"
import { duplicateNode } from "../../packages/plateforme/server/nodes/duplicate"
import { findNode } from "../../packages/plateforme/server/nodes/lookup"
import { moveNode, structureOf } from "../../packages/plateforme/server/nodes/move"
import { trashNode } from "../../packages/plateforme/server/nodes/trash"
import { visibleTree } from "../../packages/plateforme/server/nodes/tree"
import { shareNode } from "../../packages/plateforme/server/shares"
import { folderTeamImpact, teamFromFolder } from "../../packages/plateforme/server/team-from-folder"
import { teamFromFolderFunction } from "../../packages/plateforme/server/team-from-folder-function"
import { offersTeamFromFolder } from "../../packages/plateforme/server/team-from-folder-setting"
import { assistantFunctions } from "../../packages/plateforme/server/catalog/registry"
import { createTeam, deleteTeam } from "../../packages/plateforme/server/teams"
import type { Person, RuleSpec } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, failureOf, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
const WHO = ["ada", "claire", "lea", "paul", "marc", "s", "t"] as const satisfies readonly Person[]
/**
 * Les membres que l'aperçu nomme : ni `s`, entré par un accès sans être membre, ni `t`, que l'aperçu compte comme le simple
 * membre qu'il est, sans l'accès de l'équipe plateforme qui lui garde la gestion (`readMemberCallers`, comme un déplacement).
 */
const MEMBERS = ["ada", "claire", "lea", "paul", "marc"] as const satisfies readonly Person[]

/** `commun/atelier` et ses contenus : deux pages de Tout le monde, une page Privée de Léa, une page de Ventes et la sienne. */
const FOLDER = "commun/atelier"
const RULES: RuleSpec[] = [
  { node: "commun", team: "support", level: "write" },
  { node: "commun", user: "lea", level: "none" },
  { node: "commun", org: true, level: "write" },
  { node: `${FOLDER}/plans`, team: "ventes", level: "write" },
  { node: `${FOLDER}/plans`, user: "marc", level: "none" },
  // Sans elle, la lecture gardée ouvrirait à Léa cette page de Ventes, fermée par la règle de « commun » : le geste serait refusé.
  { node: `${FOLDER}/offre`, user: "lea", level: "none" },
]

const migration = (name: string) => readFileSync(path.join(process.cwd(), "packages/plateforme/migrations", name), "utf8")

describe.skipIf(!sqlConfigured)(sqlConfigured ? "folder turned into a team" : `folder turned into a team (${SQL_SKIP_REASON})`, { timeout: SETUP_TIMEOUT }, () => {
  let seed: SeededData

  beforeAll(() => {
    vi.stubEnv("PLATFORM_TEAM_FROM_FOLDER", "1")
    seed = seedWithAdmin()
  })

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  /** Une organisation neuve, avec le dossier à transformer ; le propriétaire de deux de ses pages est posé après coup. */
  async function fresh(rules: RuleSpec[] = RULES): Promise<ReferenceOrgSql> {
    const ref = await seedReferenceOrg(seed, {
      nodes: ["commun", FOLDER, `${FOLDER}/plans`, `${FOLDER}/plans/detail`, `${FOLDER}/note`, `${FOLDER}/offre`, `${FOLDER}/offre/annexe`].map((one) => ({ path: one, title: one.split("/").at(-1) ?? one })),
    })
    await seed.admin`update platform.nodes set owner_kind = 'user', owner_user_id = ${ref.people.lea.id} where org_id = ${ref.org.id} and path = ${`${FOLDER}/note`}`
    await seed.admin`update platform.nodes set owner_kind = 'team', owner_team_id = ${ref.teamOf("ventes", "lea").id} where org_id = ${ref.org.id} and starts_with(path, ${`${FOLDER}/offre`})`
    if (rules.length > 0) await ref.addRules(rules)
    return ref
  }

  const session = async (ref: ReferenceOrgSql, person: Person) => {
    const { id, email } = ref.people[person]
    const db = asCaller(id, email)
    return { db, identity: await resolveIdentity(db, ref.org.host, { userId: id, email }) }
  }

  type Placed = { id: string; path: string; owner_kind: string; owner_team_id: string | null }
  const placed = (ref: ReferenceOrgSql) =>
    seed.admin<Placed[]>`select id, path, owner_kind, owner_team_id from platform.nodes where org_id = ${ref.org.id} order by path`

  /** Le niveau de chacun sur chaque nœud, par le service, et les écarts avec la base sous la même session. */
  async function levels(ref: ReferenceOrgSql): Promise<{ of: Map<string, number>; gaps: string[] }> {
    const nodes = await placed(ref)
    const of = new Map<string, number>()
    const gaps: string[] = []
    for (const who of WHO) {
      const { db, identity } = await session(ref, who)
      const decided = await nodeDecisions(db, identity, nodes.map((node) => node.id))
      const inBase = await db.tx((sql) => sql<{ id: string; level: number }[]>`
        select n.id, platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) as level from platform.nodes n where n.org_id = ${ref.org.id}`)
      const base = new Map(inBase.map((row) => [row.id, row.level]))
      for (const node of nodes) {
        const level = decided.get(node.id)?.level ?? 0
        of.set(`${who} ${node.path}`, level)
        if (level !== (base.get(node.id) ?? 0)) gaps.push(`${who} ${node.path} ts=${level} sql=${base.get(node.id) ?? 0}`)
      }
    }
    return { of, gaps }
  }

  const refusalOf = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: { code: string; message: string; details?: { reason?: string } }) => ({ code: error.code, reason: error.details?.reason, message: error.message }),
    )

  it.each([true, false])("should give exactly the access the preview announces, without moving a path (organisation_reads: %s)", async (organisationReads) => {
    const ref = await fresh()
    const { db, identity } = await session(ref, "ada")
    const before = { nodes: await placed(ref), levels: await levels(ref) }
    const args = { folder: FOLDER, name: "Atelier France", organisation_reads: organisationReads }
    const impact = await folderTeamImpact(db, identity, args)
    expect(await placed(ref)).toEqual(before.nodes)
    const { data } = await teamFromFolder(db, identity, args)
    const after = { nodes: await placed(ref), levels: await levels(ref) }

    expect(data).toMatchObject({ slug: "atelier_france", name: "Atelier France", folder: FOLDER, contents: 3 })
    // Les adresses : les mêmes, plus le Contexte ; les contenus de Tout le monde passent, les autres gardent leur espace.
    expect(after.nodes.map((node) => node.path)).toEqual([...before.nodes.map((node) => node.path), `${FOLDER}/contexte`].sort())
    const owners = new Map(after.nodes.map((node) => [node.path, node.owner_team_id ?? node.owner_kind]))
    const ventes = ref.teamOf("ventes", "lea").id
    expect([FOLDER, `${FOLDER}/contexte`, `${FOLDER}/plans`, `${FOLDER}/plans/detail`].map((one) => owners.get(one))).toEqual([data.id, data.id, data.id, data.id])
    expect([`${FOLDER}/note`, `${FOLDER}/offre`, `${FOLDER}/offre/annexe`, "commun"].map((one) => owners.get(one))).toEqual(["user", ventes, ventes, "org"])
    expect([before.levels.gaps, after.levels.gaps]).toEqual([[], []])

    // L'aperçu, comparé aux niveaux réels d'avant et d'après sur le dossier et les contenus qui le suivent.
    // Le contenu de Ventes rangé dessous garde son espace, mais lit la règle du dossier avant celle de « commun » : l'aperçu le dit.
    const under = before.nodes.map((node) => node.path).filter((one) => one === FOLDER || one.startsWith(`${FOLDER}/`))
    const real = MEMBERS.map((who) => {
      const pairs = under.map((one) => [before.levels.of.get(`${who} ${one}`) ?? 0, after.levels.of.get(`${who} ${one}`) ?? 0])
      const lost = pairs.some(([a, b]) => a > 0 && b === 0)
      const gained = pairs.some(([a, b]) => a === 0 && b > 0)
      return { id: ref.people[who].id, before: before.levels.of.get(`${who} ${FOLDER}`) ?? 0, after: after.levels.of.get(`${who} ${FOLDER}`) ?? 0, kind: lost ? "lost" : gained ? "gained" : pairs.some(([a, b]) => a !== b) ? "changed" : null }
    })
    const announced = (["lost", "gained", "changed"] as const).flatMap((kind) => impact[kind].map(({ userId, before: from, after: to }) => ({ id: userId, before: from, after: to, kind }))).filter((one) => one.id !== ref.people.t.id)
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)
    expect([...announced].sort(byId)).toEqual(real.filter((one) => one.kind !== null).sort(byId))
    expect(impact).toMatchObject({ contents: 2, kept: 3, organisationReads, lead: ref.people.ada.name })

    // Une règle du dossier du dessus n'ouvre plus rien dans l'équipe ; hors du dossier, aucun niveau ne change.
    expect(before.levels.of.get(`paul ${FOLDER}`)).toBe(2)
    expect(after.levels.of.get(`paul ${FOLDER}`)).toBe(organisationReads ? 1 : 0)
    expect(after.levels.of.get(`lea ${FOLDER}`)).toBe(organisationReads ? 1 : 0)
    const elsewhere = [...before.levels.of].filter(([key]) => !under.some((one) => key.endsWith(` ${one}`)))
    expect(elsewhere.filter(([key, level]) => after.levels.of.get(key) !== level)).toEqual([])
  })

  it("should summarize for assistants who loses access, and run once confirmed", async () => {
    const ref = await fresh()
    const context = { ...(await session(ref, "ada")), ctx: null } as unknown as FunctionContext
    const args = teamFromFolderFunction.schema.parse({ folder: FOLDER, organisation_reads: false }) as never
    const summary = await teamFromFolderFunction.summarize?.(context, args)
    const done = await teamFromFolderFunction.run(context, args)

    expect(summary?.text).toContain(`About to turn ${FOLDER} « atelier » into team atelier, in place`)
    expect(summary?.text).toMatch(new RegExp(`Lose access: .*${ref.people.marc.name}`))
    expect(summary?.data).toMatchObject({ path: FOLDER, contents: 2, kept: 3, organisation_reads: false, team: { slug: "atelier" } })
    expect(done).toMatchObject({ data: { slug: "atelier", folder: FOLDER, contents: 2 }, next: ["member.set_teams", "node.share"] })
  })

  it("should refuse what cannot become a team, in the service, before any write", async () => {
    const ref = await fresh([])
    const ada = await session(ref, "ada")
    const tried = (folder: string, name?: string) => refusalOf(folderTeamImpact(ada.db, ada.identity, { folder, ...(name ? { name } : {}) }))
    await seed.admin`insert into platform.nodes (org_id, parent_id, path, title, kind, summary, meta) select org_id, id, 'commun/liste', 'Liste', 'table', 'Une liste.', '{"columns": [{"name": "cle", "type": "text"}], "key": "cle"}' from platform.nodes where org_id = ${ref.org.id} and path = 'commun'`
    const reasons = {
      root: await tried("guide"),
      private: await tried("private"),
      context: await tried("contexte"),
      table: await tried("commun/liste"),
      team_folder: await tried("ventes"),
      team_content: await tried("ventes/devis"),
      private_page: await tried(`${FOLDER}/note`),
      unknown: await tried("commun/absent"),
      name: await tried(FOLDER, "Ventes"),
      reserved: await tried(FOLDER, "Journal"),
    }
    expect(Object.fromEntries(Object.entries(reasons).map(([key, one]) => [key, one?.reason ?? one?.code]))).toEqual({
      root: "root",
      private: "private",
      context: "context",
      table: "kind",
      team_folder: "team_folder",
      team_content: "other_space",
      private_page: expect.stringMatching(/other_space|not_found/),
      unknown: "not_found",
      name: "name_taken",
      reserved: "reserved_slug",
    })
    const claire = await session(ref, "claire")
    expect((await refusalOf(teamFromFolder(claire.db, claire.identity, { folder: FOLDER })))?.code).toBe("forbidden")

    // La lecture gardée ouvrirait la page de Ventes rangée dessous : refusé, sauf à réserver le dossier à l'équipe.
    expect((await tried(FOLDER))?.reason).toBe("opens_other_space")
    expect(await refusalOf(folderTeamImpact(ada.db, ada.identity, { folder: FOLDER, organisation_reads: false }))).toBeNull()
    await seed.admin`delete from platform.nodes where org_id = ${ref.org.id} and starts_with(path, ${`${FOLDER}/offre`})`

    // Le lien public d'abord coupé ; la page qui tient l'adresse du Contexte, même à la corbeille ; le dossier à la corbeille.
    await shareNode(ada.db, ada.identity, { path: FOLDER, include_children: true })
    expect((await tried(FOLDER))?.reason).toBe("public_link")
    await seed.admin`update platform.node_shares set revoked_at = now() where org_id = ${ref.org.id}`
    await seed.admin`insert into platform.nodes (org_id, parent_id, path, title, summary, deleted_at) select org_id, id, path || '/contexte', 'Contexte', 'Une page.', now() from platform.nodes where org_id = ${ref.org.id} and path = ${FOLDER}`
    expect(await tried(FOLDER)).toMatchObject({ reason: "context_taken", message: expect.stringContaining("in the trash") })
    await seed.admin`update platform.nodes set deleted_at = null where org_id = ${ref.org.id} and path = ${`${FOLDER}/contexte`}`
    expect((await tried(FOLDER))?.reason).toBe("context_taken")
    // Renommée, la page garde `contexte` comme ancien chemin : le refus demeure, et ne conseille pas de la renommer.
    await seed.admin`update platform.nodes set path = ${`${FOLDER}/ancien_contexte`} where org_id = ${ref.org.id} and path = ${`${FOLDER}/contexte`}`
    expect(await tried(FOLDER)).toMatchObject({ reason: "context_taken", message: expect.stringContaining("former path of another page. Erase that page for good") })
    await seed.admin`update platform.nodes set deleted_at = now() where org_id = ${ref.org.id} and starts_with(path, ${FOLDER})`
    expect((await tried(FOLDER))?.code).toBe("not_found")
  })

  it("should refuse in the database too: a member, a team content, a personal space", async () => {
    const ref = await fresh([])
    const nodes = new Map((await placed(ref)).map((node) => [node.path, node.id]))
    const call = async (who: Person, folder: string) => {
      const { db } = await session(ref, who)
      return (await failureOf(db.tx((sql) => sql`select * from platform.team_from_folder(${ref.org.id}, ${nodes.get(folder) ?? null}, 'neuve', 'Neuve', true, array(select id from platform.nodes where org_id = ${ref.org.id}))`)))?.code
    }
    expect([await call("claire", FOLDER), await call("ada", "ventes"), await call("ada", "ventes/devis"), await call("ada", "private/ada"), await call("ada", "guide")]).toEqual(["42501", "22023", "22023", "22023", "22023"])
  })

  it("should keep a team off a public link set above it, before and after, in the service and in the database", async () => {
    const ref = await fresh([])
    const ada = await session(ref, "ada")
    const args = { folder: FOLDER, organisation_reads: false }
    const nodes = new Map((await placed(ref)).map((node) => [node.path, node.id]))
    const direct = async () =>
      (await failureOf(ada.db.tx((sql) => sql`select * from platform.team_from_folder(${ref.org.id}, ${nodes.get(FOLDER) ?? null}, 'atelier', 'Atelier', false, array(select id from platform.nodes where org_id = ${ref.org.id}))`)))?.code
    await shareNode(ada.db, ada.identity, { path: "commun", include_children: true })
    expect(await refusalOf(folderTeamImpact(ada.db, ada.identity, args))).toMatchObject({ reason: "public_link_above", message: expect.stringContaining("commun is shared on the web") })
    expect(await direct()).toBe("22023")

    // Le lien de « commun » seul ne sert rien de ce qu'il range : le geste passe, puis ses sous-contenus ne s'y ajoutent plus.
    await shareNode(ada.db, ada.identity, { path: "commun", include_children: false })
    await teamFromFolder(ada.db, ada.identity, args)
    const after = await session(ref, "ada")
    const share = (include_children?: boolean) => refusalOf(shareNode(after.db, after.identity, { path: "commun", ...(include_children === undefined ? {} : { include_children }) }))
    expect(await share(true)).toMatchObject({ reason: "holds_team" })
    expect([await share(), await share(false)]).toEqual([null, null])
    await seed.admin`update platform.node_shares set revoked_at = now() where org_id = ${ref.org.id}`
    expect(await share(true)).toMatchObject({ reason: "holds_team" })
    expect(await share(false)).toBeNull()
  })

  it("should keep the folder of a team and its Contexte in its space at any level, for the administrator too", async () => {
    const ref = await fresh([])
    const ada = await session(ref, "ada")
    await teamFromFolder(ada.db, ada.identity, { folder: FOLDER, organisation_reads: false })
    const after = await session(ref, "ada")
    const mine = `user:${ref.people.ada.email}`
    const moved = (one: string, owner: string) => refusalOf(transferOwner(after.db, after.identity, { path: one, owner }))
    for (const owner of ["org", "inherit", mine]) expect(await moved(FOLDER, owner)).toMatchObject({ code: "invalid_arguments", reason: "team_folder" })
    for (const owner of ["org", mine]) expect(await moved(`${FOLDER}/contexte`, owner)).toMatchObject({ code: "invalid_arguments", reason: "context" })
    // Une page rangée dedans change d'espace comme avant.
    expect(await moved(`${FOLDER}/plans`, "org")).toBeNull()
  })

  it("should count the pages their own rules leave open to the whole organisation when the folder stops being read", async () => {
    const ref = await fresh([
      { node: `${FOLDER}/plans`, org: true, level: "write" },
      { node: `${FOLDER}/offre`, user: "lea", level: "none" },
    ])
    const { db, identity } = await session(ref, "ada")
    // « plans » et « detail », qui en hérite ; la page de Ventes et la page Privée ne passent pas à l'équipe.
    expect((await folderTeamImpact(db, identity, { folder: FOLDER, organisation_reads: false })).stillOpen).toBe(2)
    const summary = await teamFromFolderFunction.summarize?.({ db, identity } as never, { folder: FOLDER, organisation_reads: false } as never)
    expect(summary?.text).toContain("2 contents under it stay open to the whole organisation by their own rules")
    await teamFromFolder(db, identity, { folder: FOLDER, organisation_reads: false })
    const paul = await session(ref, "paul")
    const nodes = new Map((await placed(ref)).map((node) => [node.path, node.id]))
    const idOf = (one: string) => nodes.get(one) ?? ""
    const levels = await nodeDecisions(paul.db, paul.identity, [FOLDER, `${FOLDER}/plans`, `${FOLDER}/plans/detail`].map(idOf))
    expect([FOLDER, `${FOLDER}/plans`, `${FOLDER}/plans/detail`].map((one) => levels.get(idOf(one))?.level ?? 0)).toEqual([0, 2, 2])
  })

  it("should say that keeping the organisation reading includes people a rule above kept out", async () => {
    const summary = async (rules?: RuleSpec[]) => {
      const { db, identity } = await session(await fresh(rules), "ada")
      return (await teamFromFolderFunction.summarize?.({ db, identity } as never, { folder: FOLDER, organisation_reads: true } as never))?.text
    }
    expect(await summary()).toContain("The whole organisation keeps reading it, including people a rule above kept out (")
    expect(await summary([{ node: "commun", org: true, level: "write" }])).toContain("The whole organisation keeps reading it (")
  })

  it("should stay closed on every door until the instance opens it, and write nothing", async () => {
    const ref = await fresh()
    const { db, identity } = await session(ref, "ada")
    const before = await placed(ref)
    for (const value of ["", "0", "true"]) {
      vi.stubEnv("PLATFORM_TEAM_FROM_FOLDER", value)
      try {
        for (const act of [folderTeamImpact, teamFromFolder]) await expect(act(db, identity, { folder: FOLDER })).rejects.toMatchObject({ code: "forbidden", details: { reason: "not_open" } })
        expect(assistantFunctions().map((fn) => fn.name)).not.toContain("team.from_folder")
        expect(offersTeamFromFolder(identity)).toBe(false)
      } finally {
        vi.stubEnv("PLATFORM_TEAM_FROM_FOLDER", "1")
      }
    }
    expect(await placed(ref)).toEqual(before)
    expect(assistantFunctions().map((fn) => fn.name)).toContain("team.from_folder")
    expect(offersTeamFromFolder(identity)).toBe(true)
    const paul = await session(ref, "paul")
    expect(offersTeamFromFolder(paul.identity)).toBe(false)
  })

  it("should hold the folder in place at any level, and the folders above it", async () => {
    const ref = await fresh()
    const { db, identity: early } = await session(ref, "ada")
    await teamFromFolder(db, early, { folder: FOLDER, name: "Atelier" })
    const { identity } = await session(ref, "ada")

    expect(await structureOf(db, identity, { path: FOLDER, kind: "page" })).toEqual({ kind: "team", team: "Atelier" })
    expect(await structureOf(db, identity, { path: "commun", kind: "page" })).toEqual({ kind: "holder", team: "Atelier", folder: FOLDER })
    expect(await structureOf(db, identity, { path: `${FOLDER}/plans`, kind: "page" })).toBeNull()
    for (const from of [FOLDER, "commun"]) {
      expect((await refusalOf(moveNode(db, identity, { path: from, new_path: "annonces/ailleurs" })))?.message, from).toContain("cannot move")
      expect((await refusalOf(trashNode(db, identity, { path: from })))?.message, from).toContain("cannot be deleted")
      expect((await refusalOf(duplicateNode(db, identity, { path: from })))?.message, from).toContain("cannot be duplicated")
    }
    expect((await refusalOf(shareNode(db, identity, { path: FOLDER, include_children: false })))?.message).toContain("cannot be shared on the web")
    expect(await refusalOf(shareNode(db, identity, { path: "commun", include_children: false }))).toBeNull()
    // Une page de l'équipe bouge comme avant, et l'arbre sert le dossier de chaque équipe.
    await moveNode(db, identity, { path: `${FOLDER}/plans`, new_path: `${FOLDER}/plans_france` })
    expect(await findNode(db, identity, `${FOLDER}/plans_france/detail`)).not.toBeNull()
    expect((await visibleTree(db, identity, { include: "teams" })).teams).toContainEqual({ slug: "atelier", name: "Atelier", folder: FOLDER })
  })

  it("should leave an ordinary new team as it was, and delete an empty team in place with its folder", async () => {
    const ref = await fresh([])
    const { db, identity } = await session(ref, "ada")
    const { data: ordinary } = await createTeam(db, identity, { name: "Achats" })
    const born = await seed.admin`select n.path, n.kind, n.title, n.owner_team_id = ${ordinary.id} as own from platform.nodes n where n.org_id = ${ref.org.id} and n.owner_team_id = ${ordinary.id} order by n.path`
    const { data: made } = await teamFromFolder(db, identity, { folder: "annonces" })

    expect(born).toEqual([
      { path: "achats", kind: "page", title: "Achats", own: true },
      { path: "achats/contexte", kind: "context", title: "Contexte", own: true },
    ])
    await deleteTeam(db, identity, made.id)
    expect((await placed(ref)).filter((node) => node.path.startsWith("annonces"))).toEqual([])
  })

  it("should change no level of the existing teams: the former calculation and this one agree for every person and node", async () => {
    const body = migration("20261229101500_v3_6_0.sql")
    const start = body.indexOf("CREATE OR REPLACE FUNCTION platform.node_level_of(p_user")
    const former = body.slice(start, body.indexOf("REVOKE ALL ON FUNCTION platform.node_level_of(", start)).replace("platform.node_level_of(", "pg_temp.node_level_before(")
    const scenarios: RuleSpec[][] = [
      [],
      RULES,
      [
        { node: "guide", org: true, level: "write" },
        { node: "guide", user: "lea", level: "none" },
        { node: "ventes", team: "support", level: "read" },
        { node: "ventes/devis", team: "support", level: "none" },
        { node: "ventes/devis", user: "claire", level: "read" },
        { node: "ventes/zone", org: true, level: "read" },
        { node: "commun", team: "ventes", level: "none" },
        { node: FOLDER, team: "ventes", level: "manage" },
        { node: "private/claire", user: "lea", level: "read" },
      ],
    ]
    for (const rules of scenarios) {
      const ref = await fresh(rules)
      const rows = await seed.admin.begin(async (sql) => {
        await sql.unsafe(former)
        return sql<{ path: string; before: number; after: number }[]>`
          select n.path, pg_temp.node_level_before(p.id, n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) as before,
                 platform.node_level_of(p.id, n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) as after
            from platform.nodes n cross join unnest(${WHO.map((who) => ref.people[who].id)}::uuid[]) as p(id)
           where n.org_id = ${ref.org.id}`
      })
      expect(rows.length).toBeGreaterThan(150)
      expect(new Set(rows.map((row) => row.after)).size).toBe(4)
      expect(rows.filter((row) => row.before !== row.after)).toEqual([])
    }
  })
})
