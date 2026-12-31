// @vitest-environment node
// L'email groupé des commentaires sur une vraie base (`cli/comments-notify.mjs`, tables `comment_mails` et
// `comment_mail_items` de la migration `20261112090000`) : un passage de la commande, joué par son service
// (`notifyComments`) sous le rôle du serveur sans personne, sur la connexion du serveur, comme la tâche de l'hôte
// (`cli/server-task.mjs`, migration `20261229193100`), avec un transport de capture. Aucun email ne part. L'organisation
// O : Claire mène Ventes, qui possède les pages commentées ; Léa en est membre ; Marc lit chaque page par une règle qui le
// nomme. La base est partagée : un passage sert toutes les organisations, donc chaque cas ne lit du transport que les
// emails des personnes de O, et repart de fils et d'heures remis à zéro. Suite portable.
import postgres from "postgres"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { resolveIdentity, type Identity, type PlatformDb } from "@otomata_tech/oto_platform/server"
import { commentsNotifyCommand, notifyComments } from "../../packages/plateforme/cli/comments-notify.mjs"
import { connectTask, taskSession } from "../../packages/plateforme/cli/server-task.mjs"
import { deleteComment, editComment } from "../../packages/plateforme/server/comments/comments"
import { recordAssistantReads } from "../../packages/plateforme/server/comments/assistant-reads"
import { homeComments } from "../../packages/plateforme/server/comments/followed"
import { markThreads } from "../../packages/plateforme/server/comments/person-reads"
import { listComments, postComment, setThreadStatus } from "../../packages/plateforme/server/comments/threads"
import { pendingMigrations, pendingReason } from "../helpers/pending-migrations"
import { hex } from "../helpers/plateforme"
import { createLocalFixtures, type LocalFixtures } from "../helpers/session-locale"
import { SQL_SKIP_REASON, sqlConfigured, type SqlReferenceOrg } from "../helpers/sql"

const VERSION = "20261231133000"
const pending = (await pendingMigrations()).includes(VERSION)

const NETWORK_TIMEOUT = 60_000
const SETUP_TIMEOUT = 180_000
const SUITE = "grouped email of the comments on a real database"
const suite = !sqlConfigured ? `${SUITE} (${SQL_SKIP_REASON})` : pending ? `${SUITE} (${pendingReason([VERSION])})` : SUITE

const MINUTE = 60_000

type Who = "ada" | "claire" | "lea" | "marc"
type Mail = { to: string; subject: string; text: string; html: string }
type Gesture = (tx: postgres.TransactionSql) => PromiseLike<unknown>

