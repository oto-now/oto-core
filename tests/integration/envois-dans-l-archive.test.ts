// @vitest-environment node
// La liste des envois dans l'archive d'une personne (`administration-et-cellule.md` § Export et import d'une organisation),
// sur une vraie base et de vrais envois (tiers faux, aucun réseau) : ce que l'écran lui montre, ni plus ni moins, compte
// partagé et personne partie compris ; ce que chaque notice en dit, sans nommer un connecteur que l'hôte n'ouvre pas ; la
// commande seule, qui refuse plutôt que de rendre une archive incomplète.
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { exportOrganization } from "../../packages/plateforme/cli/operator.mjs"
import { orgExportCommand } from "../../packages/plateforme/cli/org-export.mjs"
import { SENDS_FIELDS } from "../../packages/plateforme/cli/org-fields.mjs"
import { SENDS_KEPT_DAYS } from "../../packages/plateforme/schemas"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { exportedSends } from "../../packages/plateforme/server/connectors/exported-sends"
import { listSends } from "../../packages/plateforme/server/connectors/sends"
import { callFunction } from "../../packages/plateforme/server/function-call"
import { AGREEMENT, fakeHostedLinks, hostedConnector } from "../factories/described-connector"
import { sharedSendingConnector } from "../factories/sending-connector"
import { filesOf, openpgpKey } from "../helpers/openpgp"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { connectorDoor, type Caller, type ConnectorDoor } from "../helpers/porte-d-un-connecteur"
import { SQL_SKIP_REASON, sqlConfigured, type SqlUser } from "../helpers/sql"

