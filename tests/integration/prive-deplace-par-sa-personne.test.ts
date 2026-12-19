// @vitest-environment node
// Seule la personne d'un espace personnel déplace un nœud de son Privé (règle provisoire décidée par Alexis le 18/12/2026,
// fond à discuter avec JB dans l'issue #415 ; `droits-d-acces.md` § Propriétaires, déplacements, personnel ; migration
// 20261219033238). Sur une vraie base : un gestionnaire par règle, l'administratrice et la responsable d'une équipe qui
// gèrent un nœud du Privé d'une autre personne ne le déplacent pas, ni ne le rangent parmi ses frères, ni ne le
// restaurent sous un autre parent ; le service le refuse avant toute écriture, et la base refuse le changement de parent
// sous leur session (`nodes_gesture_guard`). La personne du Privé déplace ses nœuds dans son Privé et hors de lui ;
// déplacer sa propre page dans le dossier partagé d'un autre Privé, changer l'adresse sous le même parent, ranger les
// frères d'un tel nœud et la connexion d'administration passent. Même migration : une règle du compte
// personnel d'un membre parti ne s'ajoute ni ne change sous une session, comme le service la refuse (`owner_left`), et
// le niveau de ce compte reste celui du service. Portable : O de `seedReferenceOrg`, sessions `asCaller`.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { accountLevel, nodeLevel } from "../../packages/plateforme/server/access"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { moveNode } from "../../packages/plateforme/server/nodes/move"
import { placeNode } from "../../packages/plateforme/server/nodes/order"
import { restoreNode, trashNode } from "../../packages/plateforme/server/nodes/trash"
import { writeNode, type WriteOrigin } from "../../packages/plateforme/server/nodes/write"
import { removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import type { Tx } from "../../packages/plateforme/server/sql"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, failureOf, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const VERSION = "20261219033238"
const pending = (await pendingMigrations()).includes(VERSION)
const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 60_000
const AGENT: WriteOrigin = { kind: "agent", ctx: null }
const NOTES = "private/claire/notes"
const PLAN = `${NOTES}/plan`
const AGENDA = `${NOTES}/agenda`
/** La page Privée de Léa rangée dans le dossier de Ventes (graine de O). */
const LEA_PAGE = "ventes/x"
const RLS = "new row violates row-level security policy for table \"access_rules\""

const suite = !sqlConfigured
  ? `only the person of a private space moves its nodes (${SQL_SKIP_REASON})`
  : pending
    ? `only the person of a private space moves its nodes (${pendingReason([VERSION])})`
    : "only the person of a private space moves its nodes, in the service and in the base (20261219033238)"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  const dbOf = (person: Person) => asCaller(ref.people[person].id, ref.people[person].email)
  const userOf = (person: Person) => ref.people[person].id
  const write = (person: Person, path: string) => writeNode(dbOf(person), ref.identityOf(person), { path, title: "Page", summary: "Une page." }, AGENT)
  const move = (person: Person, path: string, newPath: string, space?: "destination") =>
    moveNode(dbOf(person), ref.identityOf(person), { path, new_path: newPath, ...(space ? { space } : {}) })
  const place = (person: Person, path: string, after: string | null) => placeNode(dbOf(person), ref.identityOf(person), { path, after })

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
    // Les pages de Claire, écrites avant tout partage du dossier.
    for (const path of [PLAN, AGENDA, `${NOTES}/carton`, `${NOTES}/carton/fiche`]) await write("claire", path)
    // Paul (membre) et Ada (administratrice) gèrent le dossier de Claire par une règle ; l'équipe Ventes gère la page
    // Privée de Léa : Claire, sa responsable, la gère par cette règle. Posées par la connexion d'administration.
    await seed.admin`
      insert into platform.access_rules (org_id, node_id, subject_user_id, subject_team_id, level)
      values (${ref.org.id}, ${ref.nodeId(NOTES)}, ${userOf("paul")}, null, 'manage'),
             (${ref.org.id}, ${ref.nodeId(NOTES)}, ${userOf("ada")}, null, 'manage'),
             (${ref.org.id}, ${ref.nodeId(LEA_PAGE)}, null, ${ref.id("team-ventes")}, 'manage')`
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  async function nodeAt(path: string) {
    const [row] = await seed.admin<{ id: string; parent_id: string | null; position: number; owner_kind: string; owner_user_id: string | null }[]>`
      select id, parent_id, position, owner_kind, owner_user_id from platform.nodes where org_id = ${ref.org.id} and path = ${path} and deleted_at is null`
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

  /** Le refus du service, ou `null` s'il a laissé faire. */
  async function refusalOf(run: Promise<unknown>): Promise<{ code: string; message: string } | null> {
    const error = await run.then(
      () => null,
      (reason: unknown) => reason,
    )
    if (error === null) return null
    if (!(error instanceof PlatformError)) throw error
    return { code: error.code, message: error.message }
  }

  /**
   * Le déplacement écrit directement en base sous la session de la personne (`parent_id`, `path`) : `null` ou le refus.
   * `undo` : un déplacement admis est défait par la connexion d'administration (la suite sans la migration le montre).
   */
  async function moveInBase(person: Person, path: string, newPath: string, options: { session?: "server"; undo?: boolean } = {}) {
    const node = await nodeAt(path)
    const parent = await nodeAt(newPath.slice(0, newPath.lastIndexOf("/")))
    const failure = await failureOf(
      dbOf(person).tx((sql: Tx) => sql`update platform.nodes set parent_id = ${parent.id}, path = ${newPath}, updated_by = ${userOf(person)} where id = ${node.id}`, options.session),
    )
    if (failure === null && options.undo) await seed.admin`update platform.nodes set parent_id = ${node.parent_id}, path = ${path} where id = ${node.id}`
    return failure
  }

  const onlyHer = (path: string, owner: string) => ({ code: "forbidden", message: `${path} is in the private space of ${owner}: only that person moves it.` })
  const baseRefusal = (path: string) => ({ code: "42501", message: `platform.nodes: ${path} moves only under the session of the person of its private space` })

  it("should give the manage level to those who will be refused: a manager by rule, the administrator, the lead of a team", async () => {
    expect({
      paul: await levels("paul", PLAN),
      ada: await levels("ada", PLAN),
      claireOnLea: await levels("claire", LEA_PAGE),
      claire: await levels("claire", PLAN),
      lea: await levels("lea", LEA_PAGE),
    }).toEqual({ paul: [3, 3], ada: [3, 3], claireOnLea: [3, 3], claire: [3, 3], lea: [3, 3] })
  })

  it("should refuse in the service, before any write, to move or place a node of another person's private space", async () => {
    const before = { plan: await nodeAt(PLAN), lea: await nodeAt(LEA_PAGE) }
    const claire = ref.people.claire.name
    const lea = ref.people.lea.name
    // Dans le Privé de Claire, hors de lui (Support, que Paul mène ; Tout le monde pour Ada), et en passant d'espace.
    expect(await refusalOf(move("paul", PLAN, "private/claire/plan"))).toEqual(onlyHer(PLAN, claire))
    expect(await refusalOf(move("paul", PLAN, "support/plan"))).toEqual(onlyHer(PLAN, claire))
    expect(await refusalOf(move("paul", PLAN, "support/plan", "destination"))).toEqual(onlyHer(PLAN, claire))
    expect(await refusalOf(move("ada", PLAN, "private/claire/plan"))).toEqual(onlyHer(PLAN, claire))
    expect(await refusalOf(move("ada", PLAN, "annonces/plan"))).toEqual(onlyHer(PLAN, claire))
    // La responsable de Ventes, qui gère la page Privée de Léa par une règle de son équipe.
    expect(await refusalOf(move("claire", LEA_PAGE, "ventes/devis/x"))).toEqual(onlyHer(LEA_PAGE, lea))
    // Le rangement parmi les frères.
    expect(await refusalOf(place("paul", PLAN, AGENDA))).toEqual(onlyHer(PLAN, claire))
    expect(await refusalOf(place("ada", PLAN, null))).toEqual(onlyHer(PLAN, claire))
    expect(await refusalOf(place("claire", LEA_PAGE, "ventes/devis"))).toEqual(onlyHer(LEA_PAGE, lea))
    expect({ plan: await nodeAt(PLAN), lea: await nodeAt(LEA_PAGE) }).toEqual(before)
  })

  it("should refuse in the base, under the session of the person and of the server, to change the parent of such a node", async () => {
    const before = { plan: await nodeAt(PLAN), lea: await nodeAt(LEA_PAGE) }
    // Chaque destination reçoit l'écriture de l'appelant : seule la règle du Privé refuse.
    const undo = { undo: true }
    expect({
      paul: await moveInBase("paul", PLAN, "support/plan", undo),
      paulAsServer: await moveInBase("paul", PLAN, "support/plan", { ...undo, session: "server" }),
      paulInside: await moveInBase("paul", PLAN, `${NOTES}/carton/plan`, undo),
      ada: await moveInBase("ada", PLAN, "annonces/plan", undo),
      claire: await moveInBase("claire", LEA_PAGE, "ventes/devis/x", undo),
    }).toEqual({
      paul: baseRefusal(PLAN),
      paulAsServer: baseRefusal(PLAN),
      paulInside: baseRefusal(PLAN),
      ada: baseRefusal(PLAN),
      claire: baseRefusal(LEA_PAGE),
    })
    expect({ plan: await nodeAt(PLAN), lea: await nodeAt(LEA_PAGE) }).toEqual(before)
  })

  it("should refuse a restore under another parent of such a node, and let its person do it", async () => {
    const fiche = `${NOTES}/carton/fiche`
    await trashNode(dbOf("claire"), ref.identityOf("claire"), { path: fiche })
    await trashNode(dbOf("claire"), ref.identityOf("claire"), { path: `${NOTES}/carton` })
    // Son parent à la corbeille, la fiche reviendrait sous `notes` : un déplacement, que Paul ne fait pas.
    expect(await refusalOf(restoreNode(dbOf("paul"), ref.identityOf("paul"), { path: fiche }))).toEqual(onlyHer(fiche, ref.people.claire.name))
    const restored = await restoreNode(dbOf("claire"), ref.identityOf("claire"), { path: fiche })
    expect(restored.data).toMatchObject({ path: `${NOTES}/fiche`, from: fiche })
    // Sous un parent vivant, la restauration ne déplace rien : Paul la fait.
    await trashNode(dbOf("claire"), ref.identityOf("claire"), { path: `${NOTES}/fiche` })
    expect((await restoreNode(dbOf("paul"), ref.identityOf("paul"), { path: `${NOTES}/fiche` })).data).toMatchObject({ path: `${NOTES}/fiche` })
  })

  it("should let the person of the private space move her nodes inside it and out of it, in the service and in the base", async () => {
    const id = (await nodeAt(PLAN)).id
    expect((await move("claire", PLAN, "private/claire/plan")).target).toBe("private/claire/plan")
    // Hors de son Privé, sous le dossier de Ventes : la page reste à elle.
    expect((await move("claire", "private/claire/plan", "ventes/plan")).target).toBe("ventes/plan")
    expect(await nodeAt("ventes/plan")).toMatchObject({ id, owner_kind: "user", owner_user_id: userOf("claire") })
    expect((await move("claire", "ventes/plan", PLAN)).target).toBe(PLAN)
    expect((await place("claire", PLAN, AGENDA)).data).toEqual({ path: PLAN, after: AGENDA })
    // Léa, sous sa session, directement en base : dans son Privé, puis de retour dans Ventes.
    expect(await moveInBase("lea", LEA_PAGE, "private/lea/x")).toBeNull()
    expect(await moveInBase("lea", "private/lea/x", LEA_PAGE)).toBeNull()
    expect(await nodeAt(LEA_PAGE)).toMatchObject({ owner_kind: "user", owner_user_id: userOf("lea") })
  })

  it("should let pass what does not move a node of another person's private space", async () => {
    // Paul range sa propre page dans le dossier partagé de Claire, puis l'en sort : elle reste à lui.
    await write("paul", "private/paul/brouillon")
    expect((await move("paul", "private/paul/brouillon", `${NOTES}/brouillon`)).target).toBe(`${NOTES}/brouillon`)
    expect(await nodeAt(`${NOTES}/brouillon`)).toMatchObject({ owner_kind: "user", owner_user_id: userOf("paul") })
    expect((await move("paul", `${NOTES}/brouillon`, "private/paul/brouillon")).target).toBe("private/paul/brouillon")
    // Changer l'adresse sous le même parent n'est pas un déplacement : comme le chemin qui suit un titre.
    expect((await move("paul", AGENDA, `${NOTES}/ordre_du_jour`)).target).toBe(`${NOTES}/ordre_du_jour`)
    expect((await move("paul", `${NOTES}/ordre_du_jour`, AGENDA)).target).toBe(AGENDA)
    // Un contenu d'équipe se déplace et se range comme avant ; ranger un frère n'écrit que lui, jamais la page Privée de
    // Léa (migration 20261219173721).
    expect((await move("claire", "ventes/devis/modele", "ventes/modele")).target).toBe("ventes/modele")
    expect((await move("claire", "ventes/modele", "ventes/devis/modele")).target).toBe("ventes/devis/modele")
    const { position } = await nodeAt(LEA_PAGE)
    expect((await place("claire", "ventes/tarifs", "ventes/devis")).data).toEqual({ path: "ventes/tarifs", after: "ventes/devis" })
    expect((await nodeAt(LEA_PAGE)).position).toBe(position)
    // La connexion d'administration n'est pas jugée.
    const { id } = await nodeAt(PLAN)
    const notes = await nodeAt(NOTES)
    const claire = await nodeAt("private/claire")
    await seed.admin`update platform.nodes set parent_id = ${claire.id}, path = 'private/claire/plan' where id = ${id}`
    await seed.admin`update platform.nodes set parent_id = ${notes.id}, path = ${PLAN} where id = ${id}`
    expect(await nodeAt(PLAN)).toMatchObject({ id, parent_id: notes.id })
  })

  it("should refuse under a session a new or changed rule on the personal account of a former member, the level staying the service's", async () => {
    const zoe = seed.person()
    await seed.addMember(ref.org.id, zoe)
    const [account] = await seed.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
      values (${ref.org.id}, 'mail', 'user', ${zoe.id}, 'Mail Zoé', 'simule') returning id`
    // Paul gère le compte de Zoé par une règle posée avant son départ.
    await seed.admin`insert into platform.access_rules (org_id, account_id, subject_user_id, level) values (${ref.org.id}, ${account.id}, ${userOf("paul")}, 'manage')`
    const insert = (person: Person, subject: Person) =>
      failureOf(dbOf(person).tx((sql: Tx) => sql`
        insert into platform.access_rules (org_id, account_id, subject_user_id, level, created_by)
        values (${ref.org.id}, ${account.id}, ${userOf(subject)}, 'read', ${userOf(person)})`))
    // Témoin : Zoé membre, Paul partage le compte, sous sa session.
    expect(await insert("paul", "lea")).toBeNull()
    await seed.admin`delete from platform.members where org_id = ${ref.org.id} and user_id = ${zoe.id}`

    // Le niveau du compte d'un membre parti reste celui du service : la gestion pour Paul, rien pour Ada.
    const parity = async (person: Person) => {
      const service = await accountLevel(dbOf(person), ref.identityOf(person), account.id)
      const [base] = await seed.admin<{ level: number }[]>`select platform.account_level_of(${userOf(person)}, ${account.id}) as level`
      return [service, base?.level ?? -1]
    }
    expect({ paul: await parity("paul"), ada: await parity("ada") }).toEqual({ paul: [4, 4], ada: [0, 0] })

    // Le service refuse tout partage nouveau ou changé (`owner_left`) ; la base aussi, à l'ajout et au changement.
    const shared = await refusalOf(setAccountRule(dbOf("paul"), ref.identityOf("paul"), { accountId: account.id, subject: { kind: "user", id: userOf("marc") }, level: "read" }))
    expect(shared?.code).toBe("forbidden")
    expect({
      insert: await insert("paul", "marc"),
      update: await failureOf(
        dbOf("paul").tx((sql: Tx) => sql`update platform.access_rules set level = 'write' where account_id = ${account.id} and subject_user_id = ${userOf("lea")}`),
      ),
    }).toEqual({ insert: { code: "42501", message: RLS }, update: { code: "42501", message: RLS } })

    // Le retrait reste ouvert à qui gère le compte et à l'administratrice, comme `removeAccountRule`.
    const [lea] = await seed.admin<{ id: string }[]>`select id from platform.access_rules where account_id = ${account.id} and subject_user_id = ${userOf("lea")}`
    expect((await removeAccountRule(dbOf("paul"), ref.identityOf("paul"), lea.id)).data).toMatchObject({ id: lea.id, accountId: account.id })
    const [paulRule] = await seed.admin<{ id: string }[]>`select id from platform.access_rules where account_id = ${account.id} and subject_user_id = ${userOf("paul")}`
    expect((await dbOf("ada").tx((sql: Tx) => sql`delete from platform.access_rules where id = ${paulRule.id} returning id`)).length).toBe(1)
  })
})