describe.skipIf(!sqlConfigured || pending)(suite, { timeout: NETWORK_TIMEOUT }, () => {
  let fx: LocalFixtures
  let o: SqlReferenceOrg
  let app: postgres.Sql
  const sessions = new Map<Who, { db: PlatformDb; identity: Identity }>()

  /** Une page publiée de Ventes, que Marc lit par une règle qui le nomme. */
  async function page(title: string): Promise<{ id: string; path: string; url: string }> {
    const path = `ventes/email_${hex(3)}`
    const id = await fx.createNode(o.org.id, { parentId: o.nodes.ventes, path, title })
    await fx.publishBlocks(id, [{ type: "paragraph", text: "Le corps de la page, jamais dans un email." }])
    await fx.addRule({ orgId: o.org.id, nodeId: id, userId: o.people.marc.id, level: "read" })
    return { id, path, url: `https://${o.host}/n/${path}` }
  }

  /** Un commentaire écrit par `who` ; rend son fil et son identifiant. */
  async function post(who: Who, input: Record<string, unknown>): Promise<{ thread: string; comment: string }> {
    const session = sessions.get(who)
    if (!session) throw new Error(`${who} has no session`)
    const { data } = await postComment(session.db, session.identity, input)
    return { thread: data.thread.id, comment: data.comment }
  }

  const session = (who: Who) => {
    const found = sessions.get(who)
    if (!found) throw new Error(`${who} has no session`)
    return found
  }

  /** Un passage à `now` ; rend les emails des personnes de O, et ce que le passage a écrit sur sa sortie d'erreur. */
  async function pass(now: Date, failing: string[] = []): Promise<{ mails: Mail[]; errors: string[]; failures: number }> {
    const sent: Mail[] = []
    const errors: string[] = []
    const ours = new Set(Object.values(o.people).map((person) => person.email))
    const report = await notifyComments({
      session: taskSession(app, "server"),
      now,
      printError: (line) => errors.push(line),
      send: async (mail) => {
        // Le refus d'un relais, tel que nodemailer le lève : un code, et un message qui porte l'adresse.
        if (failing.includes(mail.to)) throw Object.assign(new Error(`relay refused ${mail.to}`), { code: "EENVELOPE", responseCode: 550 })
        if (ours.has(mail.to)) sent.push(mail)
      },
    })
    return { mails: sent, errors: errors.filter((line) => line.includes(o.org.slug)), failures: report.failures }
  }

  const to = (mails: Mail[], who: Who) => mails.filter((mail) => mail.to === o.people[who].email)

  /** Les commentaires déjà marqués pour `who`, et l'heure de son dernier email. */
  async function stateOf(who: Who): Promise<{ items: string[]; mailed: boolean }> {
    const items = await fx.admin<{ comment_id: string }[]>`select comment_id from platform.comment_mail_items where org_id = ${o.org.id} and user_id = ${o.people[who].id}`
    const mailed = await fx.admin`select 1 from platform.comment_mails where org_id = ${o.org.id} and user_id = ${o.people[who].id}`
    return { items: items.map((item) => item.comment_id).sort(), mailed: mailed.length > 0 }
  }

  /** Un nouveau fil de Léa sur le dossier Ventes de `org`, que Claire mène. */
  async function commentIn(org: SqlReferenceOrg, text: string): Promise<void> {
    const lea = org.people.lea.id
    const [thread] = await fx.admin<{ id: string }[]>`insert into platform.comment_threads (org_id, node_id, created_by) values (${org.org.id}, ${org.nodes.ventes}, ${lea}) returning id`
    await fx.admin`insert into platform.comments (org_id, thread_id, author, text) values (${org.org.id}, ${thread.id}, ${lea}, ${text})`
  }

  /**
   * La session d'un passage réduit à `orgIds`, qui joue `removal` au même instant que le premier appel de `fn` : la
   * suppression est faite, pas encore validée, quand l'appel part ; elle l'est dès qu'il l'attend, après `last` s'il est donné. `raced` : l'a-t-il attendue.
   */
  function racingSession(orgIds: string[], fn: string, removal: Gesture, last?: Gesture) {
    const run = taskSession(app, "server")
    let started = false
    let waited = false
    let removed: Promise<unknown> = Promise.resolve()
    const start = () =>
      new Promise<void>((ready, failed) => {
        removed = fx.admin.begin(async (tx) => {
          await removal(tx)
          ready()
          for (let attempt = 0; attempt < 100 && !waited; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 20))
            const [{ blocked }] = await tx<{ blocked: boolean }[]>`
              select exists (select 1 from pg_catalog.pg_locks l where not l.granted and pg_catalog.pg_backend_pid() = any (pg_catalog.pg_blocking_pids(l.pid))) as blocked`
            waited = blocked
          }
          await last?.(tx)
        })
        removed.catch(failed)
      })
    const racing = (async (work: (tx: postgres.TransactionSql) => Promise<unknown>) =>
      run(async (tx) => {
        const spied = async (strings: TemplateStringsArray, ...values: never[]) => {
          const query = strings.join("?")
          if (!started && query.includes(`platform.${fn}(`)) {
            started = true
            await start()
          }
          const rows = await tx(strings, ...values)
          return query.includes("comment_digest_pending") ? rows.filter((row) => orgIds.includes(row.org_id as string)) : rows
        }
        const result = await work(spied as unknown as postgres.TransactionSql)
        await removed
        return result
      })) as unknown as ReturnType<typeof taskSession>
    return { session: racing, raced: () => waited }
  }

  /** La précondition de chaque cas : O sans fil ni email passé. */
  async function fresh(): Promise<void> {
    await fx.admin`delete from platform.comment_threads where org_id = ${o.org.id}`
    await fx.admin`delete from platform.comment_mails where org_id = ${o.org.id}`
  }

  beforeAll(async () => {
    fx = createLocalFixtures()
    o = await fx.buildReferenceOrg()
    app = connectTask(postgres, { url: process.env.PLATFORM_DATABASE_URL ?? "", role: "server", name: "oto-platform tests" })
    for (const who of ["ada", "claire", "lea", "marc"] as const) {
      const person = o.people[who]
      const db = fx.as(person)
      sessions.set(who, { db, identity: await resolveIdentity(db, o.host, { userId: person.id, email: person.email }) })
    }
  }, SETUP_TIMEOUT)

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await app?.end({ timeout: 5 })
    await fx?.cleanup()
  }, SETUP_TIMEOUT)

  it("should send one email for three comments, nothing twice, and keep a fourth comment until an hour after that email (AC1)", async () => {
    await fresh()
    const [first, second] = [await page("Offre tarifaire"), await page("Grille de remises")]
    const opened = await post("marc", { path: first.path, text: "Le tarif de base est-il à jour ?" })
    const remise = await post("lea", { path: second.path, text: "Remise à revoir." })
    await post("lea", { path: first.path, thread: opened.thread, text: `@${o.people.claire.name} peux-tu confirmer ?` })
    const now = new Date()

    const once = await pass(now)
    const again = await pass(now)
    await post("marc", { path: first.path, text: `@${o.people.claire.name} et la TVA ?` })
    const tenMinutesLater = await pass(new Date(now.getTime() + 10 * MINUTE))
    const anHourLater = await pass(new Date(now.getTime() + 60 * MINUTE))

    // Claire : responsable de l'équipe propriétaire pour les deux nouveaux fils, mentionnée par la réponse. Marc : auteur
    // du fil auquel Léa répond. Léa, qui n'est concernée que par ses propres commentaires : rien.
    expect(to(once.mails, "claire").map((mail) => [mail.subject, mail.text])).toEqual([
      [
        "3 nouveaux commentaires sur « Offre tarifaire » et 1 autre page · Acme Test",
        [
          "Bonjour,",
          "",
          "3 nouveaux commentaires vous concernent sur les pages de l'organisation Acme Test.",
          "",
          "Offre tarifaire",
          "- Marc Petit : « Le tarif de base est-il à jour ? »",
          "- Léa Roux, qui vous mentionne : « @Claire Morel peux-tu confirmer ? »",
          `Voir les commentaires et répondre : ${first.url}?fil=${opened.thread}`,
          "",
          "Grille de remises",
          "- Léa Roux : « Remise à revoir. »",
          `Voir le commentaire et répondre : ${second.url}?fil=${remise.thread}`,
          "",
          "Vous recevez au plus un email par heure : il réunit les commentaires arrivés depuis le précédent.",
        ].join("\n"),
      ],
    ])
    expect(to(once.mails, "marc").map((mail) => mail.subject)).toEqual(["Léa Roux a commenté « Offre tarifaire » · Acme Test"])
    expect(to(once.mails, "lea")).toEqual([])
    expect([again.mails, tenMinutesLater.mails]).toEqual([[], []])
    expect(anHourLater.mails.map((mail) => [mail.to, mail.subject, mail.text.includes("et la TVA ?")])).toEqual([[o.people.claire.email, "Marc Petit vous mentionne sur « Offre tarifaire » · Acme Test", true]])
  })

  it("should leave out a deleted comment and a resolved thread, and send no email without a line (AC2)", async () => {
    await fresh()
    const p = await page("Conditions de vente")
    const resolved = await post("marc", { path: p.path, text: "Fil résolu avant l'envoi." })
    await post("lea", { path: p.path, text: "Fil resté ouvert." })
    const kept = await post("marc", { path: p.path, text: "Autre fil ouvert." })
    const reply = await post("lea", { path: p.path, thread: kept.thread, text: "Réponse supprimée avant l'envoi." })
    await setThreadStatus(session("marc").db, session("marc").identity, resolved.thread, { status: "resolved" })
    await deleteComment(session("lea").db, session("lea").identity, reply.comment)

    const { mails } = await pass(new Date())

    // Marc n'était concerné que par la réponse supprimée : aucun email, plutôt qu'un email sans ligne.
    expect(mails.map((mail) => [mail.to, mail.subject])).toEqual([[o.people.claire.email, "2 nouveaux commentaires sur « Conditions de vente » · Acme Test"]])
    expect(mails[0].text).not.toMatch(/résolu avant|supprimée avant/)
    expect(await stateOf("marc")).toEqual({ items: [], mailed: false })
  })

  it("should send nothing of a comment older than its organisation, not even to a person who joins later, and send the next one", async () => {
    const there = await page("Reprise")
    const old = await post("lea", { path: there.path, text: "Un commentaire repris." })
    await fx.admin`update platform.comments c set created_at = o.created_at - interval '1 second' from platform.orgs o where o.id = c.org_id and c.id = ${old.comment}`
    expect((await pass(new Date())).mails).toEqual([])
    // Une personne arrivée depuis, qui gère la page.
    await fx.addRule({ orgId: o.org.id, nodeId: there.id, userId: o.people.ada.id, level: "manage" })
    expect((await pass(new Date())).mails).toEqual([])
    await post("claire", { path: there.path, thread: old.thread, text: "Une réponse neuve." })
    const { mails } = await pass(new Date())
    expect(to(mails, "lea")).toHaveLength(1)
    expect(to(mails, "lea")[0].text).toContain("Une réponse neuve.")
    expect(mails.map((mail) => mail.text).join()).not.toContain("Un commentaire repris.")
  })

  it("should leave out what the person's own assistant has read, unless it mentions her or was edited since, and send no email without a line", async () => {
    await fresh()
    const p = await page("Suivi de l'offre")
    const read = async (who: Who) => recordAssistantReads(session(who).db, session(who).identity, (await listComments(session(who).db, session(who).identity, p.path)).threads)
    await post("marc", { path: p.path, text: "Un premier point." })
    // Lu par l'assistant de Léa, que ce fil ne concerne pas : Claire le reçoit quand même.
    await read("lea")
    expect(to((await pass(new Date())).mails, "claire").map((mail) => mail.text.includes("Un premier point."))).toEqual([true])

    await fresh()
    const seen = await post("marc", { path: p.path, text: "Un deuxième point." })
    await read("claire")
    const now = new Date()
    expect((await pass(now)).mails).toEqual([])
    expect(await stateOf("claire")).toEqual({ items: [], mailed: false })

    // Modifié depuis cette lecture : à relire, donc à envoyer ; une mention part même lue.
    await editComment(session("marc").db, session("marc").identity, seen.comment, { text: "Un deuxième point, corrigé." })
    const named = await post("lea", { path: p.path, text: `@${o.people.claire.name} ton avis ?` })
    await post("lea", { path: p.path, text: "Un troisième point." })
    await read("claire")
    await editComment(session("marc").db, session("marc").identity, seen.comment, { text: "Un deuxième point, corrigé deux fois." })
    const { mails } = await pass(now)
    expect(to(mails, "claire").map((mail) => ["corrigé deux fois", "ton avis ?", "Un troisième point"].map((text) => mail.text.includes(text)))).toEqual([[true, true, false]])
    expect((await stateOf("claire")).items).toEqual([seen.comment, named.comment].sort())
  })

  it("should leave out what the person marked as read, a direct mention included, and send it once edited or marked unread", async () => {
    await fresh()
    const p = await page("Suivi de la remise")
    const mark = async (read: boolean) => {
      const { threads } = await listComments(session("claire").db, session("claire").identity, p.path)
      await markThreads(session("claire").db, session("claire").identity, { read, threads: threads.map((thread) => ({ thread: thread.id, upTo: thread.writtenAt })) })
    }
    await post("lea", { path: p.path, text: `@${o.people.claire.name} ton avis ?` })
    await mark(true)
    const now = new Date()
    expect(to((await pass(now)).mails, "claire")).toEqual([])
    await mark(false)
    expect(to((await pass(now)).mails, "claire").map((mail) => mail.text.includes("ton avis ?"))).toEqual([true])

    await fresh()
    const seen = await post("lea", { path: p.path, text: "Et la remise ?" })
    await mark(true)
    await editComment(session("lea").db, session("lea").identity, seen.comment, { text: "Et la remise de fin d'année ?" })
    expect(to((await pass(now)).mails, "claire").map((mail) => mail.text.includes("fin d'année"))).toEqual([true])
  })

  it("should still send a direct mention that only the assistant marked as read, until the person marks it on screen", async () => {
    const now = new Date()
    const received = async (marks: ("screen" | "assistant")[]) => {
      await fresh()
      const p = await page("Relance de janvier")
      await post("lea", { path: p.path, text: `@${o.people.claire.name} ton avis ?` })
      await post("lea", { path: p.path, text: "Un point sans mention." })
      const { threads } = await listComments(session("claire").db, session("claire").identity, p.path)
      const input = { read: true, threads: threads.map((thread) => ({ thread: thread.id, upTo: thread.writtenAt })) }
      for (const origin of marks) await markThreads(session("claire").db, session("claire").identity, input, origin)
      return to((await pass(now)).mails, "claire").map((mail) => ["ton avis ?", "sans mention"].map((text) => mail.text.includes(text)))
    }
    expect(await received(["assistant"])).toEqual([[true, false]])
    expect(await received(["screen"])).toEqual([])
    // L'appel de l'assistant n'efface pas ce que la personne a déjà dit à l'écran.
    expect(await received(["screen", "assistant"])).toEqual([])
  })

  it("should send nothing of a page to a person who no longer reads it (AC3)", async () => {
    await fresh()
    const [lost, read] = [await page("Page retirée à Marc"), await page("Page que Marc lit")]
    const hidden = await post("lea", { path: lost.path, text: `@${o.people.marc.name} à relire.` })
    const shown = await post("lea", { path: read.path, text: `@${o.people.marc.name} à relire aussi.` })
    await fx.admin`delete from platform.access_rules where node_id = ${lost.id} and subject_user_id = ${o.people.marc.id}`

    const { mails } = await pass(new Date())

    // Ni le titre, ni le chemin, ni le fil de la page qu'il ne lit plus : l'objet et le lien ne nomment que la page lue.
    expect(
      to(mails, "marc").map((mail) => [mail.subject, mail.text.includes(`${read.url}?fil=${shown.thread}`), [lost.path, hidden.thread, "Page retirée"].some((trace) => `${mail.subject}${mail.html}`.includes(trace))]),
    ).toEqual([["Léa Roux vous mentionne sur « Page que Marc lit » · Acme Test", true, false]])
    expect((await stateOf("marc")).items).toEqual([shown.comment])
    expect(hidden.comment).not.toBe(shown.comment)
  })

  it("should put on the home of each person the pages of the threads her email names, and no other (suivi, AC7)", async () => {
    await fresh()
    const [first, second, lost] = [await page("Offre suivie"), await page("Grille suivie"), await page("Page suivie retirée à Marc")]
    const opened = await post("marc", { path: first.path, text: "Un nouveau fil, sans mention." })
    await post("lea", { path: first.path, thread: opened.thread, text: "Une réponse à Marc." })
    const asked = await post("lea", { path: second.path, text: `@${o.people.marc.name} à relire.` })
    await post("claire", { path: second.path, thread: asked.thread, text: "Une réponse de la responsable." })
    await post("lea", { path: lost.path, text: `@${o.people.marc.name} sur une page qu'il ne lira plus.` })
    await fx.admin`delete from platform.access_rules where node_id = ${lost.id} and subject_user_id = ${o.people.marc.id}`
    const pages = [first, second, lost]
    const people = ["claire", "lea", "marc"] as const

    const { mails } = await pass(new Date())
    const mailed = Object.fromEntries(people.map((who) => [who, pages.filter((one) => to(mails, who).some((mail) => mail.text.includes(one.url))).map((one) => one.path)]))
    const followed = Object.fromEntries(
      await Promise.all(
        people.map(async (who) => {
          const { threads } = await homeComments(session(who).db, session(who).identity)
          return [who, pages.filter((one) => threads.some((thread) => thread.path === one.path)).map((one) => one.path)]
        }),
      ),
    )

    expect(followed).toEqual(mailed)
    // Le jeu distingue les trois personnes : sans cela, l'égalité ne prouverait rien.
    expect(mailed).toEqual({ claire: [first.path, second.path, lost.path], lea: [second.path], marc: [first.path, second.path] })
  })

  it("should tell of a new thread those who manage its page, by its owner or a full access, alike by email and on the home", async () => {
    await fresh()
    // Tout le monde : ses administrateurs. Dossier de Ventes : sa responsable, et Marc par un Accès complet, jamais
    // l'administratrice. Espace de Marc : Marc. Léa lit chacune et ouvre un fil sur chacune.
    const sharedPath = `annonce_${hex(3)}`
    const shared = { id: await fx.createNode(o.org.id, { parentId: o.nodes.root, path: sharedPath, title: "Annonce" }), path: sharedPath }
    const team = await page("Dossier géré")
    await fx.admin`update platform.access_rules set level = ${"manage"} where node_id = ${team.id} and subject_user_id = ${o.people.marc.id}`
    const personalPath = `private/marc/note_${hex(3)}`
    const personal = { id: await fx.createNode(o.org.id, { parentId: o.spaces.marc, path: personalPath, title: "Note" }), path: personalPath }
    await fx.addRule({ orgId: o.org.id, nodeId: personal.id, userId: o.people.lea.id, level: "read" })
    const pages = [shared, team, personal]
    for (const one of pages) await post("lea", { path: one.path, text: "Un nouveau fil." })
    const people = ["ada", "claire", "lea", "marc"] as const

    const { mails } = await pass(new Date())
    const named = (text: string) => pages.filter((one) => text.includes(`/n/${one.path}`)).map((one) => one.path)
    const mailed = Object.fromEntries(people.map((who) => [who, to(mails, who).flatMap((mail) => named(mail.text))]))
    const followed = Object.fromEntries(
      await Promise.all(
        people.map(async (who) => {
          const { threads } = await homeComments(session(who).db, session(who).identity)
          return [who, pages.filter((one) => threads.some((thread) => thread.path === one.path)).map((one) => one.path)]
        }),
      ),
    )

    expect(mailed).toEqual({ ada: [shared.path], claire: [team.path], lea: [], marc: [team.path, personal.path] })
    expect(followed).toEqual(mailed)
  })

  it("should keep the comments of a failed sending for the next pass, and name the failure in the staff journal without the address (AC5)", async () => {
    await fresh()
    const p = await page("Devis type")
    const { comment } = await post("lea", { path: p.path, text: "À valider." })
    const claire = o.people.claire
    const now = new Date()

    const failed = await pass(now, [claire.email])
    const afterFailure = await stateOf("claire")
    const lines = await fx.admin<{ id: string; method: string; tool: string; op: string; target: string; is_error: boolean; error: string; user_id: string | null }[]>`
      select id, method, tool, op, target, is_error, error, user_id from platform.admin_journal where org_id = ${o.org.id} and tool = 'comments'`
    const replayed = await pass(now)
    await fx.admin`delete from platform.admin_journal where id = any(${lines.map((line) => line.id)}::bigint[])`

    expect({ mails: failed.mails, failures: failed.failures, errors: failed.errors, state: afterFailure }).toEqual({
      mails: [],
      failures: 1,
      errors: [`comments notify : envoi en échec pour une personne de ${o.org.slug} (EENVELOPE 550) ; ses commentaires partiront au passage suivant.`],
      state: { items: [], mailed: false },
    })
    expect(lines.map((line) => ({ ...line, id: null }))).toEqual([{ id: null, method: "cli", tool: "comments", op: "notify", target: `user:${claire.id}`, is_error: true, error: "EENVELOPE 550", user_id: null }])
    expect(JSON.stringify([lines, failed.errors])).not.toContain(claire.email)
    expect(to(replayed.mails, "claire").map((mail) => mail.subject)).toEqual(["Léa Roux a commenté « Devis type » · Acme Test"])
    expect(await stateOf("claire")).toEqual({ items: [comment], mailed: true })
  })

  // Une suppression au même instant que chaque écriture du passage : elle verrouille sa ligne, l'écriture de la tâche
  // l'attend, puis la suppression est validée. Sans verrou ni clé refusée rattrapée, l'écriture lève 23503 et le passage
  // s'arrête là : les organisations suivantes attendent l'heure d'après.
  it.each([
    { moment: "takes the hour of its member", fn: "comment_digest_claim", refused: false, mailed: false },
    { moment: "records its failed sending", fn: "comment_digest_failed", refused: true, mailed: false },
    { moment: "marks its comments", fn: "comment_digest_mark", refused: false, mailed: true },
  ])("should serve the next organisation when one is deleted while the pass $moment", async ({ fn, refused, mailed }) => {
    await fresh()
    const doomed = await fx.buildReferenceOrg(o.people)
    await commentIn(doomed, "Le dernier commentaire.")
    const p = await page("Page de l'organisation suivante")
    const { comment } = await post("lea", { path: p.path, text: "À lire malgré tout." })
    const { session: racing, raced } = racingSession([doomed.org.id, o.org.id], fn, (tx) => tx`delete from platform.orgs where id = ${doomed.org.id}`)
    const sent: Mail[] = []
    const errors: string[] = []

    const report = await notifyComments({
      session: racing,
      now: new Date(),
      printError: (line) => errors.push(line),
      send: async (mail) => {
        if (refused && mail.html.includes(doomed.host)) throw Object.assign(new Error("relay refused"), { code: "EENVELOPE", responseCode: 550 })
        sent.push(mail)
      },
    })

    expect(raced()).toBe(true)
    expect(report).toEqual({ mails: mailed ? 2 : 1, comments: mailed ? 2 : 1, failures: refused ? 1 : 0 })
    expect(sent.map((mail) => mail.html.includes(doomed.host))).toEqual(mailed ? [true, false] : [false])
    expect(errors.filter((line) => line.includes("aucun commentaire marqué")).map((line) => line.includes(doomed.org.slug))).toEqual(mailed ? [true] : [])
    expect(await stateOf("claire")).toEqual({ items: [comment], mailed: true })
    expect(await fx.admin`select 1 from platform.orgs where id = ${doomed.org.id}`).toHaveLength(0)
  })

  it("should serve the next organisation when the record of a failed sending and the deletion of its organisation wait for each other", async () => {
    await fresh()
    const doomed = await fx.buildReferenceOrg(o.people)
    await commentIn(doomed, "Le dernier commentaire.")
    const p = await page("Page servie après un interblocage")
    const { comment } = await post("lea", { path: p.path, text: "À lire malgré tout." })
    // La ligne que l'échec va écrire est tenue ; l'échec tient l'organisation et l'attend ; la suppression attend l'organisation.
    const { session: racing, raced } = racingSession(
      [doomed.org.id, o.org.id],
      "comment_digest_failed",
      (tx) => tx`update platform.comment_mails set sent_at = sent_at where org_id = ${doomed.org.id}`,
      (tx) => tx`delete from platform.orgs where id = ${doomed.org.id}`,
    )

    const report = await notifyComments({
      session: racing,
      now: new Date(),
      printError: () => {},
      send: async (mail) => {
        if (mail.html.includes(doomed.host)) throw Object.assign(new Error("relay refused"), { code: "EENVELOPE", responseCode: 550 })
      },
    })

    expect(raced()).toBe(true)
    expect(report).toEqual({ mails: 1, comments: 1, failures: 1 })
    expect(await stateOf("claire")).toEqual({ items: [comment], mailed: true })
  })

  it("should still mark the other comments when one of them is deleted while the pass marks them", async () => {
    await fresh()
    const p = await page("Page à deux commentaires")
    const lost = await post("lea", { path: p.path, text: "Supprimé pendant le passage." })
    const kept = await post("lea", { path: p.path, text: "Gardé." })
    const { session: racing, raced } = racingSession([o.org.id], "comment_digest_mark", (tx) => tx`delete from platform.comments where id = ${lost.comment}`)

    const report = await notifyComments({ session: racing, now: new Date(), printError: () => {}, send: async () => {} })

    expect(raced()).toBe(true)
    expect(report).toEqual({ mails: 1, comments: 2, failures: 0 })
    expect(await stateOf("claire")).toEqual({ items: [kept.comment], mailed: true })
  })

  it("should tell the screen that an email will leave only when the host has a relay (AC4)", async () => {
    const p = await page("Page sans fil")
    const { db, identity } = session("lea")
    vi.stubEnv("PLATFORM_SMTP_URL", "")
    vi.stubEnv("PLATFORM_MAIL_FROM", "")
    const without = await listComments(db, identity, p.path)
    vi.stubEnv("PLATFORM_SMTP_URL", "smtps://relay.example.invalid")
    const half = await listComments(db, identity, p.path)
    vi.stubEnv("PLATFORM_MAIL_FROM", "Acme <no-reply@example.invalid>")
    const configured = await listComments(db, identity, p.path)

    expect([without.mailEnabled, half.mailEnabled, configured.mailEnabled]).toEqual([false, false, true])
  })

  it("should run as the command of the host, on the server connection, in its mail colours, and report what it sent", async () => {
    await fresh()
    const p = await page("Commande de l'hôte")
    await post("lea", { path: p.path, text: "Un passage de la commande." })
    const sent: { to: string; from: string; html: string }[] = []
    const printed: string[] = []

    const code = await commentsNotifyCommand({
      dbUrl: process.env.PLATFORM_DATABASE_URL ?? "",
      role: "server",
      env: { PLATFORM_SMTP_URL: "smtps://relay.example.invalid", PLATFORM_MAIL_FROM: "Acme <no-reply@example.invalid>", PLATFORM_MAIL_BUTTON_COLOR: "#3a1430" },
      print: (line) => printed.push(line),
      printError: (line) => printed.push(line),
      transport: { sendMail: async (message: { to: string; from: string; html: string }) => void sent.push(message) },
    })

    expect(code).toBe(0)
    expect(printed.at(-1)).toMatch(/^comments notify : \d+ email\(s\) envoyé\(s\), \d+ commentaire\(s\), 0 échec\(s\)\.$/)
    const pourClaire = sent.filter((mail) => mail.to === o.people.claire.email)
    expect(pourClaire.map(({ to, from }) => ({ to, from }))).toEqual([{ to: o.people.claire.email, from: "Acme <no-reply@example.invalid>" }])
    expect(pourClaire[0].html).toContain("background-color:#3a1430;color:#ffffff;")
  })
})