const VERSIONS = ["20261229170500", "20261231133000"]
const missing = await pendingMigrations()
const pending = VERSIONS.some((version) => missing.includes(version))
const CONNECTOR = `t${hex(4)}`
/** Un second connecteur à plafonds, et un connecteur hébergé sans plafond. */
const OTHER = `u${hex(4)}`
const PLAIN = `v${hex(4)}`
const SUITE = "the sends of a person in their archive"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason(VERSIONS)})` : SUITE
const TEXT = `secret text ${hex(6)}`
const LISTED = (names: string) =>
  `Cette archive contient la liste des envois faits depuis 90 jours avec vos comptes ${names}, par votre assistant ou par celui d’une personne à qui vous les avez partagés, et de ceux que votre assistant a faits avec un compte partagé avec vous : date, compte, action, résultat, destinataire et, si ce n’est pas vous, auteur, sans le texte des messages. Elle ne contient pas les accords que vous avez donnés avant de relier un compte : pour en recevoir une copie, écrivez à contact@example.test.`
const KEPT = (names: string, sends = ", et la liste de leurs envois,") =>
  `- Les accords donnés par vos membres avant de relier un compte ${names}${sends} ne sont pas dans cette archive : chaque personne peut demander les siens.\n`

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: 120_000 }, () => {
  let door: ConnectorDoor
  let staff: SqlUser
  let account: string
  const keys = new Map<string, ReturnType<typeof openpgpKey>>()
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "envois-"))

  /** Les connecteurs déclarés ; `open` : ceux à qui l'hôte donne un port de branchement ; `onOpening` : ceux qui s'ouvrent organisation par organisation. */
  function declare(open: readonly string[], onOpening: readonly string[] = []) {
    const of = <T>(value: (name: string) => T, names: readonly string[] = open) => Object.fromEntries(names.map((name) => [name, value(name)]))
    const all = [{ ...sharedSendingConnector(CONNECTOR), label: "Alpha Chat" }, { ...sharedSendingConnector(OTHER), label: "Beta Chat" }, { ...hostedConnector(PLAIN), label: "Gamma Chat" }]
    registerConnectors(all, {
      hostCredentials: of(() => () => ({ api_key: "k" }), [CONNECTOR, OTHER, PLAIN]),
      sendLimits: { [CONNECTOR]: { intervalMs: 0 } },
      hostedLinks: of(() => fakeHostedLinks().port),
      agreement: AGREEMENT,
      onOpening,
    })
  }
  const send = (from: Caller, to: string) =>
    callFunction(door.people[from].db, door.people[from].identity, { function: `${CONNECTOR}_act.reply`, arguments: { chat_id: to, text: TEXT }, confirm: true, account }, { origin: door.origin })
  const share = (subject: { userId: string } | { org: true }) =>
    door.admin`insert into platform.access_rules ${door.admin({ org_id: door.o.org.id, account_id: account, level: "sensitive", ...("org" in subject ? { subject_org: true } : { subject_user_id: subject.userId }) })}`
  /** `count` envois de Lea par son compte, le plus récent il y a `days` jours. */
  const past = (count: number, days: number) =>
    door.admin`
      insert into platform.connector_sends (id, org_id, user_id, holder_user_id, account_id, connector, linked_id, function, kind, target_digest, state, reserved_at, settled_at)
      select gen_random_uuid(), ${door.o.org.id}, ${door.o.people.lea.id}, ${door.o.people.lea.id}, ${account}, ${CONNECTOR}, 'acc-lea', ${`${CONNECTOR}.reply`}, 'reply', 'x', 'sent', now() - make_interval(days => ${days}) - n * interval '1 microsecond', now()
        from generate_series(1, ${count}) n`

  async function run(who: Caller | null, { alone = false, dryRun = false } = {}) {
    const printed: string[] = []
    const print = (line: string) => void printed.push(line)
    const name = who ?? "org"
    const key = keys.get(name) ?? openpgpKey()
    keys.set(name, key)
    const out = path.join(work, hex(6))
    const request = { out, by: staff.email, publicKey: key.publicKey, contact: "contact@example.test", ...(who ? { privateSpace: door.o.people[who].email, reason: "Demande", request: "Courrier 1" } : {}) }
    const code = alone
      ? await orgExportCommand({ dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "", request: { ...request, slug: door.o.org.slug, dryRun }, withoutStorage: true, env: {}, print, printError: print })
      : await exportOrganization({ ...request, org: door.o.org.slug, hosted: exportedSends, withoutStorage: true, dryRun, print, printError: print })
    const [archive] = fs.existsSync(out) ? fs.readdirSync(out) : []
    const files = archive ? filesOf(key.open(path.join(out, archive))) : {}
    const sends = files["envois.jsonl"]?.toString().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
    return { code, printed: printed.join("\n"), files, sends, notice: files["LISEZ-MOI.md"]?.toString() ?? "", whole: Object.entries(files).map(([file, bytes]) => `${file}\n${bytes.toString("latin1")}`).join("\n") }
  }

  beforeAll(async () => {
    vi.stubEnv("PLATFORM_VAULT_KEY", randomBytes(32).toString("base64"))
    declare([CONNECTOR])
    door = await connectorDoor(CONNECTOR, "Alpha Chat")
    staff = await door.fx.createUser({ fullName: "Sol Équipe" })
    await door.fx.makeStaff(staff.id)
  }, 180_000)
  afterAll(async () => {
    for (const key of keys.values()) key.close()
    fs.rmSync(work, { recursive: true, force: true })
    registerConnectors([])
    vi.unstubAllEnvs()
    await door?.cleanup()
  }, 180_000)
  beforeEach(async () => {
    declare([CONNECTOR])
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ id: "message-77" }), { headers: { "content-type": "application/json" } }))
    vi.spyOn(console, "error").mockImplementation(() => {})
    await door.admin`delete from platform.connector_sends where connector = ${CONNECTOR}`
    await door.admin`delete from platform.accounts where connector = ${CONNECTOR}`
    account = (await door.admin<{ id: string }[]>`
      insert into platform.accounts (org_id, connector, owner_kind, owner_user_id, label, mode, linked_id, linked_at)
      values (${door.o.org.id}, ${CONNECTOR}, 'user', ${door.o.people.lea.id}, 'Compte de Lea', 'reel', 'acc-lea', now() - interval '3 days') returning id`)[0].id
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("should give the holder what the screen lists, a colleague only their own sends, and nobody else anything", async () => {
    await share({ userId: door.o.people.claire.id })
    await send("lea", "chat-de-lea")
    await send("claire", "chat-de-claire")
    const { sends: shown } = await listSends(door.people.lea.db, door.people.lea.identity, CONNECTOR)
    const line = (target: string) => ({ date: shown.find((one) => one.target === target)?.at, connecteur: "Alpha Chat", compte: "Compte de Lea", action: `${CONNECTOR}.reply`, destinataire: target, resultat: "envoyé" })
    const claire = door.people.claire.identity.user.name

    const lea = await run("lea")
    expect({ code: lea.code, printed: lea.printed, sends: lea.sends }).toMatchObject({ code: 0, sends: [{ ...line("chat-de-claire"), par: claire }, line("chat-de-lea")] })
    expect(Object.keys(lea.sends?.[1] ?? {})).toEqual(["date", "connecteur", "compte", "action", "destinataire", "resultat"])
    expect(lea.notice).toContain(`\n\n${LISTED("Alpha Chat")}\n\n`)
    expect([lea.notice.includes("Destinataires manquants"), JSON.parse(lea.files["manifeste.json"].toString()).destinataires_illisibles]).toEqual([false, 0])
    expect(lea.notice).toMatch(/- `envois\.jsonl` : .*\(2\)/)
    expect(lea.notice).toContain("portent vos favoris, les fils de commentaires que vous avez marqués lus ou non lus, et ce que votre assistant a lu des commentaires")
    // `CHAMPS.md` décrit chaque champ écrit, et ne parle de ce fichier que s'il est là.
    const undescribed = (rows: Record<string, unknown>[] = []) => rows.flatMap(Object.keys).filter((name) => !(name in SENDS_FIELDS))
    expect([undescribed(lea.sends), lea.files["CHAMPS.md"].includes("## `envois.jsonl`")]).toEqual([[], true])
    const manifest = JSON.parse(lea.files["manifeste.json"].toString())
    expect([manifest.envois, manifest.fichiers["envois.jsonl"].octets]).toEqual([2, lea.files["envois.jsonl"].length])

    const colleague = await run("claire")
    expect(colleague.sends).toEqual([line("chat-de-claire")])
    for (const { whole } of [lea, colleague]) for (const never of [TEXT, "message-77", "acc-lea"]) expect(whole).not.toContain(never)
    expect(colleague.whole).not.toContain("chat-de-lea")
    // L'administrateur, sans envoi ni compte : ni liste, ni notice.
    const admin = await run("ada")
    expect(admin.files["CHAMPS.md"].includes("## `envois.jsonl`")).toBe(false)
    expect([admin.code, admin.sends, admin.notice.includes("la liste des envois faits"), admin.whole.includes("chat-de-")]).toEqual([0, undefined, false, false])
  })

  it("should mask an account no longer shared as the screen does, and say a recipient that cannot be read", async () => {
    await share({ userId: door.o.people.claire.id })
    await send("claire", "chat-de-claire")
    await door.admin`delete from platform.access_rules where account_id = ${account}`
    await door.admin`update platform.connector_sends set target_ciphertext = 'garbage-value' where connector = ${CONNECTOR}`
    const { code, printed, notice, files, sends, whole } = await run("claire")
    // Exporté, mais dit incomplet à l'opérateur, dans la notice et au manifeste ; l'essai à blanc le dit avant.
    expect([code, printed]).toEqual([1, expect.stringContaining("org export : incomplet, 1 envoi(s) sans leur destinataire")])
    expect([notice, JSON.parse(files["manifeste.json"].toString()).destinataires_illisibles]).toEqual([expect.stringContaining("1 envoi(s) de la liste n’ont pas leur destinataire"), 1])
    expect(printed).toContain("À faire : ne pas remettre cette archive, incomplète ; l’effacer, puis recommencer.")
    expect(printed).toContain("effacez cette archive, vérifiez que PLATFORM_VAULT_KEY")
    expect(printed).not.toContain("remettre l’archive et effacer")
    expect(await run("claire", { dryRun: true })).toMatchObject({ code: 1, printed: expect.stringContaining("destinataires illisibles : 1 envoi(s)") })
    expect(sends).toMatchObject([{ compte: null, compte_absent: "plus partagé avec vous", destinataire: null, destinataire_illisible: true }])
    expect(Object.keys(sends?.[0] ?? {}).filter((name) => !(name in SENDS_FIELDS))).toEqual([])
    expect([whole.includes("Compte de Lea"), whole.includes("garbage-value")]).toEqual([false, false])
    await door.admin`delete from platform.accounts where id = ${account}`
    expect((await run("lea")).sends).toMatchObject([{ compte: null, compte_absent: "supprimé" }])
  })

  it("should give every page of ninety days and nothing older, purge or not", async () => {
    await past(120, SENDS_KEPT_DAYS - 1)
    await past(3, SENDS_KEPT_DAYS + 1)
    const { sends } = await run("lea")
    expect([sends?.length, new Set(sends?.map((one) => one.date)).size]).toEqual([120, 120])
    expect((await run("lea", { dryRun: true })).printed).toContain("  envois : 120 ligne(s)")
  })

  it("should give a person who left their own sends, without an account the organisation still shares", async () => {
    await share({ org: true })
    await send("paul", "chat-de-paul")
    await send("lea", "chat-de-lea")
    const { id, email } = door.o.people.paul
    const [member] = await door.admin`delete from platform.members where org_id = ${door.o.org.id} and user_id = ${id} returning *`
    await door.admin`insert into platform.invitations (org_id, email, role, token_hash, expires_at, accepted_at, accepted_by) values (${door.o.org.id}, ${email}, 'member', ${hex(32)}, now(), now(), ${id})`
    try {
      const { code, sends, whole } = await run("paul")
      expect({ code, sends }).toMatchObject({ code: 0, sends: [{ destinataire: "chat-de-paul", compte: null, compte_absent: "plus partagé avec vous" }] })
      expect([whole.includes("chat-de-lea"), whole.includes("Compte de Lea")]).toEqual([false, false])
    } finally {
      await door.admin`insert into platform.members ${door.admin(member)}`
    }
  })

  it("should write the notices only when they are true, and name only connectors the host opened", async () => {
    // Un compte hébergé sans envoi : une liste vide, annoncée ; le connecteur déclaré que l'hôte n'ouvre pas n'est pas nommé.
    expect(await run("lea")).toMatchObject({ code: 0, sends: [], notice: expect.stringContaining(LISTED("Alpha Chat")) })
    declare([CONNECTOR, OTHER, PLAIN])
    expect((await run("lea")).notice).toContain(LISTED("Alpha Chat ou Beta Chat"))
    expect((await run(null)).notice).toContain(KEPT("Alpha Chat, Beta Chat ou Gamma Chat"))
    declare([PLAIN])
    // Un compte d'un connecteur sans plafond ouvert : aucune liste.
    const closed = await run("lea")
    expect([closed.sends, closed.notice.includes("la liste des envois faits")]).toEqual([undefined, false])
    expect((await run(null)).notice).toContain(KEPT("Gamma Chat", ""))
    // Un envoi d'un connecteur fermé depuis : la liste reste due, sans le nommer dans la notice.
    await past(1, 1)
    expect(await run("lea")).toMatchObject({ sends: [{ connecteur: "Alpha Chat" }], notice: expect.stringContaining(LISTED("reliés")) })
    declare([])
    const none = await run(null)
    expect([none.code, none.notice.includes("Les accords donnés par vos membres")]).toEqual([0, false])
  })

  it("should name in the notices a connector that opens organisation by organisation only to one it is open to, and keep its sends due", async () => {
    declare([CONNECTOR, OTHER, PLAIN], [CONNECTOR, OTHER])
    expect((await run(null)).notice).toContain(KEPT("Gamma Chat", ""))
    await door.admin`insert into platform.connector_openings (org_id, connector, application) values (${door.o.org.id}, ${CONNECTOR}, 'host')`
    try {
      const { notice, whole } = await run(null)
      expect([notice.includes(KEPT("Alpha Chat ou Gamma Chat")), whole.includes("Beta Chat")]).toEqual([true, false])
      await send("lea", "chat-de-lea")
    } finally {
      await door.admin`delete from platform.connector_openings where connector = ${CONNECTOR}`
    }
    expect(await run("lea")).toMatchObject({ sends: [{ destinataire: "chat-de-lea" }], notice: expect.stringContaining(LISTED("reliés")) })
  })

  it("should leave the sends and the agreements out of the organisation's archive, and say what the usage statement names", async () => {
    await send("lea", "chat-de-lea")
    const { code, files, notice, whole } = await run(null)
    expect([code, "envois.jsonl" in files, whole.includes("chat-de-lea"), "envois" in JSON.parse(files["manifeste.json"].toString())]).toEqual([0, false, false, false])
    expect(notice).toContain(KEPT("Alpha Chat"))
    expect(notice).toContain("Le relevé de consommation nomme, pour chaque appel, la personne, le connecteur, la fonction et la date. Il ne dit ni le destinataire ni le contenu.")
  })

  it("should refuse, with the command alone, the archive of a person it would leave incomplete, and tell the operator for an organisation", async () => {
    for (const dryRun of [true, false]) {
      const refused = await run("lea", { alone: true, dryRun })
      expect([refused.code, refused.files]).toEqual([1, {}])
      expect(refused.printed).toContain("passer par exportOrganization (/operator)")
    }
    expect((await run("claire", { alone: true })).code).toBe(0)
    expect(await run(null, { alone: true })).toMatchObject({ code: 0, printed: expect.stringContaining("la notice ne les nomme pas") })
    expect((await run(null)).printed).not.toContain("la notice ne les nomme pas")
  })
})
