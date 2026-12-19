// @vitest-environment node
// Qui déplace un nœud du Privé d'une autre personne (décidé par JB le 18/12/2026 dans l'issue #415, qui remplace la règle
// provisoire d'Alexis du même jour, publiée par la 3.3.0 ; `droits-d-acces.md` § Propriétaires, déplacements,
// personnel ; migrations 20261219033238 et 20261219133627). Sur une vraie base : rangé dans le Privé de sa personne, un
// nœud n'en sort que par elle, au service comme en base ; un gestionnaire par règle du dossier partagé l'y déplace, l'y
// range et l'y restaure quand il gère la source et la destination, et l'administratrice, qui ne gère que ce dossier, ne le
// pose pas plus haut dans ce Privé ; qui écrit ce dossier sans le gérer ne l'y range pas. Rangé hors de ce Privé (la page
// Privée de Léa dans le dossier de Ventes), le lieu décide : qui le gère et écrit le dossier le déplace et le range, au
// service comme en base, et l'écart d'avant entre les deux disparaît. La personne du Privé déplace ses nœuds dans son
// Privé et hors de lui ; déplacer sa propre page dans le dossier partagé d'un autre Privé, changer l'adresse sous le même
// parent, ranger les frères d'un tel nœud (renumérotation) et la connexion d'administration passent. Migration
// 20261219033238 : une règle du compte personnel d'un membre parti ne s'ajoute ni ne change sous une session, comme le
// service la refuse (`owner_left`), et le niveau de ce compte reste celui du service. Portable : O de
// `seedReferenceOrg`, sessions `asCaller`.
import { existsSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { accountLevel, nodeLevel } from "../../packages/plateforme/server/access"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { moveNode } from "../../packages/plateforme/server/nodes/move"
import { placeNode } from "../../packages/plateforme/server/nodes/order"
import { listTrash, restoreNode, trashNode } from "../../packages/plateforme/server/nodes/trash"
import { writeNode, type WriteOrigin } from "../../packages/plateforme/server/nodes/write"
import { removeAccountRule, setAccountRule } from "../../packages/plateforme/server/rules"
import type { Tx } from "../../packages/plateforme/server/sql"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, failureOf, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const VERSION = "20261219033238"
/** Le Privé partagé (décidé par JB le 18/12/2026) : la base juge le déplacement comme le service. */
const PRIVE_PARTAGE = "20261219133627"
const missing = (await pendingMigrations()).filter((version) => version === VERSION || version === PRIVE_PARTAGE)
const pending = missing.length > 0
const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 60_000
const AGENT: WriteOrigin = { kind: "agent", ctx: null }
const NOTES = "private/claire/notes"
const PLAN = `${NOTES}/plan`
const AGENDA = `${NOTES}/agenda`
/** Un autre dossier du Privé de Claire, que Paul écrit sans le gérer. */
const ARCHIVES = "private/claire/archives"
/** La page Privée de Léa rangée dans le dossier de Ventes (graine de O). */
const LEA_PAGE = "ventes/x"
const RLS = "new row violates row-level security policy for table \"access_rules\""
/** L'ordre des pages (une page qui change de parent va en fin de liste) : présent quand sa migration l'est. */
const ORDRE_DES_PAGES = existsSync(new URL("../../packages/plateforme/migrations/20261218145820_platform_ordre_des_pages.sql", import.meta.url))

const suite = !sqlConfigured
  ? `only the person of a private space moves its nodes (${SQL_SKIP_REASON})`
  : pending
    ? `who moves a node of another person's private space (${pendingReason(missing)})`
    : "who moves a node of another person's private space, in the service and in the base (20261219033238, 20261219133627)"

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  const dbOf = (person: Person) => asCaller(ref.people[person].id, ref.people[person].email)
  const userOf = (person: Person) => ref.people[person].id
  const write = (person: Person, path: string) => writeNode(dbOf(person), ref.identityOf(person), { path, title: "Page", summary: "Une page." }, AGENT)
  const move = (person: Person, path: string, newPath: string, space?: "destination") =>
    moveNode(dbOf(person), ref.identityOf(person), { path, new_path: newPath, ...(space ? { space } : {}) })
  const place = (person: Person, path: string, after: string | null) => placeNode(dbOf(person), ref.identityOf(person), { path, after })
  /** Une page du Privé de la personne, écrite à l'adresse demandée, hors de son Privé s'il le faut. */
  const writePrivate = (person: Person, path: string) =>
    writeNode(dbOf(person), ref.identityOf(person), { path, title: "Page Privée", summary: "Une page Privée.", space: "private" }, AGENT)

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
    // Les pages de Claire, écrites avant tout partage du dossier.
    for (const path of [PLAN, AGENDA, `${NOTES}/carton`, `${NOTES}/carton/fiche`, ARCHIVES]) await write("claire", path)
    // Paul (membre) et Ada (administratrice) gèrent le dossier de Claire par une règle, Marc l'écrit seulement ; l'équipe
    // Ventes gère la page Privée de Léa : Claire, sa responsable, la gère par cette règle. Posées par la connexion
    // d'administration.
    await seed.admin`
      insert into platform.access_rules (org_id, node_id, subject_user_id, subject_team_id, level)
      values (${ref.org.id}, ${ref.nodeId(NOTES)}, ${userOf("paul")}, null, 'manage'),
             (${ref.org.id}, ${ref.nodeId(NOTES)}, ${userOf("ada")}, null, 'manage'),
             (${ref.org.id}, ${ref.nodeId(NOTES)}, ${userOf("marc")}, null, 'write'),
             (${ref.org.id}, (select id from platform.nodes where org_id = ${ref.org.id} and path = ${ARCHIVES}), ${userOf("paul")}, null, 'write'),
             (${ref.org.id}, ${ref.nodeId(LEA_PAGE)}, null, ${ref.id("team-ventes")}, 'manage')`
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  async function nodeAt(path: string) {
    const [row] = await seed.admin<{ id: string; parent_id: string | null; position: number | null; owner_kind: string; owner_user_id: string | null }[]>`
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

  const outOnlyByHer = (path: string, owner: string) => ({ code: "forbidden", message: `${path} is in the private space of ${owner}: only that person moves it out of it.` })
  const insideNeedsBoth = (path: string, owner: string, to: string) => ({
    code: "forbidden",
    message: `${path} is in the private space of ${owner}: moving it inside needs to manage both ${path.slice(0, path.lastIndexOf("/"))} and ${to}; otherwise only that person does it.`,
  })
  const placeNeedsFolder = (path: string, owner: string) => ({
    code: "forbidden",
    message: `${path} is in the private space of ${owner}: changing its place in ${path.slice(0, path.lastIndexOf("/"))} needs to manage that folder; otherwise only that person does it.`,
  })
  const baseRefusal = (path: string) => ({
    code: "42501",
    message: `platform.nodes: ${path} leaves the private space of its person only under her session, and moves inside it only by who manages both folders`,
  })

  it("should give each caller the levels the cases need: a manager by rule, the administrator, the lead of a team, a writer", async () => {
    expect({
      paul: await levels("paul", PLAN),
      ada: await levels("ada", PLAN),
      marc: await levels("marc", PLAN),
      paulOnHerSpace: await levels("paul", "private/claire"),
      claireOnLea: await levels("claire", LEA_PAGE),
      claireOnVentes: await levels("claire", "ventes/devis"),
      claire: await levels("claire", PLAN),
      lea: await levels("lea", LEA_PAGE),
    }).toEqual({ paul: [3, 3], ada: [3, 3], marc: [2, 2], paulOnHerSpace: [0, 0], claireOnLea: [3, 3], claireOnVentes: [3, 3], claire: [3, 3], lea: [3, 3] })
  })

  it("should refuse in the service, before any write, to take a node out of another person's private space, or to move it there without managing both folders", async () => {
    const before = await nodeAt(PLAN)
    const claire = ref.people.claire.name
    // Hors du Privé de Claire (Support, que Paul mène ; Tout le monde pour Ada), et en passant d'espace.
    expect(await refusalOf(move("paul", PLAN, "support/plan"))).toEqual(outOnlyByHer(PLAN, claire))
    expect(await refusalOf(move("paul", PLAN, "support/plan", "destination"))).toEqual(outOnlyByHer(PLAN, claire))
    expect(await refusalOf(move("ada", PLAN, "annonces/plan"))).toEqual(outOnlyByHer(PLAN, claire))
    // Dans son Privé, vers un dossier que Paul écrit sans le gérer ; plus haut, son espace, que ni Paul ni l'administratrice
    // ne lisent : introuvable, comme toute destination invisible.
    expect(await refusalOf(move("paul", PLAN, `${ARCHIVES}/plan`))).toEqual(insideNeedsBoth(PLAN, claire, ARCHIVES))
    expect((await refusalOf(move("paul", PLAN, "private/claire/plan")))?.code).toBe("not_found")
    expect((await refusalOf(move("ada", PLAN, "private/claire/plan")))?.code).toBe("not_found")
    // Marc écrit le dossier sans le gérer : il n'y déplace ni n'y range une page de Claire.
    expect((await refusalOf(move("marc", PLAN, `${NOTES}/carton/plan`)))?.code).toBe("forbidden")
    expect(await refusalOf(place("marc", PLAN, AGENDA))).toEqual(placeNeedsFolder(PLAN, claire))
    expect(await nodeAt(PLAN)).toEqual(before)
  })

  it("should refuse in the base, under the session of the person and of the server, the same moves", async () => {
    const before = await nodeAt(PLAN)
    // Chaque destination reçoit l'écriture de l'appelant : seule la règle du Privé refuse.
    const undo = { undo: true }
    expect({
      paul: await moveInBase("paul", PLAN, "support/plan", undo),
      paulAsServer: await moveInBase("paul", PLAN, "support/plan", { ...undo, session: "server" }),
      ada: await moveInBase("ada", PLAN, "annonces/plan", undo),
      paulArchives: await moveInBase("paul", PLAN, `${ARCHIVES}/plan`, undo),
      paulAbove: await moveInBase("paul", PLAN, "private/claire/plan", undo),
    }).toEqual({
      paul: baseRefusal(PLAN),
      paulAsServer: baseRefusal(PLAN),
      ada: baseRefusal(PLAN),
      paulArchives: baseRefusal(PLAN),
      paulAbove: baseRefusal(PLAN),
    })
    expect(await nodeAt(PLAN)).toEqual(before)
  })

  it("should let a manager of the shared folder move and place its pages inside it, in the service and in the base", async () => {
    const before = await nodeAt(PLAN)
    expect((await move("paul", PLAN, `${NOTES}/carton/plan`)).target).toBe(`${NOTES}/carton/plan`)
    expect(await nodeAt(`${NOTES}/carton/plan`)).toMatchObject({ id: before.id, owner_kind: "user", owner_user_id: userOf("claire") })
    expect((await move("ada", `${NOTES}/carton/plan`, PLAN)).target).toBe(PLAN)
    expect((await place("paul", PLAN, AGENDA)).data).toEqual({ path: PLAN, after: AGENDA })
    // `space: "destination"` dans le même Privé : rien ne passe, la page reste à Claire.
    expect((await move("paul", PLAN, `${NOTES}/carton/plan`, "destination")).target).toBe(`${NOTES}/carton/plan`)
    expect((await move("paul", `${NOTES}/carton/plan`, PLAN)).target).toBe(PLAN)
    expect({
      paul: await moveInBase("paul", PLAN, `${NOTES}/carton/plan`, { undo: true }),
      paulAsServer: await moveInBase("paul", PLAN, `${NOTES}/carton/plan`, { undo: true, session: "server" }),
    }).toEqual({ paul: null, paulAsServer: null })
    expect(await nodeAt(PLAN)).toMatchObject({ id: before.id, parent_id: before.parent_id, owner_user_id: userOf("claire") })
  })

  it("should let the place decide for a private page kept outside its private space, in the service and in the base", async () => {
    // La page Privée de Léa, rangée dans le dossier de Ventes : Claire la gère par la règle de son équipe et écrit Ventes.
    const id = (await nodeAt(LEA_PAGE)).id
    const { id: ventes } = await nodeAt("ventes")
    const positions = await seed.admin<{ id: string; position: number | null }[]>`select id, position from platform.nodes where parent_id = ${ventes}`
    expect((await move("claire", LEA_PAGE, "ventes/devis/x")).target).toBe("ventes/devis/x")
    expect(await nodeAt("ventes/devis/x")).toMatchObject({ id, owner_kind: "user", owner_user_id: userOf("lea") })
    expect((await move("claire", "ventes/devis/x", LEA_PAGE)).target).toBe(LEA_PAGE)
    expect((await place("claire", LEA_PAGE, "ventes/devis")).data).toEqual({ path: LEA_PAGE, after: "ventes/devis" })
    // La base l'admet aussi, sous la session de la personne et du serveur : l'écart d'avant disparaît.
    expect({
      claire: await moveInBase("claire", LEA_PAGE, "ventes/devis/x", { undo: true }),
      claireAsServer: await moveInBase("claire", LEA_PAGE, "ventes/devis/x", { undo: true, session: "server" }),
    }).toEqual({ claire: null, claireAsServer: null })
    // Son espace, lui, reste à Léa.
    expect((await refusalOf(move("claire", LEA_PAGE, LEA_PAGE, "destination")))?.message).toBe(
      `${LEA_PAGE} is in the private space of ${ref.people.lea.name}: only that person changes its space.`,
    )
    expect(await nodeAt(LEA_PAGE)).toMatchObject({ id, owner_kind: "user", owner_user_id: userOf("lea") })
    // Les frères de Ventes reprennent leur position d'avant : un cas plus bas les renumérote.
    for (const row of positions) await seed.admin`update platform.nodes set position = ${row.position} where id = ${row.id}`
  })

  it("should let a manager of the shared folder restore a page inside it, and refuse it above that folder", async () => {
    const fiche = `${NOTES}/carton/fiche`
    await trashNode(dbOf("claire"), ref.identityOf("claire"), { path: fiche })
    await trashNode(dbOf("claire"), ref.identityOf("claire"), { path: `${NOTES}/carton` })
    // Son parent à la corbeille, la fiche revient sous `notes`, que Paul gère comme le carton : il la restaure.
    expect((await restoreNode(dbOf("paul"), ref.identityOf("paul"), { path: fiche })).data).toMatchObject({ path: `${NOTES}/fiche`, from: fiche })
    // Un dossier que Paul gère, sous un dossier qu'il ne gère pas : à la corbeille, sa page reviendrait sous l'espace de
    // Claire. Il ne l'y pose pas ; Claire le fait.
    const autre = "private/claire/autre"
    await write("claire", autre)
    await write("claire", `${autre}/doc`)
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${(await nodeAt(autre)).id}, ${userOf("paul")}, 'manage')`
    await trashNode(dbOf("claire"), ref.identityOf("claire"), { path: `${autre}/doc` })
    await trashNode(dbOf("claire"), ref.identityOf("claire"), { path: autre })
    expect(await refusalOf(restoreNode(dbOf("paul"), ref.identityOf("paul"), { path: `${autre}/doc` }))).toEqual(
      insideNeedsBoth(`${autre}/doc`, ref.people.claire.name, "private/claire"),
    )
    expect((await restoreNode(dbOf("claire"), ref.identityOf("claire"), { path: `${autre}/doc` })).data).toMatchObject({ path: "private/claire/doc" })
  })

  /** Un nœud par son chemin, à la corbeille ou non. */
  async function anyNodeAt(path: string) {
    const [row] = await seed.admin<{ id: string; parent_id: string | null; deleted_at: string | null; owner_kind: string; owner_user_id: string | null }[]>`
      select id, parent_id, deleted_at::text, owner_kind, owner_user_id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    if (!row) throw new Error(`no node ${path}`)
    return row
  }

  // Décidé par JB le 19/12/2026 : la corbeille du dossier emporte la page Privée d'une autre personne rangée dedans ; sa
  // personne la retrouve dans sa corbeille et la ramène à la racine de son Privé sans attendre le dossier.
  it("should take a private page of another person along with its folder to the trash, into her own trash, and bring it back to her private space", async () => {
    await write("claire", "ventes/projet")
    await writePrivate("lea", "ventes/projet/notes")
    expect(await levels("claire", "ventes/projet/notes")).toEqual([0, 0])

    const trashed = await trashNode(dbOf("claire"), ref.identityOf("claire"), { path: "ventes/projet" })
    // La page de Léa part avec le dossier, sans compter pour Claire, qui ne la voit pas.
    expect(trashed.data).toEqual({ path: "ventes/projet", count: 1 })
    expect((await anyNodeAt("ventes/projet/notes")).deleted_at).not.toBeNull()
    const claireTrash = await listTrash(dbOf("claire"), ref.identityOf("claire"))
    expect(claireTrash.find((item) => item.path === "ventes/projet")).toMatchObject({ count: 1 })
    expect(claireTrash.some((item) => item.path === "ventes/projet/notes")).toBe(false)
    // Léa la retrouve dans sa corbeille, avec qui l'y a mise et avec quel dossier.
    const leaItem = (await listTrash(dbOf("lea"), ref.identityOf("lea"))).find((item) => item.path === "ventes/projet/notes")
    expect(leaItem).toMatchObject({ count: 1, trashedWith: { folder: "ventes/projet", by: ref.people.claire.name }, restoresTo: "private/lea" })

    // Le dossier encore à la corbeille, elle la ramène à la racine de son Privé, et la réponse le dit.
    const restored = await restoreNode(dbOf("lea"), ref.identityOf("lea"), { path: "ventes/projet/notes" })
    expect(restored.data).toEqual({ path: "private/lea/notes", from: "ventes/projet/notes", count: 1, toPrivate: true })
    expect(await anyNodeAt("private/lea/notes")).toMatchObject({ deleted_at: null, parent_id: (await nodeAt("private/lea")).id, owner_user_id: userOf("lea") })
    expect((await anyNodeAt("ventes/projet")).deleted_at).not.toBeNull()
  })

  it("should bring a private page back with its folder when the folder is restored first", async () => {
    await write("claire", "ventes/atelier")
    await writePrivate("lea", "ventes/atelier/brouillon")
    await trashNode(dbOf("claire"), ref.identityOf("claire"), { path: "ventes/atelier" })
    expect((await restoreNode(dbOf("claire"), ref.identityOf("claire"), { path: "ventes/atelier" })).data).toMatchObject({ path: "ventes/atelier" })
    expect(await anyNodeAt("ventes/atelier/brouillon")).toMatchObject({ deleted_at: null, owner_user_id: userOf("lea") })
    expect((await listTrash(dbOf("lea"), ref.identityOf("lea"))).some((item) => item.path === "ventes/atelier/brouillon")).toBe(false)
  })

  it("should still refuse the trash of a folder holding another hidden content, in the service and in the base, and let the base carry a private page", async () => {
    // Une page d'équipe fermée à Claire par une règle qui la nomme : ni la corbeille du service ni la base ne l'emportent.
    await write("claire", "ventes/ferme")
    await write("claire", "ventes/ferme/secret")
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${(await nodeAt("ventes/ferme/secret")).id}, ${userOf("claire")}, 'none')`
    expect(await refusalOf(trashNode(dbOf("claire"), ref.identityOf("claire"), { path: "ventes/ferme" }))).toEqual({
      code: "forbidden",
      message: "ventes/ferme holds 1 page you cannot see: their owners must move them out before it is deleted.",
    })
    const trashInBase = async (path: string, session?: "server") =>
      failureOf(
        dbOf("claire").tx(
          (sql: Tx) => sql`update platform.nodes set deleted_at = now() where org_id = ${ref.org.id} and deleted_at is null and (path = ${path} or starts_with(path, ${`${path}/`}))`,
          session,
        ),
      )
    for (const session of [undefined, "server"] as const) {
      expect(await trashInBase("ventes/ferme", session)).toEqual({ code: "42501", message: "platform.nodes: this change of ventes/ferme/secret needs the level 1 on it" })
    }
    expect((await anyNodeAt("ventes/ferme")).deleted_at).toBeNull()
    // Une page Privée de Léa rangée là part avec le dossier, sous la session de Claire comme sous celle du serveur.
    for (const [folder, session] of [["ventes/cahier", undefined], ["ventes/carnet", "server"]] as const) {
      await write("claire", folder)
      await writePrivate("lea", `${folder}/page`)
      expect(await trashInBase(folder, session)).toBeNull()
      expect((await anyNodeAt(`${folder}/page`)).deleted_at).not.toBeNull()
    }
  })

  // Décidé par JB le 19/12/2026 : passé dans une équipe, un contenu va en fin de liste de son dossier, comme toute page
  // nouvelle ; la fin de liste est celle de l'ordre des pages, à sa fusion.
  it.skipIf(!ORDRE_DES_PAGES)("should put a content passed into a team at the end of the team's list", async () => {
    await write("lea", "private/lea/dossier_partage")
    const moved = await move("lea", "private/lea/dossier_partage", "ventes/dossier_partage", "destination")
    expect(moved.target).toBe("ventes/dossier_partage")
    const { id: ventes } = await nodeAt("ventes")
    const [last] = await seed.admin<{ path: string }[]>`
      select path from platform.nodes where parent_id = ${ventes} and deleted_at is null order by position desc, path desc limit 1`
    expect(last?.path).toBe("ventes/dossier_partage")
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
    // Un contenu d'équipe se déplace et se range comme avant ; ranger un frère renumérote aussi la page Privée de Léa.
    expect((await move("claire", "ventes/devis/modele", "ventes/modele")).target).toBe("ventes/modele")
    expect((await move("claire", "ventes/modele", "ventes/devis/modele")).target).toBe("ventes/devis/modele")
    expect((await nodeAt(LEA_PAGE)).position).toBeNull()
    expect((await place("claire", "ventes/tarifs", "ventes/devis")).data).toEqual({ path: "ventes/tarifs", after: "ventes/devis" })
    expect((await nodeAt(LEA_PAGE)).position).not.toBeNull()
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
