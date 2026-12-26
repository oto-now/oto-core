// @vitest-environment node
// Qui reçoit l'email d'une page Privée partie à la corbeille avec le dossier d'une autre personne (décidé par JB le
// 24/12/2026 ; `droits-d-acces.md` § Corbeille d'un dossier). Sur une vraie base, le relais remplacé par une capture :
// aucun email ne part. Un email par personne, quel que soit le nombre de ses pages, visibles ou non par qui supprime ;
// rien à qui supprime ; rien du reste du dossier, pas même son titre à qui ne le lit plus ; un lien bâti sur une adresse de l'organisation, jamais sur l'adresse
// appelée ; et un relais en échec, ou absent, ne change rien à la corbeille. Portable : O de `seedReferenceOrg`.
import { randomBytes } from "crypto"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { listTrash, nodeTrash, trashNode } from "../../packages/plateforme/server/nodes/trash"
import type { TrashMailOptions } from "../../packages/plateforme/server/nodes/trash-mail"
import { writeNode, type WriteOrigin } from "../../packages/plateforme/server/nodes/write"
import { loggedText } from "../helpers/logs"
import type { Person } from "../helpers/reference-org"
import { seedReferenceOrg, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import { asCaller, seedWithAdmin, SQL_SKIP_REASON, sqlConfigured, type SeededData } from "../helpers/sql"

type Mail = { to: string; subject: string; text: string; html: string }
const relay = vi.hoisted(() => ({ sent: [] as Mail[], failing: false, open: 0, peak: 0 }))
// Le relais de l'hôte : les messages gardés au lieu d'être envoyés. nodemailer n'est une dépendance que du paquet : il se
// simule par son chemin sous le paquet.
vi.mock("../../packages/plateforme/node_modules/nodemailer", () => ({
  createTransport: () => ({
    sendMail: async (mail: Mail) => {
      relay.open += 1
      relay.peak = Math.max(relay.peak, relay.open)
      await new Promise((resolve) => setTimeout(resolve, 5))
      relay.open -= 1
      if (relay.failing) throw Object.assign(new Error(`relay refused ${mail.to}`), { code: "EENVELOPE", responseCode: 550 })
      relay.sent.push(mail)
    },
  }),
}))

const AGENT: WriteOrigin = { kind: "agent", ctx: null }
const SETUP_TIMEOUT = 180_000
const NETWORK_TIMEOUT = 60_000
const LINK = { origin: "https://desk.example.test", params: { espace: "acme" } }
const SUITE = "email to the owner of a private page that left with the folder of someone else"

describe.skipIf(!sqlConfigured)(sqlConfigured ? SUITE : `${SUITE} (${SQL_SKIP_REASON})`, { timeout: NETWORK_TIMEOUT }, () => {
  let seed: SeededData
  let ref: ReferenceOrgSql

  const dbOf = (person: Person) => asCaller(ref.people[person].id, ref.people[person].email)
  const write = (person: Person, path: string, title: string, space?: "private") =>
    writeNode(dbOf(person), ref.identityOf(person), { path, title, summary: "Une page.", ...(space ? { space } : {}) }, AGENT)
  const trash = (person: Person, path: string, mail: TrashMailOptions = { link: LINK }) => trashNode(dbOf(person), ref.identityOf(person), { path }, mail)

  beforeAll(async () => {
    seed = seedWithAdmin()
    ref = await seedReferenceOrg(seed)
  }, SETUP_TIMEOUT)

  beforeEach(() => {
    relay.sent = []
    relay.failing = false
    relay.peak = 0
    const url = new URL("smtp://relay.example.invalid:587")
    url.username = "relay-user"
    url.password = randomBytes(8).toString("hex")
    vi.stubEnv("PLATFORM_SMTP_URL", url.href)
    vi.stubEnv("PLATFORM_MAIL_FROM", "Oto <oto@example.test>")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await seed?.cleanup()
  }, SETUP_TIMEOUT)

  it("should tell the owner once for all her pages, and nothing of the rest of the folder", async () => {
    await write("claire", "ventes/dossier", "Dossier commun")
    await write("claire", "ventes/dossier/marge", "Marge secrète")
    await write("lea", "ventes/dossier/offre", "Offre 2027", "private")
    await write("lea", "ventes/dossier/offre/annexe", "Annexe")
    await write("lea", "ventes/dossier/marge/notes", "Notes de marge", "private")
    await trash("claire", "ventes/dossier")

    expect(relay.sent.map((mail) => mail.to)).toEqual([ref.people.lea.email])
    const [mail] = relay.sent
    expect(mail.subject).toBe(`${ref.people.claire.name} a mis 2 de vos pages à la corbeille · ${ref.org.name}`)
    expect(mail.text).toContain("« Dossier commun »")
    expect(mail.text).toContain("- Offre 2027")
    expect(mail.text).toContain("- Notes de marge")
    expect(mail.text).toContain("https://desk.example.test/trash?espace=acme")
    // La sous-page suit sa page, sans se compter ; la page de Claire ne se dit pas.
    expect(`${mail.text}${mail.html}`).not.toMatch(/Annexe|Marge secrète/)
    // Le jour annoncé est la veille de la purge que sa corbeille annonce : le dernier jour entier.
    const item = (await listTrash(dbOf("lea"), ref.identityOf("lea"))).find((row) => row.path === "ventes/dossier/offre")
    const inParis = (options: Intl.DateTimeFormatOptions, date: Date) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", ...options }).format(date)
    const purge = new Date(item?.purgeAt ?? 0)
    const sameDay = (date: Date) => inParis({ dateStyle: "short" }, date) === inParis({ dateStyle: "short" }, purge)
    let eve = purge
    while (sameDay(eve)) eve = new Date(eve.getTime() - 3_600_000)
    expect(mail.text).toContain(`jusqu'au ${inParis({ day: "numeric", month: "long", year: "numeric" }, eve)}.`)
  })

  it("should name the folder by its title to who reads it, and by its address only to who no longer does", async () => {
    await write("claire", "ventes/ferme", "Ouvert")
    const [{ id }] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = 'ventes/ferme'`
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${id}, ${ref.people.paul.id}, 'write')`
    await write("lea", "ventes/ferme/lea", "Page de Léa", "private")
    await write("paul", "ventes/ferme/paul", "Page de Paul", "private")
    // Léa perd l'accès au dossier, qui change de titre ensuite.
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${id}, ${ref.people.lea.id}, 'none')`
    await seed.admin`update platform.nodes set title = 'Rachat confidentiel' where id = ${id}`
    await trash("claire", "ventes/ferme")

    const byPerson = new Map(relay.sent.map((mail) => [mail.to, `${mail.subject}${mail.text}${mail.html}`]))
    expect(byPerson.get(ref.people.paul.email)).toContain("le dossier « Rachat confidentiel »")
    expect(byPerson.get(ref.people.lea.email)).toContain("le dossier « ventes/ferme »")
    expect(byPerson.get(ref.people.lea.email)).toContain("« Page de Léa »")
    expect(byPerson.get(ref.people.lea.email)).not.toContain("Rachat")
    // Sa corbeille ne lui en montre pas davantage.
    const item = (await listTrash(dbOf("lea"), ref.identityOf("lea"))).find((row) => row.path === "ventes/ferme/lea")
    expect(item?.trashedWith?.folder).toBe("ventes/ferme")
    // Deux emails, jamais deux à la fois.
    expect(relay.peak).toBe(1)
  })

  it("should tell each owner of her own pages only, even a page the deleter can read", async () => {
    await write("claire", "ventes/partage", "Partage")
    await write("lea", "ventes/partage/lue", "Page de Léa", "private")
    const [folder] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = 'ventes/partage'`
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${folder.id}, ${ref.people.paul.id}, 'write')`
    await write("paul", "ventes/partage/paul", "Page de Paul", "private")
    const [{ id }] = await seed.admin<{ id: string }[]>`select id from platform.nodes where org_id = ${ref.org.id} and path = 'ventes/partage/lue'`
    await seed.admin`insert into platform.access_rules (org_id, node_id, subject_user_id, level) values (${ref.org.id}, ${id}, ${ref.people.claire.id}, 'read')`
    await trash("claire", "ventes/partage")

    const byPerson = new Map(relay.sent.map((mail) => [mail.to, mail.text]))
    expect([...byPerson.keys()].sort()).toEqual([ref.people.lea.email, ref.people.paul.email].sort())
    expect(byPerson.get(ref.people.lea.email)).toContain("« Page de Léa »")
    expect(byPerson.get(ref.people.lea.email)).not.toContain("Paul")
    expect(byPerson.get(ref.people.paul.email)).toContain("« Page de Paul »")
  })

  it("should not write to the person who deletes, for her own private page in the folder", async () => {
    await write("claire", "ventes/sien", "Le sien")
    await write("claire", "ventes/sien/prive", "Ma page", "private")
    await trash("claire", "ventes/sien")
    expect(relay.sent).toEqual([])
  })

  it("should build the link of an assistant's deletion on an address of the organisation, never on a forged one", async () => {
    await write("claire", "ventes/assistant", "Assistant")
    await write("lea", "ventes/assistant/page", "Page", "private")
    const context = { db: dbOf("claire"), identity: ref.identityOf("claire"), origin: "https://forged.example.com" }
    // `defineFunction` efface le type des arguments : ceux-ci suivent `nodePathArgsSchema`.
    await nodeTrash.run(context, { path: "ventes/assistant" } as never)
    expect(relay.sent).toHaveLength(1)
    expect(relay.sent[0].text).toContain(`https://${ref.org.host}/trash`)
    expect(relay.sent[0].text).not.toContain("forged")
  })

  it("should send after the response when the host defers", async () => {
    await write("claire", "ventes/apres", "Après")
    await write("lea", "ventes/apres/page", "Page", "private")
    const tasks: (() => Promise<void>)[] = []
    await trash("claire", "ventes/apres", { link: LINK, defer: (task) => void tasks.push(task) })
    expect(relay.sent).toEqual([])
    for (const task of tasks) await task()
    expect(relay.sent).toHaveLength(1)
  })

  it.each([
    { failure: "the relay refuses", arrange: () => (relay.failing = true), logged: "1 of 1 page owners not told" },
    { failure: "the host has no relay", arrange: () => vi.stubEnv("PLATFORM_SMTP_URL", ""), logged: "this host has no mail relay" },
  ])("should still trash the folder when $failure, and log it without address or title", async ({ arrange, logged }) => {
    const path = `ventes/echec_${randomBytes(3).toString("hex")}`
    await write("claire", path, "Dossier")
    await write("lea", `${path}/page`, "Titre à taire", "private")
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    arrange()
    expect((await trash("claire", path)).data).toEqual({ path, count: 1 })
    expect(relay.sent).toEqual([])
    expect(loggedText(errors)).toContain(logged)
    expect(loggedText(errors)).not.toContain(ref.people.lea.email)
    expect(loggedText(errors)).not.toContain("Titre à taire")
  })
})
