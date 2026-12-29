// @vitest-environment node
// L'espace d'un nœud écrit sur lui (`droits-d-acces.md` § Propriétaires, déplacements, personnel ; décidé avec JB le
// 03/11, migration 20261210074618) sur une vraie base : une écriture d'assistant qui ne nomme aucun espace partagé tombe
// dans le Privé de son auteur, et sa réponse le dit ; `space: "everyone"` crée dans Tout le monde ; un dossier d'équipe
// ou un Privé nomme son espace ; sous une session, la base n'admet que l'espace du parent ou le Privé de l'auteur ; un
// déplacement ou une copie ne partagent rien d'un dossier d'équipe ou de Tout le monde. Sous un dossier partagé de son
// propre Privé, une page créée ou déplacée hérite du partage, et la réponse dit à qui (décidé par Alexis le
// 14/12/2026) ; par `write` et `node.write_many`, la création s'y fait en deux temps, un résumé qui n'écrit rien puis
// `confirm: true`, et `read` dit avec qui un contenu du Privé est partagé (décidé par Alexis le 18/12/2026) ; `node.share`
// refuse toute l'organisation sur un Privé dès le récapitulatif. Les autres portes de création (`node.import_tree`, `table.import`, le dépôt
// par lien) suivent la même règle ; `space` sur un nœud existant d'un autre espace est refusé. Portable : O de
// `seedReferenceOrg`, sessions `asCaller`.
import { strToU8, zipSync } from "fflate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { nodeLevel } from "../../packages/plateforme/server/access"
import { readNode } from "../../packages/plateforme/server/nodes/read"
import { runCall, type CallInput } from "../../packages/plateforme/server/calls"
import { duplicateNode } from "../../packages/plateforme/server/nodes/duplicate"
import { moveNode } from "../../packages/plateforme/server/nodes/move"
import { writeNode, type WriteOrigin } from "../../packages/plateforme/server/nodes/write"
import { tableImport } from "../../packages/plateforme/server/tables/import"
import { importPlan } from "../../packages/plateforme/server/transfer/formats"
import { runImport } from "../../packages/plateforme/server/transfer/import"
import { writeUpload, type UploadTicket } from "../../packages/plateforme/server/uploads-write"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, failureOf, seedWithAdmin, spyDb, SQL_SKIP_REASON, sqlConfigured, writesOf, type SeededData } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 60_000
const SUITE = "the space written on a node at its creation (20261210074618)"
const AGENT: WriteOrigin = { kind: "agent", ctx: null }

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
  const write = (person: Person, input: Record<string, unknown>, origin: WriteOrigin = AGENT) => writeNode(dbOf(person), ref.identityOf(person), input, origin)
  const context = (person: Person) => ({ db: dbOf(person), identity: ref.identityOf(person), ctx: null, origin: "https://acme.test" })
  const page = (path: string, extra: Record<string, unknown> = {}) => ({ path, title: "Page", summary: "Une page.", ...extra })

  async function ownerAt(path: string) {
    const [row] = await seed.admin<{ id: string; owner_kind: string; owner_team_id: string | null; owner_user_id: string | null }[]>`
      select id, owner_kind, owner_team_id, owner_user_id from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
    return row
  }

  /** Le niveau du service et celui de la base (`node_level_for`), sous la même session : égaux. */
  async function levels(person: Person, id: string): Promise<[number, number]> {
    const service = await nodeLevel(dbOf(person), ref.identityOf(person), id)
    const [base] = await dbOf(person).tx((sql) => sql<{ level: number }[]>`
      select platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) as level from platform.nodes n where n.id = ${id}`)
    return [service, base?.level ?? -1]
  }

  it("should write an owner on every node, the seeded ones taking their parent's", async () => {
    const [row] = await seed.admin<{ missing: number }[]>`select count(*)::int as missing from platform.nodes where org_id = ${ref.org.id} and owner_kind is null`
    expect(row?.missing).toBe(0)
    expect(await ownerAt("ventes/devis")).toMatchObject({ owner_kind: "team", owner_team_id: ref.id("team-ventes") })
    expect(await ownerAt("annonces")).toMatchObject({ owner_kind: "org" })
  })

  it("should put a content an assistant writes in the shared space without naming it in the author's private space, and say so", async () => {
    const output = await write("ada", page("annonces/cr_associes"))
    expect(await ownerAt("annonces/cr_associes")).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.ada.id })
    expect(output.text.split("\n").at(-1)).toBe('Space: your private space: only you see it. No space was named: to create a content for everyone, write it with space "everyone".')
    expect(output.data).toMatchObject({ space: "private" })
    const id = (await ownerAt("annonces/cr_associes"))!.id
    expect([await levels("ada", id), await levels("claire", id)]).toEqual([
      [3, 3],
      [0, 0],
    ])
  })

  it("should create in the shared space when the write names it, and from the screen's gesture", async () => {
    const named = await write("ada", page("annonces/note_publique", { space: "everyone" }))
    expect(named.text.split("\n").at(-1)).toMatch(/^Space: everyone \(organisation .+\): every member can read it\.$/)
    await write("ada", page("annonces/depuis_l_ecran"), { kind: "human" })
    for (const path of ["annonces/note_publique", "annonces/depuis_l_ecran"]) expect(await ownerAt(path)).toMatchObject({ owner_kind: "org" })
    expect(await levels("claire", (await ownerAt("annonces/note_publique"))!.id)).toEqual([1, 1])
  })

  it("should keep a content in the space of its team or private folder, and refuse everyone there", async () => {
    const team = await write("lea", page("ventes/devis/brouillon"))
    expect(await ownerAt("ventes/devis/brouillon")).toMatchObject({ owner_kind: "team", owner_team_id: ref.id("team-ventes") })
    expect(team.data).toMatchObject({ space: "team" })
    await write("lea", page("private/lea/idee"))
    expect(await ownerAt("private/lea/idee")).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.lea.id })
    await write("lea", page("ventes/devis/a_moi", { space: "private" }))
    expect(await ownerAt("ventes/devis/a_moi")).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.lea.id })
    await expect(write("lea", page("ventes/devis/pour_tous", { space: "everyone" }))).rejects.toMatchObject({ code: "invalid_arguments" })
    expect(await ownerAt("ventes/devis/pour_tous")).toBeUndefined()
  })

  it("should let a session create only in its parent's space or its own private space (42501)", async () => {
    const parent = ref.nodeId("ventes")
    const insert = (path: string, owner: string | null) =>
      dbOf("lea").tx((sql) => sql`
        insert into platform.nodes (org_id, parent_id, path, title, summary, created_by, updated_by, owner_kind, owner_user_id)
        values (${ref.org.id}, ${parent}, ${path}, 'T', 'S.', ${ref.people.lea.id}, ${ref.people.lea.id}, ${owner ? "user" : null}, ${owner})`)
    await expect(insert("ventes/pour_claire", ref.people.claire.id)).rejects.toMatchObject({ code: "42501" })
    await insert("ventes/pour_moi", ref.people.lea.id)
    await insert("ventes/herite", null)
    expect(await ownerAt("ventes/pour_moi")).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.lea.id })
    expect(await ownerAt("ventes/herite")).toMatchObject({ owner_kind: "team", owner_team_id: ref.id("team-ventes") })
  })

  it("should neither share a private content by moving it under a folder of everyone, even one opened to all, nor by copying it", async () => {
    await write("ada", page("annonces/a_ranger"))
    // Tout `annonces` ouvert en écriture à toute l'organisation : une règle au-dessus d'un contenu Privé n'y compte pas.
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_org, level) values (${ref.org.id}, ${ref.nodeId("annonces")}, true, 'write')`
    const moved = await moveNode(dbOf("ada"), ref.identityOf("ada"), { path: "annonces/a_ranger", new_path: "a_ranger" })
    expect(moved.target).toBe("a_ranger")
    const copy = await duplicateNode(dbOf("ada"), ref.identityOf("ada"), { path: "annonces/cr_associes" })
    for (const path of ["a_ranger", copy.data.path]) {
      expect(await ownerAt(path)).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.ada.id })
      expect(await levels("claire", (await ownerAt(path))!.id)).toEqual([0, 0])
    }
    expect(await levels("claire", (await ownerAt("annonces/note_publique"))!.id)).toEqual([2, 2])
  })

  it("should put the top nodes node.import_tree creates under the shared space in the author's private space, their children with them", async () => {
    const zip = zipSync({ "Base/Fiches.md": strToU8("# Fiches\n\nLes fiches."), "Base/Fiches/Garantie.md": strToU8("# Garantie\n\nDeux ans.") })
    const plan = await importPlan("zip", zip, "base.zip")
    const args = { source_url: "https://exemple.test/base.zip", parent: "annonces", source: "base.zip" }
    const done = await runImport(context("ada") as never, plan, args as never)
    expect(done.roots).toEqual(["annonces/base"])
    for (const path of ["annonces/base", "annonces/base/fiches", "annonces/base/fiches/garantie"]) {
      expect(await ownerAt(path)).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.ada.id })
    }
    expect(await levels("claire", (await ownerAt("annonces/base"))!.id)).toEqual([0, 0])
  })

  it("should put a table table.import creates under the shared space in the author's private space", async () => {
    const args = { table: "annonces/clients", csv: "Nom;Ville\nAtelier;Valbrune", create: { title: "Clients", summary: "Les clients." } }
    await tableImport.run(context("ada") as never, args as never)
    expect(await ownerAt("annonces/clients")).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.ada.id })
    expect(await levels("claire", (await ownerAt("annonces/clients"))!.id)).toEqual([0, 0])
  })

  it("should put a page an upload link creates under the shared space in the author's private space", async () => {
    const ticket: UploadTicket = {
      userId: ref.people.ada.id,
      email: ref.people.ada.email,
      ctx: null,
      kind: "md",
      mode: "create",
      path: "annonces/depose",
      name: "depose.md",
      title: "Déposé",
      summary: "Une page déposée.",
      key: null,
      baseRevision: null,
      publish: null,
    }
    await writeUpload(dbOf("ada"), ref.identityOf("ada"), ticket, { bytes: strToU8("# Déposé\n\nUn texte."), origin: "https://acme.test" })
    expect(await ownerAt("annonces/depose")).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.ada.id })
  })

  it("should refuse a content without a space to an author with no private space, writing nothing", async () => {
    const identity = ref.identityOf("ada")
    const handleless = { ...identity, member: { ...identity.member, profile: { ...identity.member.profile, handle: undefined } } }
    await expect(writeNode(dbOf("ada"), handleless, page("annonces/sans_espace"), AGENT)).rejects.toMatchObject({
      code: "invalid_arguments",
      message: expect.stringMatching(/^You have no private space in .+, where a content written without a space goes: pass space "everyone"/),
    })
    expect(await ownerAt("annonces/sans_espace")).toBeUndefined()
    // Nommer Tout le monde reste possible sans Privé.
    await writeNode(dbOf("ada"), handleless, page("annonces/pour_tous", { space: "everyone" }), AGENT)
    expect(await ownerAt("annonces/pour_tous")).toMatchObject({ owner_kind: "org" })
  })

  it("should refuse space on an existing node of another space, writing nothing", async () => {
    const revisionAt = async (path: string) => {
      const [row] = await seed.admin<{ revision: number; title: string }[]>`
        select revision, title from platform.nodes where org_id = ${ref.org.id} and path = ${path}`
      return row
    }
    const cases: [Person, string, "everyone" | "private"][] = [
      ["ada", "annonces/note_publique", "private"],
      ["lea", "ventes/devis/brouillon", "private"],
      ["lea", "ventes/devis/brouillon", "everyone"],
      ["lea", "private/lea/idee", "everyone"],
    ]
    for (const [person, path, space] of cases) {
      const before = await revisionAt(path)
      const refused = write(person, { path, base_revision: before?.revision, title: "Renommée", space })
      await expect(refused).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining(`${path} already exists, in another space`) })
      expect(await revisionAt(path)).toEqual(before)
    }
  })

  it("should give the same level in the service and in the database on a private content under a shared folder", async () => {
    // Le Privé de Léa sous le dossier de l'équipe Ventes : Claire, responsable de l'équipe, ne le voit pas plus que Marc.
    const team = (await ownerAt("ventes/devis/a_moi"))!.id
    expect([await levels("lea", team), await levels("claire", team), await levels("marc", team)]).toEqual([
      [3, 3],
      [0, 0],
      [0, 0],
    ])
    // Le Privé d'Ada sous `annonces`, ouvert en écriture à toute l'organisation par le cas précédent.
    const open = (await ownerAt("annonces/cr_associes"))!.id
    expect([await levels("ada", open), await levels("claire", open), await levels("marc", open)]).toEqual([
      [3, 3],
      [0, 0],
      [0, 0],
    ])
  })

  /** Un `call` de la personne (`runCall`, la porte de l'assistant) : son résultat ou son refus. */
  async function call(person: Person, input: CallInput) {
    const deps = { db: dbOf(person), identity: ref.identityOf(person), ctxCode: null, origin: "https://acme.test", activeConnectors: async () => new Set<string>() }
    return runCall(deps, input).then(
      (result) => ({ result, error: null }),
      (error: unknown) => ({ result: null, error }),
    )
  }

  /** Une règle d'équipe ou de personne posée par la connexion d'administration sur le nœud de `path`. */
  async function share(path: string, subject: { team: string } | { person: Person }, level: "read" | "write") {
    const { id } = (await ownerAt(path))!
    const [team, user] = "team" in subject ? [ref.id(subject.team), null] : [null, ref.people[subject.person].id]
    await seed.admin`
      insert into platform.access_rules (org_id, node_id, subject_team_id, subject_user_id, level) values (${ref.org.id}, ${id}, ${team}, ${user}, ${level})`
  }

  describe("a private content under a shared folder of its own private space (decided on 14/12/2026)", () => {
    const HINT = "If that is not intended, ask the user or write it elsewhere in private/marc/."

    it("should create it with the folder's share, and say to whom it is exposed, in the line and in data.exposed", async () => {
      // Marc partage son dossier `projets` à l'équipe Ventes en lecture : une page créée dessous en hérite, sans refus.
      await write("marc", page("private/marc/projets"))
      await share("private/marc/projets", { team: "team-ventes" }, "read")
      const team = await write("marc", page("private/marc/projets/plan"))
      expect(team.text.split("\n").at(-1)).toBe(`Space: your private space, but it is shared through private/marc/projets: team Ventes (read) also see it. ${HINT}`)
      expect(team.data).toMatchObject({ space: "private", exposed: [{ kind: "team", name: "Ventes", level: "read" }] })
      const plan = (await ownerAt("private/marc/projets/plan"))!
      expect(plan).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.marc.id })
      expect([await levels("lea", plan.id), await levels("paul", plan.id)]).toEqual([
        [1, 1],
        [0, 0],
      ])
      // Puis à deux personnes en écriture : comptées, jamais nommées.
      await share("private/marc/projets", { person: "paul" }, "write")
      await share("private/marc/projets", { person: "ada" }, "write")
      const people = await write("marc", page("private/marc/projets/budget"))
      expect(people.text.split("\n").at(-1)).toBe(`Space: your private space, but it is shared through private/marc/projets: team Ventes (read), 2 people (write) also see it. ${HINT}`)
      expect(people.text).not.toMatch(/Paul|Ada/)
      expect(people.data).toMatchObject({
        exposed: [
          { kind: "team", name: "Ventes", level: "read" },
          { kind: "people", count: 2, level: "write" },
        ],
      })
      expect(await levels("paul", (await ownerAt("private/marc/projets/budget"))!.id)).toEqual([2, 2])
    })

    it("should add who else sees a team's content created under a folder shared beyond the team", async () => {
      await write("lea", page("ventes/devis/dossier_support"))
      await share("ventes/devis/dossier_support", { team: "team-support" }, "read")
      const output = await write("lea", page("ventes/devis/dossier_support/offre"))
      expect(output.text.split("\n").at(-1)).toMatch(/^Space: .+: its members see it\. Also shared through ventes\/devis\/dossier_support: team Support \(read\) see it too\.$/)
      expect(output.data).toMatchObject({ space: "team", exposed: [{ kind: "team", name: "Support", level: "read" }] })
    })

    it("should keep the line unchanged, without data.exposed, under a folder that is not shared", async () => {
      await write("marc", page("private/marc/brouillons"))
      const output = await write("marc", page("private/marc/brouillons/note"))
      expect(output.text.split("\n").at(-1)).toBe("Space: your private space: only you see it.")
      expect(output.data).toMatchObject({ space: "private" })
      expect(output.data).not.toHaveProperty("exposed")
    })

    it("should say who gains access when node.move puts it under the shared folder, and nothing more when nobody does", async () => {
      await write("marc", page("private/marc/a_ranger"))
      const moved = await call("marc", { function: "node.move", arguments: { path: "private/marc/a_ranger", new_path: "private/marc/projets/a_ranger" } })
      expect(moved.error).toBeNull()
      expect(moved.result?.text).toContain(
        "Moved private/marc/a_ranger to private/marc/projets/a_ranger.\nThe old path stays valid: tools called with it are redirected.\nGain access: team Ventes (read), 2 people (write). If that is not intended, ask the user, or move it elsewhere.",
      )
      expect(moved.result?.data).toMatchObject({
        result: {
          path: "private/marc/projets/a_ranger",
          access: { gained: [{ kind: "team", name: "Ventes", level: "read" }, { kind: "people", count: 2, level: "write" }], lost: [], changed: [] },
        },
      })
      expect(await levels("lea", (await ownerAt("private/marc/projets/a_ranger"))!.id)).toEqual([1, 1])
      // Le même dossier non partagé : le texte du déplacement seul, sans champ `access`.
      const kept = await call("marc", { function: "node.move", arguments: { path: "private/marc/brouillons/note", new_path: "private/marc/brouillons/note_2" } })
      expect(kept.error).toBeNull()
      expect(kept.result?.text).toContain("Moved private/marc/brouillons/note to private/marc/brouillons/note_2.\nThe old path stays valid: tools called with it are redirected.")
      expect(kept.result?.text).not.toMatch(/Gain access|Lose access|Access changes/)
      expect((kept.result?.data as { result?: object } | undefined)?.result).not.toHaveProperty("access")
    })

    it("should refuse node.share to the whole organisation on a private page at the summary, without a confirm_token, naming the way to everyone", async () => {
      const refused = await call("marc", { function: "node.share", arguments: { path: "private/marc/projets/plan", subject: "organisation", level: "read" } })
      expect(refused.result).toBeNull()
      expect(refused.error).toMatchObject({
        code: "invalid_arguments",
        message:
          `private/marc/projets/plan is in a private space: share it with people or teams, not with the whole organisation. To open it to everyone, pass it into everyone's space: call node.move to a folder of everyone with space: "destination", or use « Changer d'espace… » on its page.`,
      })
      expect(JSON.stringify(refused.error)).not.toContain("confirm_token")
    })

    // Décidé par Alexis le 18/12/2026 : un geste en deux temps. La porte de `write` et de `node.write_many` porte `confirm`.
    const ASSISTANT: WriteOrigin = { kind: "agent", ctx: null, confirmable: true }
    const EXPOSED = "shared through private/marc/projets: team Ventes (read), 2 people (write)"
    const summary = (path: string) =>
      `${path} would go in your private space, but it is ${EXPOSED} would see it. Nothing was written. Show this to the user and ask for explicit approval, then call again with confirm: true, or write it elsewhere in private/marc/.`

    it("should write nothing for a creation under the shared folder without confirm, and say who would see it", async () => {
      const asked = write("marc", page("private/marc/projets/note", { ops: [{ op: "set_markdown", text: "Une note sensible." }] }), ASSISTANT)
      await expect(asked).rejects.toMatchObject({ code: "needs_confirmation", message: summary("private/marc/projets/note") })
      expect(await ownerAt("private/marc/projets/note")).toBeUndefined()
      // `confirm: false` ne confirme rien.
      await expect(write("marc", page("private/marc/projets/note", { confirm: false }), ASSISTANT)).rejects.toMatchObject({ code: "needs_confirmation" })
      expect(await ownerAt("private/marc/projets/note")).toBeUndefined()
    })

    it("should create it with confirm: true, the space line saying who sees it", async () => {
      const done = await write("marc", page("private/marc/projets/note", { confirm: true, ops: [{ op: "set_markdown", text: "Une note sensible." }] }), ASSISTANT)
      expect(done.text).toMatch(/^Published private\/marc\/projets\/note revision 1 /)
      expect(done.text.split("\n").at(-1)).toBe(`Space: your private space, but it is ${EXPOSED} also see it. ${HINT}`)
      expect(done.data).toMatchObject({ space: "private", exposed: [{ kind: "team", name: "Ventes", level: "read" }, { kind: "people", count: 2, level: "write" }] })
      expect(await levels("lea", (await ownerAt("private/marc/projets/note"))!.id)).toEqual([1, 1])
    })

    it("should stay in one step in an unshared private folder, in a team's folder shared beyond it, under everyone, and for an edit", async () => {
      const unshared = await write("marc", page("private/marc/brouillons/idee"), ASSISTANT)
      expect(unshared.text.split("\n").at(-1)).toBe("Space: your private space: only you see it.")
      const team = await write("lea", page("ventes/devis/dossier_support/offre_2"), ASSISTANT)
      expect(team.data).toMatchObject({ space: "team", exposed: [{ kind: "team", name: "Support", level: "read" }] })
      const everyone = await write("ada", page("annonces/note_du_jour", { space: "everyone" }), ASSISTANT)
      expect(everyone.data).toMatchObject({ space: "everyone" })
      const [plan] = await seed.admin<{ revision: number }[]>`select revision from platform.nodes where org_id = ${ref.org.id} and path = 'private/marc/projets/plan'`
      const edited = await write("marc", { path: "private/marc/projets/plan", base_revision: plan!.revision, ops: [{ op: "set_markdown", text: "Ajout." }] }, ASSISTANT)
      expect(edited.text).toMatch(new RegExp(`^Published private/marc/projets/plan revision ${plan!.revision + 1} `))
    })

    it("should ask the same in node.write_many, page by page, and create with confirm: true", async () => {
      const pages = [page("private/marc/projets/lot"), page("private/marc/brouillons/lot")]
      const asked = await call("marc", { function: "node.write_many", arguments: { pages } })
      expect(asked.error).toBeNull()
      expect(asked.result?.text.split("\n").slice(0, 2)).toEqual(["1 of 2 pages written, 1 refused.", `1. private/marc/projets/lot refused (needs_confirmation): ${summary("private/marc/projets/lot")}`])
      expect(await ownerAt("private/marc/projets/lot")).toBeUndefined()
      const confirmed = await call("marc", { function: "node.write_many", arguments: { pages: [{ ...pages[0], confirm: true }] } })
      expect(confirmed.result?.text.split("\n")[0]).toBe("1 of 1 page written, 0 refused.")
      expect(await ownerAt("private/marc/projets/lot")).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.marc.id })
    })

    it("should say in the read header with whom a content of the caller's private space is shared, and no one when it is not", async () => {
      const read = (person: Person, path: string) => readNode(dbOf(person), ref.identityOf(person), { path })
      const folder = await read("marc", "private/marc/projets")
      expect(folder.text).toContain(`\nowner: you (personal)\nshared with: team Ventes (read), 2 people (write), through private/marc/projets\naccess: manage`)
      expect(folder.data).toMatchObject({ shared_with: [{ kind: "team", name: "Ventes", level: "read" }, { kind: "people", count: 2, level: "write" }] })
      expect((await read("marc", "private/marc/projets/note")).text).toContain("\nshared with: team Ventes (read), 2 people (write), through private/marc/projets\n")
      const alone = await read("marc", "private/marc/brouillons")
      expect(alone.text).toContain("\nowner: you (personal)\nshared with: no one\naccess: manage")
      expect(alone.data).toMatchObject({ shared_with: [] })
      // Le Privé d'un autre, lu par partage, et le dossier d'une équipe : aucune ligne.
      for (const [person, path] of [["paul", "private/marc/projets"], ["lea", "ventes/devis/dossier_support"]] as const) {
        const other = await read(person, path)
        expect(other.text).not.toContain("shared with:")
        expect(other.data).not.toHaveProperty("shared_with")
      }
    })
  })

  /** Une règle posée par la connexion d'administration : `level` pour `person` sur le nœud de `path`. */
  async function rule(path: string, person: Person, level: "none" | "read" | "write" | "manage") {
    const { id } = (await ownerAt(path))!
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${id}, ${ref.people[person].id}, ${level})`
  }

  it("should copy a page of another person into the private space of the one who copies it, who owns the copy (decided on 26/11)", async () => {
    // Ada écrit un plan dans son Privé, rangé sous `annonces`, et le partage à Claire, sauf une annexe qu'elle lui masque.
    await write("ada", page("annonces/plan_ada"))
    await write("ada", page("annonces/plan_ada/annexe"))
    await write("ada", page("annonces/plan_ada/secret"))
    await rule("annonces/plan_ada", "claire", "read")
    await rule("annonces/plan_ada/secret", "claire", "none")
    const copy = await duplicateNode(dbOf("claire"), ref.identityOf("claire"), { path: "annonces/plan_ada" })
    // La copie va dans le Privé de Claire, pas à côté de l'original ; elle et sa sous-page sont à Claire, Ada ne les voit pas.
    expect(copy.data).toMatchObject({ from: "annonces/plan_ada", count: 2 })
    expect(copy.data.path).toMatch(/^private\/claire\/[a-z0-9_]+$/)
    for (const path of [copy.data.path, `${copy.data.path}/annexe`]) {
      const node = await ownerAt(path)
      expect(node).toMatchObject({ owner_kind: "user", owner_team_id: null, owner_user_id: ref.people.claire.id })
      expect([await levels("claire", node!.id), await levels("ada", node!.id)]).toEqual([
        [3, 3],
        [0, 0],
      ])
    }
    // Le masquage de l'original reste : l'annexe masquée ne se copie pas, et Claire ne la lit toujours pas.
    expect(await ownerAt(`${copy.data.path}/secret`)).toBeUndefined()
    expect(await levels("claire", (await ownerAt("annonces/plan_ada/secret"))!.id)).toEqual([0, 0])
    expect(await ownerAt("annonces/plan_ada")).toMatchObject({ owner_kind: "user", owner_user_id: ref.people.ada.id })
  })

  it("should refuse to copy a page of another person for someone with no private space: the service before any query, the database by 42501", async () => {
    // La page d'Ada, partagée à Claire : sa copie irait dans le Privé de Claire.
    await write("ada", page("annonces/plan_sans_prive"))
    await rule("annonces/plan_sans_prive", "claire", "read")
    const before = await seed.admin`select count(*)::int as n from platform.nodes where org_id = ${ref.org.id}`
    // Le service : une identité sans Privé est refusée avant `duplicate_subtree`, sans rien écrire.
    const identity = ref.identityOf("claire")
    const handleless = { ...identity, member: { ...identity.member, profile: { ...identity.member.profile, handle: undefined } } }
    const { db, sent } = spyDb(dbOf("claire"))
    await expect(duplicateNode(db, handleless, { path: "annonces/plan_sans_prive" })).rejects.toMatchObject({
      code: "invalid_arguments",
      message: expect.stringContaining("annonces/plan_sans_prive belongs to another person: its copy goes to your private space, and you have no private space in"),
    })
    expect([sent.filter((query) => query.target === "duplicate_subtree"), writesOf(sent)]).toEqual([[], []])
    // La base : la fonction appelée directement, sous la session de Claire dont le Privé n'est pas trouvé (un `handle` sans
    // espace à ce chemin), refuse en `42501`, sans rien copier.
    const source = (await ownerAt("annonces/plan_sans_prive"))!.id
    const [{ handle }] = await seed.admin<{ handle: string }[]>`
      select profile ->> 'handle' as handle from platform.members where org_id = ${ref.org.id} and user_id = ${ref.people.claire.id}`
    await seed.admin`update platform.members set profile = profile || '{"handle": "sans_prive"}'::jsonb where org_id = ${ref.org.id} and user_id = ${ref.people.claire.id}`
    try {
      const refusal = await failureOf(
        dbOf("claire").tx((sql) => sql`
          select * from platform.duplicate_subtree(p_source => ${source}, p_nodes => ${[]}::uuid[], p_segment => ${"plan_copie"}, p_title => ${"Plan (copie)"}, p_position => ${null})`),
      )
      expect(refusal).toMatchObject({ code: "42501", message: expect.stringContaining("needs a private space of the caller") })
    } finally {
      await seed.admin`update platform.members set profile = profile || jsonb_build_object('handle', ${handle}::text) where org_id = ${ref.org.id} and user_id = ${ref.people.claire.id}`
    }
    expect(await seed.admin`select count(*)::int as n from platform.nodes where org_id = ${ref.org.id}`).toEqual(before)
  })

  it("should refuse a member who writes a content, without managing it, to change its space by a direct write (42501)", async () => {
    // Léa écrit dans les dossiers de Ventes (niveau 2) sans les gérer : ni son Privé, ni Tout le monde par la base.
    const { id } = (await ownerAt("ventes/devis"))!
    const lea = ref.people.lea.id
    const refusals = [
      await failureOf(dbOf("lea").tx((sql) => sql`update platform.nodes set owner_kind = 'user', owner_team_id = null, owner_user_id = ${lea} where id = ${id}`)),
      await failureOf(dbOf("lea").tx((sql) => sql`update platform.nodes set owner_kind = 'org', owner_team_id = null, owner_user_id = null where id = ${id}`)),
    ]
    expect(refusals.map((refusal) => refusal?.code)).toEqual(["42501", "42501"])
    expect(await levels("lea", id)).toEqual([2, 2])
    expect(await ownerAt("ventes/devis")).toMatchObject({ owner_kind: "team", owner_team_id: ref.id("team-ventes") })
  })
})
