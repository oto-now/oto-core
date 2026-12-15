// @vitest-environment node
// Les invités d'une équipe sur une vraie base (décidé par JB le 2026-12-15, `droits-d-acces.md` § Les invités d'une
// équipe) : les sujets des règles de lecture ou plus posées sur le dossier de l'équipe qui n'en sont pas membres, une
// personne, une autre équipe, toute l'organisation. Une exception de membre, une fermeture et une règle plus bas n'en
// sont pas. Servis aux membres et aux administrateurs : le panneau de l'équipe, le panneau d'un nœud, ses partages,
// `node.access`, le récapitulatif de `node.share` ; retirer un membre emporte sa règle sur le dossier, jamais celles de
// ses pages ; rendre membre un invité garde sa règle si son niveau diffère de celui d'un membre. O de référence : Ventes
// (Claire la mène, Léa en est), Support (Paul le mène), Marc et Théo sans équipe, Ada administre.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { runCall } from "../../packages/plateforme/server/calls"
import { listNodeRules } from "../../packages/plateforme/server/rules"
import { teamPanel } from "../../packages/plateforme/server/team-panel"
import { teamShares, teamSharesFunction } from "../../packages/plateforme/server/team-shares"
import { admitTeamGuest } from "../../packages/plateforme/server/team-admission"
import { removeTeamMember } from "../../packages/plateforme/server/teams"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

const SETUP_TIMEOUT = 180_000

const settle = <T>(promise: Promise<T>) =>
  promise.then(
    (result) => ({ result, error: null }),
    (error: unknown) => ({ result: null, error }),
  )

