// @vitest-environment node
// Passer dans l'espace de la destination (droits d'accès, § Propriétaires, déplacements, personnel ; décidé par JB le
// 17/12/2026, qui revient sur « un déplacement ne change pas l'espace » du 03/11 et sur « aucun geste de membre » du
// 14/12) sur une vraie base : un déplacement avec `space: "destination"` met le contenu dans l'espace de son nouveau
// parent, ses descendants du même espace avec lui, en une transaction ; les contenus d'autres personnes rangés dessous
// gardent le leur ; un descendant du même espace qu'on ne gère pas refuse tout, avant toute écriture. Sans l'argument,
// rien ne passe, et `node.move` dit comment le passer. L'aperçu (`moveImpact`) propose le passage et compte qui le verra.
// « Changer d'espace » (`changeSpace`) répare une page Privée déjà rangée dans le dossier de son équipe. Rien ne passe
// d'une organisation à l'autre. Portable : O de `seedReferenceOrg`, sessions `asCaller`.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { nodeLevel } from "../../packages/plateforme/server/access"
import { runCall, type CallInput } from "../../packages/plateforme/server/calls"
import { moveNode } from "../../packages/plateforme/server/nodes/move"
import { moveImpact } from "../../packages/plateforme/server/nodes/move-impact"
import { changeSpace, spaceChangeImpact } from "../../packages/plateforme/server/nodes/space-change"
import { TEAMS, type Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, seedWithAdmin, spyDb, SQL_SKIP_REASON, sqlConfigured, writesOf, type SeededData } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 60_000
const SUITE = "passing a content into the space of its destination (decided on 17/12/2026)"

const tag = () => Math.random().toString(16).slice(2, 8)

