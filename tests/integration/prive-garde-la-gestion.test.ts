// @vitest-environment node
// La propriétaire d'un Privé garde la gestion avant toute règle (`droits-d-acces.md` § Niveaux et calcul ; décidé par
// Alexis le 18/12/2026, migration 20261218010758) sur une vraie base : Léa, membre de Ventes, partage un dossier de son
// Privé en lecture avec Ventes ; elle le gère toujours, dans le service (`nodeLevel`) comme dans la base
// (`node_level_for`), y écrit et retire le partage sous sa session, quand les autres membres de Ventes ont le niveau
// partagé. Une règle qui la nommerait sur son propre Privé est refusée avant toute écriture (`owner_subject`), par
// chaque porte : `POST rules` (`setNodeRule`), `PATCH nodes/rules` (`setNodesRules`), `node.share` dès le
// récapitulatif ; une règle déjà posée qui la nomme reste, sans compter pour elle. Portable : O de `seedReferenceOrg`,
// sessions `asCaller`.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { nodeLevel } from "../../packages/plateforme/server/access"
import { runCall } from "../../packages/plateforme/server/calls"
import { writeNode, type WriteOrigin } from "../../packages/plateforme/server/nodes/write"
import { setNodesRules } from "../../packages/plateforme/server/rule-sets"
import { listNodeRules, removeRule, setNodeRule } from "../../packages/plateforme/server/rules"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 60_000
const SUITE = "the owner of a private space keeps manage before any rule (20261218010758)"
const AGENT: WriteOrigin = { kind: "agent", ctx: null }
const FOLDER = "private/lea/projets"
const REFUSAL = `A rule naming the owner of the private space of ${FOLDER} would change nothing: its owner manages it whatever the rules. Share it with a team or another person.`

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: NETWORK_TIMEOUT }, () => {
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
  const write = (person: Person, path: string) => writeNode(dbOf(person), ref.identityOf(person), { path, title: "Page", summary: "Une page." }, AGENT)
  const ventes = () => ref.id("team-ventes")

  async function nodeAt(path: string) {
    const [row] = await seed.admin<{ id: string; owner_kind: string; owner_user_id: string | null }[]>`
      select id, owner_kind, owner_user_id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    if (!row) throw new Error(`no node ${path}`)
    return row
  }

  /** Le niveau du service et celui de la base (`node_level_for`), sous la même session. */
  async function levels(person: Person, path: string): Promise<[number, number]> {
    const { id } = await nodeAt(path)
    const service = await nodeLevel(dbOf(person), ref.identityOf(person), id)
    const [base] = await dbOf(person).tx((sql) => sql<{ level: number }[]>`
      select platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) as level from platform.nodes n where n.id = ${id}`)
    return [service, base?.level ?? -1]
  }

  /** Les règles du dossier, sujet et niveau, lues par la connexion d'administration. */
  async function rulesOf(path: string) {
    const { id } = await nodeAt(path)
    return seed.admin<{ subject_team_id: string | null; subject_user_id: string | null; level: string }[]>`
      select subject_team_id, subject_user_id, level from platform.access_rules where node_id = ${id} order by level`
  }

  /** Un `call` de la personne (`runCall`, la porte de l'assistant) : son résultat ou son refus. */
  async function call(person: Person, input: Parameters<typeof runCall>[1]) {
    const deps = { db: dbOf(person), identity: ref.identityOf(person), ctxCode: null, origin: "https://acme.test", activeConnectors: async () => new Set<string>() }
    return runCall(deps, input).then(
      (result) => ({ result, error: null }),
      (error: unknown) => ({ result: null, error }),
    )
  }

  it("should keep Léa at manage on her folder shared with her own team, and give its other members the shared level", async () => {
    await write("lea", FOLDER)
    expect(await nodeAt(FOLDER)).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.lea.id })
    const shared = await setNodeRule(dbOf("lea"), ref.identityOf("lea"), { path: FOLDER, subject: { kind: "team", id: ventes() }, level: "read" })
    expect(shared.data).toMatchObject({ path: FOLDER, level: "read", created: true })
    // Claire mène Ventes, mais le dossier est au Privé de Léa : la règle de l'équipe décide pour elle comme pour un membre.
    expect([await levels("lea", FOLDER), await levels("claire", FOLDER), await levels("marc", FOLDER)]).toEqual([
      [3, 3],
      [1, 1],
      [0, 0],
    ])
    // Elle écrit dessous, ce que la règle de son équipe lui refusait (« reserved to its owner »).
    await write("lea", `${FOLDER}/plan`)
    expect([await levels("lea", `${FOLDER}/plan`), await levels("claire", `${FOLDER}/plan`)]).toEqual([
      [3, 3],
      [1, 1],
    ])
    expect((await listNodeRules(dbOf("lea"), ref.identityOf("lea"), FOLDER)).owner).toEqual({ kind: "user", userId: ref.people.lea.id, userName: "Léa Roux" })
  })

  it("should refuse a rule naming Léa on her own private space, by every door, writing nothing", async () => {
    const before = await rulesOf(FOLDER)
    const single = await setNodeRule(dbOf("lea"), ref.identityOf("lea"), { path: FOLDER, subject: { kind: "user", id: ref.people.lea.id.toUpperCase() }, level: "none" }).catch((error: unknown) => error)
    expect(single).toMatchObject({ code: "invalid_arguments", message: REFUSAL, details: { reason: "owner_subject" } })

    const rules = { general: null, teams: [{ id: ventes(), level: "read" as const }], people: [{ id: ref.people.lea.id, level: "read" as const }] }
    const batch = await setNodesRules(dbOf("lea"), ref.identityOf("lea"), { nodes: [{ path: FOLDER, rules }] }).catch((error: unknown) => error)
    expect(batch).toMatchObject({
      code: "invalid_arguments",
      details: { reason: "blocked", blocked: [{ path: FOLDER, code: "invalid_arguments", message: REFUSAL }] },
    })

    const share = await call("lea", { function: "node.share", arguments: { path: FOLDER, subject: "person", name: "Léa Roux", level: "read" } })
    expect(share.result).toBeNull()
    expect(share.error).toMatchObject({ code: "invalid_arguments", message: REFUSAL })
    expect(JSON.stringify(share.error)).not.toContain("confirm_token")

    expect(await rulesOf(FOLDER)).toEqual(before)
  })

  it("should leave a rule already naming Léa uncounted for her, and let a rule set that keeps it go through", async () => {
    const { id } = await nodeAt(FOLDER)
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${id}, ${ref.people.lea.id}, 'none')`
    expect(await levels("lea", FOLDER)).toEqual([3, 3])
    // `people` absent : les règles des personnes restent, celle qui la nomme comprise ; seule celle de l'équipe change.
    const written = await setNodesRules(dbOf("lea"), ref.identityOf("lea"), { nodes: [{ path: FOLDER, rules: { general: null, teams: [{ id: ventes(), level: "write" }] } }] })
    expect(written.data.nodes).toMatchObject([{ path: FOLDER, changed: true }])
    expect([await levels("lea", FOLDER), await levels("claire", FOLDER)]).toEqual([
      [3, 3],
      [2, 2],
    ])
  })

  it("should let Léa remove the share of her own team under her session", async () => {
    const view = await listNodeRules(dbOf("lea"), ref.identityOf("lea"), FOLDER)
    const team = view.rules.find((rule) => rule.subject.kind === "team" && rule.subject.id === ventes())
    if (!team) throw new Error("no rule of Ventes")
    await removeRule(dbOf("lea"), ref.identityOf("lea"), team.id)
    expect([await levels("lea", FOLDER), await levels("claire", FOLDER)]).toEqual([
      [3, 3],
      [0, 0],
    ])
  })
})