describe.skipIf(!sqlConfigured)(sqlConfigured ? "guests of a team on a real database" : `guests of a team on a real database (${SQL_SKIP_REASON})`, { timeout: SETUP_TIMEOUT }, () => {
  describe("reading", () => {
    let seed: SeededData
    let ref: ReferenceOrgSql

    beforeAll(async () => {
      seed = seedWithAdmin()
      ref = await seedReferenceOrg(seed, {
        nodes: [
          { path: "ventes/devis", title: "Devis" },
          { path: "ventes/tarifs", title: "Tarifs" },
        ],
        rules: [
          // Les invités : une personne hors de l'équipe, une autre équipe, toute l'organisation.
          { node: "ventes", user: "marc", level: "read" },
          { node: "ventes", team: "support", level: "read" },
          { node: "ventes", org: true, level: "read" },
          // Ni une exception de membre, ni une fermeture, ni une règle plus bas.
          { node: "ventes", user: "lea", level: "read" },
          { node: "ventes", user: "t", level: "none" },
          { node: "ventes/devis", user: "t", level: "write" },
        ],
      })
    }, SETUP_TIMEOUT)

    afterAll(async () => {
      await seed?.cleanup()
    }, SETUP_TIMEOUT)

    const expectedGuests = () => [
      { kind: "person", id: ref.people.marc.id, name: "Marc Petit", level: "read", ruleId: expect.any(String) },
      { kind: "team", id: ref.teamOf("support", "paul").id, name: "Support", level: "read", ruleId: expect.any(String) },
      { kind: "organisation", id: ref.org.id, name: ref.org.name, level: "read", ruleId: expect.any(String) },
    ]

    it("should compute the guests of a team from the rules of its folder: a person out of the team, another team, the whole organisation, never a member exception, a closing or a rule lower down", async () => {
      const panel = await teamPanel(await ref.db("lea"), ref.identityOf("lea"), "ventes")

      expect(panel.guests).toEqual(expectedGuests())
      // L'exception de Léa reste une exception de membre : la composition et son niveau ne changent pas.
      expect(panel.team.members.map((member) => [member.name, member.role])).toEqual([
        ["Claire Morel", "lead"],
        ["Léa Roux", "member"],
      ])
      const folder = await listNodeRules(await ref.db("claire"), ref.identityOf("claire"), "ventes", { people: true })
      expect(folder.people?.map((person) => [person.name, person.level, person.ruleId !== null])).toEqual([
        ["Claire Morel", "manage", false],
        ["Léa Roux", "read", true],
      ])
      expect(folder.teamGuests?.guests.map((guest) => [guest.kind, guest.name, guest.level, guest.here])).toEqual([
        ["person", "Marc Petit", "read", "read"],
        ["team", "Support", "read", "read"],
        ["organisation", ref.org.name, "read", "read"],
      ])
    })

    it("should serve the guests to the members of the team and to the administrators only, on the team panel and on the panel of a node", async () => {
      const ada = await teamPanel(await ref.db("ada"), ref.identityOf("ada"), "ventes")
      const paul = await settle(teamPanel(await ref.db("paul"), ref.identityOf("paul"), "ventes"))
      const marc = await settle(teamPanel(await ref.db("marc"), ref.identityOf("marc"), "ventes"))

      expect(ada.guests).toEqual(expectedGuests())
      // Paul lit Ventes par Support, Marc par sa règle : ni l'un ni l'autre n'en est membre.
      expect(paul.result?.guests ?? []).toEqual([])
      expect(marc.result?.guests ?? []).toEqual([])
      for (const who of ["paul", "marc"] as const) {
        const view = await listNodeRules(await ref.db(who), ref.identityOf(who), "ventes/devis", { people: true })
        expect(view.teamGuests ?? null).toBeNull()
      }
      const page = await listNodeRules(await ref.db("lea"), ref.identityOf("lea"), "ventes/devis", { people: true })
      expect(page.teamGuests?.team).toMatchObject({ slug: "ventes", name: "Ventes" })
      expect(page.teamGuests?.guests.map((guest) => [guest.name, guest.here])).toEqual([
        ["Marc Petit", "read"],
        ["Support", "read"],
        [ref.org.name, "read"],
      ])
    })

    it("should list the guests first in the shares of the team, once, and keep the rules of its folder out of the shared contents", async () => {
      const shares = await teamShares(await ref.db("lea"), ref.identityOf("lea"), "ventes")
      const served = await teamSharesFunction.run({ db: await ref.db("lea"), identity: ref.identityOf("lea"), ctx: null }, {} as never)

      expect(shares.guests).toEqual(expectedGuests())
      expect(shares.opened).toEqual([{ path: "ventes/devis", title: "Devis", kind: "page", subjects: [{ kind: "user", name: "Théo Staff", level: "write" }] }])
      const lines = served.text.split("\n")
      expect(lines.slice(0, 4)).toEqual([
        "Shares of team Ventes (generated from access rights).",
        `Read the whole team without being members: Marc Petit (read), team Support (read), the whole organisation (read).`,
        "Shared outside the team (1):",
        "- ventes/devis — Devis: Théo Staff (write)",
      ])
      expect(lines.filter((line) => line.startsWith("- ventes —") || line.startsWith("- ventes "))).toEqual([])
      expect(served.data).toMatchObject({
        guests: [
          { kind: "person", name: "Marc Petit", level: "read" },
          { kind: "team", name: "Support", level: "read" },
          { kind: "organisation", name: ref.org.name, level: "read" },
        ],
        opened: 1,
      })
    })

    const call = async (who: Person, name: string, args: Record<string, unknown>) =>
      runCall(
        { db: await ref.db(who), identity: ref.identityOf(who), ctxCode: null, origin: "https://exemple.test", activeConnectors: async () => new Set<string>() },
        { function: name, arguments: args },
      )

    it("should say in node.access which access comes from the folder of the team for a guest, on the folder and on a page under it", async () => {
      const folder = await call("claire", "node.access", { path: "ventes" })
      const page = await call("claire", "node.access", { path: "ventes/devis" })

      expect(folder.text).toContain(`- Whole organisation ${ref.org.name}: read (guest of team Ventes).`)
      expect(folder.text).toContain("user Marc Petit: read (guest of team Ventes)")
      expect(folder.text).toContain("team Support: read (guest of team Ventes)")
      // Une exception de membre n'est pas un invité.
      expect(folder.text).toMatch(/user Léa Roux: read(;|\.)/)
      expect(folder.text).not.toContain("Inherited from the folder")
      expect(page.text).toContain("- Inherited from the folder of team Ventes: person Marc Petit: read (guest of team Ventes); team Support: read (guest of team Ventes).")
      expect(page.text).toContain("user Théo Staff: write")
      expect(page.text).not.toContain("Théo Staff: write (guest")
    })

    it("should add to the summary of node.share on the folder of a team that a non member, another team or the organisation reads it as a guest, without refusing", async () => {
      const person = await call("claire", "node.share", { path: "ventes", subject: "person", name: "Paul Girard", level: "read" })
      const team = await call("claire", "node.share", { path: "ventes", subject: "team", name: "support", level: "write" })
      const organisation = await call("claire", "node.share", { path: "ventes", subject: "organisation", level: "read" })
      const member = await call("claire", "node.share", { path: "ventes", subject: "person", name: "Léa Roux", level: "write" })
      const page = await call("claire", "node.share", { path: "ventes/devis", subject: "person", name: "Paul Girard", level: "read" })

      expect(person.text).toContain(
        "Paul Girard is not a member of Ventes: they will read every page of the team as a guest, without its Context or its connector accounts. To make them a member, add them to the team.",
      )
      expect(person.data).toMatchObject({ status: "needs_confirmation", summary: { guest_of: "Ventes" } })
      expect(team.text).toContain(
        "The members of team Support who are not in Ventes will read and edit every page of the team as guests, without its Context or its connector accounts. To make them members, add them to the team.",
      )
      expect(organisation.text).toContain(
        `Everyone in the whole organisation ${ref.org.name} who is not a member of Ventes will read every page of the team as a guest, without its Context or its connector accounts. To make them members, add them to the team.`,
      )
      expect(member.text).not.toContain("guest")
      expect(page.text).not.toContain("guest")
    })
  })

  describe("gestures", () => {
    let seed: SeededData
    let ref: ReferenceOrgSql

    beforeAll(async () => {
      seed = seedWithAdmin()
      ref = await seedReferenceOrg(seed, {
        nodes: [{ path: "ventes/tarifs", title: "Tarifs" }],
        rules: [
          // Marc lit l'équipe, Paul la modifie (le niveau d'un membre que rien ne nomme) ; Léa, membre, la lit.
          { node: "ventes", user: "marc", level: "read" },
          { node: "ventes", user: "paul", level: "write" },
          { node: "ventes", user: "lea", level: "read" },
          { node: "ventes/tarifs", user: "lea", level: "write" },
        ],
      })
    }, SETUP_TIMEOUT)

    afterAll(async () => {
      await seed?.cleanup()
    }, SETUP_TIMEOUT)

    const rulesOf = (userId: string) =>
      seed.admin<{ path: string; level: string }[]>`
        select n.path, r.level from platform.access_rules r join platform.nodes n on n.id = r.node_id
         where r.org_id = ${ref.org.id} and r.subject_user_id = ${userId} order by n.path`
    const inTeam = async (userId: string) =>
      (await seed.admin`select 1 from platform.team_members where team_id = ${ref.teamOf("ventes", "claire").id} and user_id = ${userId}`).length === 1

    it("should refuse to make a guest a member to a plain member of the team and to a lead of another team, before any write", async () => {
      const ventes = ref.teamOf("ventes", "claire").id
      const lea = await settle(admitTeamGuest(await ref.db("lea"), ref.identityOf("lea"), ventes, ref.people.marc.id))
      const paul = await settle(admitTeamGuest(await ref.db("paul"), ref.identityOf("paul"), ventes, ref.people.marc.id))

      expect(lea.error).toMatchObject({ code: "forbidden" })
      expect(paul.error).toMatchObject({ code: "forbidden" })
      expect(await inTeam(ref.people.marc.id)).toBe(false)
    })

    it("should make a guest a member and keep her rule when its level differs from a member's, remove it otherwise, her level on every page unchanged", async () => {
      const ventes = ref.teamOf("ventes", "claire").id
      const marc = await admitTeamGuest(await ref.db("claire"), ref.identityOf("claire"), ventes, ref.people.marc.id)
      const paul = await admitTeamGuest(await ref.db("claire"), ref.identityOf("claire"), ventes, ref.people.paul.id)
      const again = await admitTeamGuest(await ref.db("claire"), ref.identityOf("claire"), ventes, ref.people.paul.id)

      expect(marc.data).toEqual({ teamId: ventes, userId: ref.people.marc.id, added: true, rule: "kept", level: "read" })
      expect(paul.data).toEqual({ teamId: ventes, userId: ref.people.paul.id, added: true, rule: "removed", level: "write" })
      expect(again.data).toMatchObject({ added: false, rule: null })
      expect([await inTeam(ref.people.marc.id), await inTeam(ref.people.paul.id)]).toEqual([true, true])
      expect(await rulesOf(ref.people.marc.id)).toEqual([{ path: "ventes", level: "read" }])
      expect(await rulesOf(ref.people.paul.id)).toEqual([])
      const folder = await listNodeRules(await ref.db("claire"), ref.identityOf("claire"), "ventes", { people: true })
      expect(folder.people?.filter((person) => person.name !== "Claire Morel").map((person) => [person.name, person.level])).toEqual([
        ["Léa Roux", "read"],
        ["Marc Petit", "read"],
        ["Paul Girard", "write"],
      ])
      expect(folder.teamGuests?.guests).toEqual([])
    })

    it("should remove the own rule of a member on the folder of the team with her, never the rules of her pages, and say so", async () => {
      const ventes = ref.teamOf("ventes", "claire").id
      const lea = await removeTeamMember(await ref.db("claire"), ref.identityOf("claire"), ventes, ref.people.lea.id)

      expect(lea.data).toEqual({ teamId: ventes, userId: ref.people.lea.id, removed: true, ruleRemoved: true })
      expect(await inTeam(ref.people.lea.id)).toBe(false)
      expect(await rulesOf(ref.people.lea.id)).toEqual([{ path: "ventes/tarifs", level: "write" }])
      // Sans règle sur le dossier, rien d'autre ne part.
      const paul = await removeTeamMember(await ref.db("claire"), ref.identityOf("claire"), ventes, ref.people.paul.id)
      expect(paul.data).toEqual({ teamId: ventes, userId: ref.people.paul.id, removed: true, ruleRemoved: false })
    })
  })
})