type Space = Person | "ventes" | "org"

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  /** O sans règle : chaque membre lit Tout le monde, l'administratrice le gère. */
  let ref: ReferenceOrgSql
  /** O où toute l'organisation écrit dans Tout le monde. */
  let open: ReferenceOrgSql

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
    open = await seedReferenceOrg(seed, { rules: [{ node: "guide", org: true, level: "write" }] })
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  const dbOf = (on: ReferenceOrgSql, person: Person) => asCaller(on.people[person].id, on.people[person].email)

  /** Un nœud semé par la connexion d'administration, sous le nœud du chemin parent, dans cet espace. */
  async function node(on: ReferenceOrgSql, path: string, space: Space, orgId = on.org.id): Promise<string> {
    const parent = path.slice(0, path.lastIndexOf("/")) || "guide"
    const [kind, team, user] = space === "org" ? ["org", null, null] : space === "ventes" ? ["team", on.id(TEAMS.ventes.id), null] : ["user", null, on.people[space].id]
    const [row] = await seed.admin<{ id: string }[]>`
      insert into platform.nodes (org_id, parent_id, path, title, summary, status, revision, owner_kind, owner_team_id, owner_user_id, created_by)
      values (${orgId}, (select id from platform.nodes where org_id = ${orgId} and path = ${parent}), ${path}, 'Page', 'Une page.', 'published', 1,
              ${kind}, ${team}, ${user}, ${on.people.ada.id})
      returning id`
    return row.id
  }

  /** L'espace écrit sur le nœud du chemin, relu par la connexion d'administration. */
  async function spaceAt(on: ReferenceOrgSql, path: string, orgId = on.org.id): Promise<string> {
    const [row] = await seed.admin<{ owner_kind: string; owner_team_id: string | null; owner_user_id: string | null }[]>`
      select owner_kind, owner_team_id, owner_user_id from platform.nodes where org_id = ${orgId} and path = ${path}`
    if (!row) return "absent"
    if (row.owner_kind === "org") return "org"
    if (row.owner_kind === "team") return row.owner_team_id === on.id(TEAMS.ventes.id) ? "ventes" : "another team"
    return (Object.keys(on.people) as Person[]).find((person) => on.people[person].id === row.owner_user_id) ?? "someone"
  }

  const level = (on: ReferenceOrgSql, person: Person, id: string) => nodeLevel(dbOf(on, person), on.identityOf(person), id)

  it("should pass a private page moved into a team folder into the team, with its sub-pages of the same space, another person's page under it keeping its space", async () => {
    const root = `private/lea/offre${tag()}`
    const id = await node(ref, root, "lea")
    await node(ref, `${root}/annexe`, "lea")
    await node(ref, `${root}/note_marc`, "marc")
    await node(ref, `${root}/note_marc/suite`, "lea")
    const target = `ventes/offre${tag()}`

    const impact = await moveImpact(dbOf(ref, "lea"), ref.identityOf("lea"), { path: root, new_path: target })
    // Claire, responsable de Ventes, et Ada, administratrice, la verront ; seule l'annexe suit (la suite est sous Marc).
    expect(impact.pass).toEqual({ space: "team", name: "Ventes", viewers: 2, gained: 2, heirs: 1, blocked: null })

    const moved = await moveNode(dbOf(ref, "lea"), ref.identityOf("lea"), { path: root, new_path: target, space: "destination" })
    expect(moved.space).toEqual({ space: "team", changed: true, followed: 1 })
    const spaces = await Promise.all([target, `${target}/annexe`, `${target}/note_marc`, `${target}/note_marc/suite`].map((path) => spaceAt(ref, path)))
    expect(spaces).toEqual(["ventes", "ventes", "marc", "lea"])
    // La responsable de l'équipe la gère, et peut donc en changer le partage.
    expect(await level(ref, "claire", id)).toBe(3)
  })

  it("should refuse the pass when a sub-page of the same space is not managed, writing nothing, and say so in the preview", async () => {
    // Un contenu d'équipe passé dans Tout le monde par la responsable, là où toute l'organisation écrit : une règle qui
    // la nomme en lecture sur une sous-page de l'équipe lui en retire la gestion.
    const root = `ventes/plan${tag()}`
    await node(open, root, "ventes")
    const child = await node(open, `${root}/partie`, "ventes")
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${open.org.id}, ${child}, ${open.people.claire.id}, 'read')`
    const target = `annonces/plan${tag()}`

    const impact = await moveImpact(dbOf(open, "claire"), open.identityOf("claire"), { path: root, new_path: target })
    expect(impact.pass).toMatchObject({ space: "all", name: open.org.name, blocked: "heirs" })
    const spy = spyDb(dbOf(open, "claire"))
    const refused = moveNode(spy.db, open.identityOf("claire"), { path: root, new_path: target, space: "destination" })
    await expect(refused).rejects.toMatchObject({ code: "forbidden", message: expect.stringContaining("of the same space that you do not manage") })
    expect(writesOf(spy.sent)).toEqual([])
    expect([await spaceAt(open, root), await spaceAt(open, target)]).toEqual(["ventes", "absent"])
  })

  it("should pass a private page whose sub-page names its owner in a rule: she manages her private space before any rule (1 ter)", async () => {
    const root = `private/lea/plan${tag()}`
    await node(ref, root, "lea")
    const child = await node(ref, `${root}/partie`, "lea")
    // Une règle qui nomme Léa en lecture sur sa propre sous-page, posée avant le 18/12 : elle ne compte plus pour elle.
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${child}, ${ref.people.lea.id}, 'read')`
    const target = `ventes/plan${tag()}`

    const impact = await moveImpact(dbOf(ref, "lea"), ref.identityOf("lea"), { path: root, new_path: target })
    expect(impact.pass).toMatchObject({ space: "team", name: "Ventes", heirs: 1, blocked: null })
    const moved = await moveNode(dbOf(ref, "lea"), ref.identityOf("lea"), { path: root, new_path: target, space: "destination" })
    expect(moved.space).toEqual({ space: "team", changed: true, followed: 1 })
    expect([await spaceAt(ref, target), await spaceAt(ref, `${target}/partie`)]).toEqual(["ventes", "ventes"])
  })

  it("should refuse to pass a node of another person's private space, at the preview and at the move, with the code of the transfer, writing nothing", async () => {
    // Une page du Privé de Léa que Claire gère par une règle, et Claire écrit dans Ventes : seule Léa en change l'espace
    // (`refuseOthersPrivateSpace`, comme le transfert ; la base le refuserait aussi, `nodes_gesture_guard`).
    const root = `private/lea/brouillon${tag()}`
    const id = await node(ref, root, "lea")
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${id}, ${ref.people.claire.id}, 'manage')`
    const target = `ventes/brouillon${tag()}`
    const claire = { db: dbOf(ref, "claire"), identity: ref.identityOf("claire") }

    const impact = await moveImpact(claire.db, claire.identity, { path: root, new_path: target })
    expect(impact.pass).toMatchObject({ space: "team", name: "Ventes", blocked: "owner" })
    const spy = spyDb(claire.db)
    const refusal = await moveNode(spy.db, claire.identity, { path: root, new_path: target, space: "destination" }).then(
      () => null,
      (error: { code?: string; message?: string }) => error,
    )
    // Le déplacement lui-même est refusé d'abord : seule Léa sort une page de son Privé (décidé par JB le 18/12/2026, #415).
    const lea = ref.people.lea.name
    expect(refusal).toMatchObject({ code: "forbidden", message: `${root} is in the private space of ${lea}: only that person moves it out of it.` })
    expect(writesOf(spy.sent)).toEqual([])
    // Le refus du transfert (`changeSpace`, `transferOwner`), au même code, pour le changement d'espace.
    const transfer = await changeSpace(claire.db, claire.identity, { path: root, space: "team:ventes" }).then(
      () => null,
      (error: { code?: string; message?: string }) => error,
    )
    expect(transfer).toMatchObject({ code: refusal?.code, message: `${root} is in the private space of ${lea}: only that person changes its space.` })
    expect([await spaceAt(ref, root), await spaceAt(ref, target)]).toEqual(["lea", "absent"])
  })

  it("should pass into everyone where the person writes on the root, and refuse it where she does not", async () => {
    const root = `private/lea/memo${tag()}`
    const id = await node(open, root, "lea")
    const target = `annonces/memo${tag()}`
    const impact = await moveImpact(dbOf(open, "lea"), open.identityOf("lea"), { path: root, new_path: target })
    const [members] = await seed.admin<{ count: number }[]>`select count(*)::int as count from platform.members where org_id = ${open.org.id}`
    expect(impact.pass).toEqual({ space: "all", name: open.org.name, viewers: members.count - 1, gained: members.count - 1, heirs: 0, blocked: null })
    await moveNode(dbOf(open, "lea"), open.identityOf("lea"), { path: root, new_path: target, space: "destination" })
    expect([await spaceAt(open, target), await level(open, "marc", id)]).toEqual(["org", 2])

    // Dans O sans règle, Léa n'écrit pas dans Tout le monde : le déplacement lui-même est refusé, et rien ne passe.
    const closed = `private/lea/memo${tag()}`
    await node(ref, closed, "lea")
    await expect(moveNode(dbOf(ref, "lea"), ref.identityOf("lea"), { path: closed, new_path: `annonces/x${tag()}`, space: "destination" })).rejects.toMatchObject({
      code: "forbidden",
    })
    expect(await spaceAt(ref, closed)).toBe("lea")
  })

  /** Un `call` de la personne (`runCall`, la porte de l'assistant). */
  function call(person: Person, input: CallInput) {
    const deps = { db: dbOf(ref, person), identity: ref.identityOf(person), ctxCode: null, origin: "https://acme.test", activeConnectors: async () => new Set<string>() }
    return runCall(deps, input)
  }

  it("should keep the space without the argument, say in node.move how to pass it, then pass it in place", async () => {
    const root = `private/lea/idee${tag()}`
    const id = await node(ref, root, "lea")
    const target = `ventes/idee${tag()}`
    const kept = await call("lea", { function: "node.move", arguments: { path: root, new_path: target } })
    const line = `Space: it stays in your private space: under ventes, the members of team Ventes do not see it. To put it in team Ventes, ask the user, then call node.move with {"path":"${target}","new_path":"${target}","space":"destination"}.`
    expect(kept.text.split("\n")).toContain(line)
    expect(kept.data).toMatchObject({ result: { path: target, space: "private" } })
    // Rangée sous le dossier de Ventes, la page reste du Privé de Léa, qui la gère avant toute règle (1 ter).
    expect([await spaceAt(ref, target), await level(ref, "claire", id), await level(ref, "lea", id)]).toEqual(["lea", 0, 3])

    const passed = await call("lea", { function: "node.move", arguments: { path: target, new_path: target, space: "destination" } })
    // Claire et Ada gagnent la gestion ; Léa, simple membre de Ventes, n'a plus que l'écriture, comme après un transfert.
    expect(passed.text.split("\n")).toEqual([
      `${target} stays at its path: only its space changes.`,
      "Space: now team Ventes (was your private space).",
      "Gain access: 2 people (manage). If that is not intended, ask the user, or move it elsewhere.",
      "Access changes: 1 person (manage → write).",
    ])
    expect(passed.data).toMatchObject({ result: { path: target, moves: [], space: "team", space_changed: true, followed: 0 } })
    expect([await spaceAt(ref, target), await level(ref, "claire", id), await level(ref, "lea", id)]).toEqual(["ventes", 3, 2])
  })

  it("should repair a private page already under its team's folder by « Changer d'espace », with the rules of the transfer", async () => {
    // `ventes/x` : le Privé de Léa sous le dossier de Ventes, et `ventes/x/y` dessous (O de référence).
    await expect(changeSpace(dbOf(ref, "marc"), ref.identityOf("marc"), { path: "ventes/x", space: "team:ventes" })).rejects.toMatchObject({ code: "not_found" })
    await expect(spaceChangeImpact(dbOf(ref, "lea"), ref.identityOf("lea"), { path: "ventes/x", space: "team:support" })).rejects.toMatchObject({ code: "forbidden" })
    expect(await spaceChangeImpact(dbOf(ref, "lea"), ref.identityOf("lea"), { path: "ventes/x", space: "team:ventes" })).toEqual({
      path: "ventes/x",
      unchanged: false,
      viewers: 2,
      gained: 2,
      heirs: 1,
    })
    expect(await level(ref, "claire", ref.nodeId("ventes/x"))).toBe(0)
    expect(await changeSpace(dbOf(ref, "lea"), ref.identityOf("lea"), { path: "ventes/x", space: "team:ventes" })).toEqual({ path: "ventes/x", changed: 2, teamId: ref.id(TEAMS.ventes.id) })
    expect([await spaceAt(ref, "ventes/x"), await spaceAt(ref, "ventes/x/y"), await level(ref, "claire", ref.nodeId("ventes/x"))]).toEqual(["ventes", "ventes", 3])
  })

  it("should pass nothing across organisations: a node of Léa's other organisation is unknown at the address of O", async () => {
    // P répète les chemins de O ; une page qui n'existe que dans P, Privée de Léa, sous son dossier `ventes`.
    const path = `ventes/de_p${tag()}`
    await node(ref, path, "lea", ref.other.id)
    const lea = { db: dbOf(ref, "lea"), identity: ref.identityOf("lea") }
    const attempts = [
      moveImpact(lea.db, lea.identity, { path, new_path: path.replace("ventes/", "annonces/") }),
      moveNode(lea.db, lea.identity, { path, new_path: path, space: "destination" }),
      spaceChangeImpact(lea.db, lea.identity, { path, space: "team:ventes" }),
      changeSpace(lea.db, lea.identity, { path, space: "everyone" }),
    ]
    const codes = await Promise.all(attempts.map((attempt) => (attempt as Promise<unknown>).then(() => "done", (error: { code?: string }) => error.code)))
    expect(codes).toEqual(["not_found", "not_found", "not_found", "not_found"])
    expect(await spaceAt(ref, path, ref.other.id)).toBe("lea")
  })
})
