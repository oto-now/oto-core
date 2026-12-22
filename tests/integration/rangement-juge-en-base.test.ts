// @vitest-environment node
// Ranger une page parmi ses frères exige d'écrire dans son dossier (décision d'Alexis du 18/12/2026 ; `droits-d-acces.md`
// § Propriétaires, déplacements, personnel ; migration 20261219033238) : le service l'exige avant toute écriture
// (`placeNode` ; `duplicateNode` de même, avant la renumérotation des frères, `positionAfter`), et la base de même sous une
// session : une ligne dont `position` change exige l'écriture du parent, rien d'autre. Sur une vraie base : un membre
// sans niveau est refusé, sous la session de la personne et du serveur ; un membre qui gère la page sans écrire son
// dossier aussi, par le service avant la base ; l'écriture du parent suffit, sur un frère qu'on ne lit pas (la page
// Privée d'une autre personne rangée dans le même dossier) comme pour la renumérotation de tous les frères, par la base,
// par `placeNode` et par `duplicateNode` ; la racine, sans frères, ne se range pas ; la connexion d'administration n'est
// pas jugée. Depuis la migration 20261222080758, toute page a une position et ranger n'écrit que la page rangée : la
// renumérotation de tous les frères n'a lieu que sous un écart trop petit, que les cas posent par la connexion
// d'administration (`tighten`) ; un déplacement par qui écrit le dossier d'arrivée y reçoit la fin de la liste
// (`nodes_position_at_end`, après la garde) sans que la garde le refuse. Compléments à la relecture des migrations 20261218100938 et 20261219033238 : une règle de compte sous
// `platform_server` est jugée comme sous `authenticated`, l'équipe plateforme sous un accès en cours pose, change et
// retire une règle de compte (plus après la révocation), et sous `platform_server` sans `auth.uid()` ni le parent ni la
// position d'un nœud Privé ne changent (la RLS ne montre aucun nœud sans appelant). Portable : O de `seedReferenceOrg`,
// sessions `asCaller`.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { duplicateNode } from "../../packages/plateforme/server/nodes/duplicate"
import { moveNode } from "../../packages/plateforme/server/nodes/move"
import { placeNode } from "../../packages/plateforme/server/nodes/order"
import { withServerSession, type Tx } from "../../packages/plateforme/server/sql"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { ACCOUNTS, type AccountKey, type Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, codeOf, failureOf, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const VERSION = "20261219033238"
const pending = (await pendingMigrations()).includes(VERSION)
const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 120_000
const SESSIONS = [undefined, "server"] as const
type Session = (typeof SESSIONS)[number]

/** Le dossier de Ventes et ses enfants (graine de O) : `ventes/x` est la page Privée de Léa. */
const FOLDER = "ventes"
const DEVIS = "ventes/devis"
const TARIFS = "ventes/tarifs"
const LEA_PAGE = "ventes/x"
const REFUSED = (path: string) => ({ code: "42501", message: `platform.nodes: placing ${path} among its siblings needs the level 2 on its parent` })
const REFUSED_RULE = { insert: "42501", update: 0, remove: 0 }
const ADMITTED_RULE = { insert: null, update: 1, remove: 1 }

const suite = !sqlConfigured
  ? `the base judges the placing of a node among its siblings (${SQL_SKIP_REASON})`
  : pending
    ? `the base judges the placing of a node among its siblings (${pendingReason([VERSION])})`
    : "placing a node among its siblings needs the right to write in its folder, in the service and in the base (20261219033238)"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  const dbOf = (person: Person) => asCaller(ref.people[person].id, ref.people[person].email)
  const userOf = (person: Person) => ref.people[person].id

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
    // Paul (responsable de Support, hors de Ventes) écrit le dossier de Ventes par une règle ; Marc (membre simple) gère
    // la page des tarifs par une règle, sans rien sur le dossier.
    await ref.addRules([
      { node: FOLDER, user: "paul", level: "write" },
      { node: TARIFS, user: "marc", level: "manage" },
    ])
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  async function nodeAt(path: string) {
    const [row] = await seed.admin<{ id: string; parent_id: string | null; position: number }[]>`
      select id, parent_id, position from platform.nodes where org_id = ${ref.org.id} and path = ${path} and deleted_at is null`
    if (!row) throw new Error(`no node ${path}`)
    return row
  }

  const rootOf = async () => {
    const [row] = await seed.admin<{ id: string; path: string }[]>`select id, path from platform.nodes where org_id = ${ref.org.id} and parent_id is null`
    if (!row) throw new Error("no root")
    return row
  }

  /** Le niveau que la base donne à la personne sur un nœud (`node_level_for`, sous sa session). */
  async function levelOf(person: Person, path: string): Promise<number> {
    const { id } = await nodeAt(path)
    const [row] = await dbOf(person).tx((sql: Tx) => sql<{ level: number }[]>`
      select platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) as level from platform.nodes n where n.id = ${id}`)
    return row?.level ?? -1
  }

  /** La position écrite directement en base sous la session de la personne : `null` si elle passe, sinon le refus. */
  async function placeInBase(person: Person, path: string, position: number, session?: Session) {
    const { id } = await nodeAt(path)
    return failureOf(dbOf(person).tx((sql: Tx) => sql`update platform.nodes set position = ${position} where id = ${id}`, session))
  }

  /** Le refus du service (son code et son message), ou `null` s'il a laissé faire. */
  async function refusalOf(run: Promise<unknown>): Promise<{ code: string; message: string } | null> {
    const error = await run.then(
      () => null,
      (reason: unknown) => reason,
    )
    if (error === null) return null
    if (!(error instanceof PlatformError)) throw error
    return { code: error.code, message: error.message }
  }

  const place = (person: Person, path: string, after: string | null) => placeNode(dbOf(person), ref.identityOf(person), { path, after })

  /**
   * Les frères du dossier de Ventes serrés à 1e-9 l'un de l'autre, dans l'ordre de leur chemin (contexte, devis, tarifs,
   * x, zone), par la connexion d'administration : ranger une page entre deux d'entre eux les renumérote tous.
   */
  const tighten = async () => {
    const { id: parent } = await nodeAt(FOLDER)
    await seed.admin`
      update platform.nodes as n set position = 1 + s.rank * 1e-9
        from (select id, row_number() over (order by path collate "C") as rank from platform.nodes where parent_id = ${parent}) s
       where n.id = s.id`
  }

  /** Les frères vivants du dossier de Ventes encore serrés (sous 2) : aucun après une renumérotation. */
  const stillTight = async () => {
    const { id: parent } = await nodeAt(FOLDER)
    return seed.admin`select id from platform.nodes where parent_id = ${parent} and deleted_at is null and position < 2`
  }

  it("should give each caller the levels the cases need", async () => {
    expect({
      marcFolder: await levelOf("marc", FOLDER),
      marcDevis: await levelOf("marc", DEVIS),
      marcTarifs: await levelOf("marc", TARIFS),
      paulFolder: await levelOf("paul", FOLDER),
      paulDevis: await levelOf("paul", DEVIS),
      paulLea: await levelOf("paul", LEA_PAGE),
      adaRoot: await levelOf("ada", (await rootOf()).path),
    }).toEqual({ marcFolder: 0, marcDevis: 0, marcTarifs: 3, paulFolder: 2, paulDevis: 2, paulLea: 0, adaRoot: 3 })
  })

  it.each(SESSIONS)("should refuse in the base the placing by a member without level, and the service before it (session %s)", async (session) => {
    const before = await nodeAt(DEVIS)
    expect(await placeInBase("marc", DEVIS, 12_345, session)).toEqual(REFUSED(DEVIS))
    expect((await refusalOf(place("marc", DEVIS, null)))?.code).toBe("not_found")
    expect(await nodeAt(DEVIS)).toEqual(before)
  })

  it.each(SESSIONS)("should let a member who writes the parent place a sibling, even one she does not read (session %s)", async (session) => {
    expect(await placeInBase("paul", DEVIS, 1_111, session)).toBeNull()
    expect(await placeInBase("paul", LEA_PAGE, 2_222, session)).toBeNull()
    expect({ devis: (await nodeAt(DEVIS)).position, lea: (await nodeAt(LEA_PAGE)).position }).toEqual({ devis: 1_111, lea: 2_222 })
  })

  it.each(SESSIONS)("should refuse a member who manages the page without writing its folder, in the service before the base (session %s)", async (session) => {
    // Le service refuse avant toute écriture, que les frères soient serrés (le rangement les renumérote) ou espacés.
    for (const numbered of [false, true]) {
      if (numbered) {
        const { id: parent } = await nodeAt(FOLDER)
        await seed.admin`
          update platform.nodes as n set position = s.rank * 1024
            from (select id, row_number() over (order by path) as rank from platform.nodes where parent_id = ${parent}) s
           where n.id = s.id`
      } else await tighten()
      const snapshot = await nodeAt(TARIFS)
      expect(await refusalOf(place("marc", TARIFS, "ventes/contexte"))).toEqual({
        code: "forbidden",
        message: `Changing the order of the pages in ${FOLDER} needs the right to write in that folder, reserved to those who can write in it. Ask them for access.`,
      })
      expect(await nodeAt(TARIFS)).toEqual(snapshot)
    }
    // La base de même, sous la session de la personne et du serveur.
    expect(await placeInBase("marc", TARIFS, 3_333, session)).toEqual(REFUSED(TARIFS))
    expect((await nodeAt(TARIFS)).position).not.toBe(3_333)
  })

  it("should let a member who writes the folder place a page by the service, the siblings renumbered, never a private page of another person", async () => {
    await tighten()
    const lea = (await nodeAt(LEA_PAGE)).position
    expect((await place("paul", TARIFS, "ventes/contexte")).data).toEqual({ path: TARIFS, after: "ventes/contexte" })
    expect(await stillTight()).toEqual([])
    expect((await nodeAt(LEA_PAGE)).position).not.toBe(lea)
    // La page Privée de Léa, qu'il ne voit pas, reste hors de son geste : il la renumérote, il ne la range pas (rangée hors
    // du Privé de Léa, qui la voit et écrit le dossier la range : le lieu décide, `prive-deplace-par-sa-personne.test.ts`).
    expect((await refusalOf(place("paul", LEA_PAGE, null)))?.code).toBe("not_found")
  })

  it("should refuse to place the root, which has no siblings, in the service and in the base", async () => {
    const root = await rootOf()
    expect((await refusalOf(place("ada", root.path, null)))?.code).toBe("invalid_arguments")
    for (const session of SESSIONS) {
      expect(await failureOf(dbOf("ada").tx((sql: Tx) => sql`update platform.nodes set position = 1 where id = ${root.id}`, session))).toEqual(REFUSED(root.path))
    }
  })

  it.each(SESSIONS)("should let a member who writes the parent renumber all the siblings in one statement (session %s)", async (session) => {
    const { id: parent } = await nodeAt(FOLDER)
    await tighten()
    const failure = await failureOf(
      dbOf("paul").tx((sql: Tx) => sql`
        update platform.nodes as n set position = s.rank * 1024
          from (select id, row_number() over (order by path) as rank from platform.nodes where parent_id = ${parent} and deleted_at is null) s
         where n.id = s.id`, session),
    )
    expect(failure).toBeNull()
    expect(await stillTight()).toEqual([])
  })

  it("should let the copy renumber the siblings for a member who writes the parent, the private page of another person included", async () => {
    await tighten()
    const copy = await duplicateNode(dbOf("paul"), ref.identityOf("paul"), { path: DEVIS })
    expect(copy.data.from).toBe(DEVIS)
    // La copie se range entre `devis` et `tarifs`, serrés : tous les frères sont renumérotés, la page de Léa comprise.
    expect(await stillTight()).toEqual([])
    expect((await nodeAt(copy.data.path)).position).toBeGreaterThan((await nodeAt(DEVIS)).position)
    expect((await nodeAt(copy.data.path)).position).toBeLessThan((await nodeAt(TARIFS)).position)
  })

  it.each(SESSIONS)("should let a member who writes the destination move a page there, at the end of its list, the guard judging before the position is set (session %s)", async (session) => {
    // Paul gère Support (responsable) et écrit le dossier de Ventes : la base pose la fin de la liste d'arrivée après la
    // garde (`nodes_guard_gesture` < `nodes_position_at_end`), qui ne refuse pas pour autant.
    const name = `arrivee_${session ?? "session"}`
    await ref.addNodes([{ path: `support/${name}` }])
    const { id } = await nodeAt(`support/${name}`)
    const { id: parent } = await nodeAt(FOLDER)
    const [{ last }] = await seed.admin<{ last: number }[]>`select max(position) as last from platform.nodes where parent_id = ${parent}`
    const moved = await failureOf(
      dbOf("paul").tx((sql: Tx) => sql`update platform.nodes set parent_id = ${parent}, path = ${`${FOLDER}/${name}`} where id = ${id}`, session),
    )
    expect(moved).toBeNull()
    expect(await nodeAt(`${FOLDER}/${name}`)).toEqual({ id, parent_id: parent, position: last + 1024 })
  })

  it("should let a member who writes the destination move a page there by the service, at the end of its list", async () => {
    await ref.addNodes([{ path: "support/arrivee_service" }])
    const { id: parent } = await nodeAt(FOLDER)
    const [{ last }] = await seed.admin<{ last: number }[]>`select max(position) as last from platform.nodes where parent_id = ${parent}`
    await moveNode(dbOf("paul"), ref.identityOf("paul"), { path: "support/arrivee_service", new_path: `${FOLDER}/arrivee_service` })
    expect((await nodeAt(`${FOLDER}/arrivee_service`)).position).toBe(last + 1024)
  })

  it("should not judge the privileged connection", async () => {
    const { id } = await nodeAt(DEVIS)
    await seed.admin`update platform.nodes set position = 4_444 where id = ${id}`
    expect((await nodeAt(DEVIS)).position).toBe(4_444)
  })

  // Compléments à la relecture des migrations 20261218100938 et 20261219033238.

  /** Les lignes touchées, ou le code du refus de la base. */
  async function rowsOrCode(query: Promise<readonly unknown[]>): Promise<number | string> {
    let rows = 0
    const failure = await failureOf(query.then((written) => (rows = written.length)))
    return failure ? failure.code : rows
  }

  /**
   * Les trois gestes d'une règle de compte qui nomme Léa, sous la session : l'ajout (`null` ou le code du refus), puis, sur
   * une règle posée par la connexion d'administration, le changement de niveau et le retrait (lignes touchées, ou le code).
   */
  async function ruleGestures(person: Person, account: string, session: Session) {
    const lea = userOf("lea")
    const insert = await codeOf(
      dbOf(person).tx(
        (sql: Tx) => sql`insert into platform.access_rules (org_id, account_id, subject_user_id, level, created_by)
                           values (${ref.org.id}, ${account}, ${lea}, 'read', ${userOf(person)})`,
        session,
      ),
    )
    await seed.admin`delete from platform.access_rules where account_id = ${account} and subject_user_id = ${lea}`
    const [rule] = await seed.admin<{ id: string }[]>`
      insert into platform.access_rules (org_id, account_id, subject_user_id, level) values (${ref.org.id}, ${account}, ${lea}, 'read') returning id`
    const update = await rowsOrCode(dbOf(person).tx((sql: Tx) => sql`update platform.access_rules set level = 'write' where id = ${rule.id} returning id`, session))
    const remove = await rowsOrCode(dbOf(person).tx((sql: Tx) => sql`delete from platform.access_rules where id = ${rule.id} returning id`, session))
    await seed.admin`delete from platform.access_rules where id = ${rule.id}`
    return { insert, update, remove }
  }

  const accountOf = (key: AccountKey) => ref.id(ACCOUNTS[key].id)

  it("should judge an account rule under platform_server as under authenticated", async () => {
    const zoe = seed.person()
    await seed.addMember(ref.org.id, zoe)
    const [account] = await seed.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode)
      values (${ref.org.id}, 'mail', 'user', ${zoe.id}, 'Mail Zoé', 'simule') returning id`
    await seed.admin`insert into platform.access_rules (org_id, account_id, subject_user_id, level) values (${ref.org.id}, ${account.id}, ${userOf("paul")}, 'manage')`
    const bothSessions = async (person: Person, target: string) => ({
      person: await ruleGestures(person, target, undefined),
      server: await ruleGestures(person, target, "server"),
    })
    // Un membre simple, sur le compte de l'organisation ; qui gère le compte de Zoé par une règle, avant et après son départ.
    const marc = await bothSessions("marc", accountOf("org"))
    const paulBefore = await bothSessions("paul", account.id)
    await seed.admin`delete from platform.members where org_id = ${ref.org.id} and user_id = ${zoe.id}`
    const paulAfter = await bothSessions("paul", account.id)
    expect({ marc, paulBefore, paulAfter }).toEqual({
      marc: { person: REFUSED_RULE, server: REFUSED_RULE },
      paulBefore: { person: ADMITTED_RULE, server: ADMITTED_RULE },
      // Membre parti : ni ajout ni changement (`account_owner_left`) ; le retrait reste à qui gère le compte.
      paulAfter: { person: { insert: "42501", update: "42501", remove: 1 }, server: { insert: "42501", update: "42501", remove: 1 } },
    })
  })

  it.each(SESSIONS)("should let the platform team under a current access set, change and remove an account rule, and no longer once revoked (session %s)", async (session) => {
    const staff = userOf("s")
    const [grant] = await seed.admin<{ id: string; revoked_at: string | null }[]>`
      select id, revoked_at from platform.platform_grants where org_id = ${ref.org.id} and user_id = ${staff}`
    expect(grant?.revoked_at).toBeNull()
    expect({ org: await ruleGestures("s", accountOf("org"), session), ventes: await ruleGestures("s", accountOf("ventes"), session) }).toEqual({
      org: ADMITTED_RULE,
      ventes: ADMITTED_RULE,
    })
    await seed.admin`update platform.platform_grants set revoked_at = now() where id = ${grant.id}`
    try {
      expect({ org: await ruleGestures("s", accountOf("org"), session), ventes: await ruleGestures("s", accountOf("ventes"), session) }).toEqual({
        org: REFUSED_RULE,
        ventes: REFUSED_RULE,
      })
    } finally {
      await seed.admin`update platform.platform_grants set revoked_at = null where id = ${grant.id}`
    }
  })

  it("should leave under platform_server without auth.uid() the parent and the position of a node of a private space unchanged", async () => {
    const lea = await nodeAt(LEA_PAGE)
    const devis = await nodeAt(DEVIS)
    const nobody = { issuer: "https://issuer.test", issuerKind: "oidc" as const, subject: "nobody", userId: null }
    const [seen] = await withServerSession(nobody, (sql) => sql<{ uid: string | null; role: string }[]>`select auth.uid()::text as uid, current_user::text as role`)
    expect(seen).toEqual({ uid: null, role: "platform_server" })
    // Sans appelant, la RLS ne lui montre aucun nœud : rien n'est écrit, sans erreur ; la garde ne voit aucune ligne.
    expect({
      parent: await rowsOrCode(
        withServerSession(nobody, (sql) => sql`update platform.nodes set parent_id = ${devis.id}, path = ${`${DEVIS}/x`} where id = ${lea.id} returning id`),
      ),
      position: await rowsOrCode(withServerSession(nobody, (sql) => sql`update platform.nodes set position = 5555 where id = ${lea.id} returning id`)),
    }).toEqual({ parent: 0, position: 0 })
    expect(await nodeAt(LEA_PAGE)).toEqual(lea)
  })
})
