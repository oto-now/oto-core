/**
 * comments notify — envoie l'email groupé des commentaires (parcours 5.4) : à chaque personne qu'un commentaire
 * concerne et qui lit encore la page, un seul email par heure au plus, toutes pages de l'organisation confondues, qui
 * réunit ce qui est arrivé depuis son précédent email. L'hôte la lance chaque heure de sa tâche planifiée, sous le
 * rôle du serveur sans personne (`server-task.mjs`), par son relais SMTP (`mail.mjs`). Qui est prévenu, la fenêtre d'une
 * heure et le modèle sont dans `comments-mail.mjs` ; ici, la lecture de la base, l'envoi et son état (`comment_mails`,
 * `comment_mail_items`), chaque geste par sa fonction `platform.comment_digest_*` (migration `20261229193100`), dans sa
 * transaction : l'heure prise est validée avant l'envoi. Relancée, elle n'envoie rien en double ; un envoi en échec
 * laisse ses commentaires au passage suivant et s'écrit au journal de l'équipe plateforme (`admin_journal`), sans
 * adresse. Rien du mot de passe de la base ni du relais n'est jamais écrit. TLS hors de la machine locale.
 */
import postgres from 'postgres'
import { commentsDigestMail, dueBefore, isDue, linkOrigin, managersOf, recipientsOf } from './comments-mail.mjs'
import { failureCode, mailStyles, relaySettings, smtpTransport } from './mail.mjs'
import { mask, urlPassword } from './masking.mjs'
import { connectTask, taskSession } from './server-task.mjs'

/** @typedef {ReturnType<typeof taskSession>} Session */

/** Un auteur encore membre mais sans nom de profil ni de compte, en français comme le reste de l'email. */
const UNNAMED_AUTHOR = 'Un membre'

/**
 * Ce qui reste à envoyer, par personne et par organisation : chaque commentaire qui peut encore prévenir quelqu'un (un
 * fil ouvert, sur une page hors corbeille, de toute organisation, sauf un commentaire plus ancien que son organisation,
 * venu d'ailleurs par `org import` : `comment_digest_pending`, avec ce que lit
 * `recipientsOf` et les faits de `managersOf`), pour chacun de ses destinataires, sauf ceux qui l'ont déjà reçu
 * (`mailed_to`, de `comment_mail_items`).
 * @param {Session} session
 * @returns {Promise<Map<string, { orgId: string, userId: string, comments: any[] }>>}
 */
async function pendingByPerson(session) {
  const comments = await session((sql) => sql`select * from platform.comment_digest_pending()`)
  const pending = new Map()
  for (const comment of comments) {
    const already = new Set(comment.mailed_to)
    const recipients = recipientsOf({
      author: comment.author,
      mentions: comment.mentions,
      first: comment.first,
      threadAuthor: comment.thread_author,
      earlierAuthors: comment.earlier_authors,
      managers: managersOf({
        ownerKind: comment.owner_kind,
        ownerUser: comment.owner_user,
        admins: comment.admins,
        teamLeads: comment.team_leads,
        fullAccess: comment.full_access,
      }),
    })
    for (const userId of recipients.filter((person) => !already.has(person))) {
      const key = `${comment.org_id}:${userId}`
      const person = pending.get(key) ?? { orgId: comment.org_id, userId, comments: [] }
      person.comments.push(comment)
      pending.set(key, person)
    }
  }
  return pending
}

/**
 * Ce que l'envoi lit de plus, en cinq requêtes pour toutes les personnes : les membres (email ; son nom de profil, sinon
 * de compte, nul sinon, « Un membre » dans l'email, à la différence de `platform.member_directory`, qui retombe sur le
 * début de l'email ; dernier email), qui lit encore quelle page (`platform.node_level_of`, le niveau que la RLS des
 * commentaires applique : 1 au moins), de qui l'assistant a lu quel commentaire tel qu'il est écrit
 * (`comment_assistant_reads`), qui l'a marqué lu elle-même (`comment_reads`), et chaque organisation (nom, logo, adresses).
 * @param {Session} session
 * @param {{ orgId: string, userId: string, comments: any[] }[]} people
 */
async function readFacts(session, people) {
  const orgIds = [...new Set(people.map((person) => person.orgId))]
  const authors = people.flatMap((person) => person.comments.map((comment) => comment.author)).filter((author) => author !== null)
  const personIds = [...new Set([...people.map((person) => person.userId), ...authors])]
  const pairs = [...new Set(people.flatMap((person) => person.comments.map((comment) => `${comment.node_id}:${person.userId}`)))].map((pair) => pair.split(':'))
  const commentIds = [...new Set(people.flatMap((person) => person.comments.map((comment) => comment.id)))]
  const [members, reading, assistantReading, personReading, orgs] = await session((sql) =>
    Promise.all([
      sql`select * from platform.comment_digest_members(${orgIds}::uuid[], ${personIds}::uuid[])`,
      sql`select * from platform.comment_digest_readers(${pairs.map(([nodeId]) => nodeId)}::uuid[], ${pairs.map(([, userId]) => userId)}::uuid[])`,
      sql`select * from platform.comment_digest_assistant_reads(${commentIds}::uuid[])`,
      sql`select * from platform.comment_digest_person_reads(${commentIds}::uuid[])`,
      sql`select * from platform.comment_digest_orgs(${orgIds}::uuid[])`,
    ]),
  )
  return {
    members: new Map(members.map((member) => [`${member.org_id}:${member.user_id}`, member])),
    reads: new Set(reading.map((row) => `${row.node_id}:${row.user_id}`)),
    assistantReads: new Set(assistantReading.map((row) => `${row.comment_id}:${row.user_id}`)),
    personReads: new Map(personReading.map((row) => [`${row.comment_id}:${row.user_id}`, row.on_screen])),
    orgs: new Map(orgs.map((org) => [org.id, org])),
  }
}

/**
 * Le nom d'un auteur dans l'email : son nom d'annuaire, « Un membre » pour un membre sans nom (jamais le début de son
 * email), nul pour une personne qui n'est plus membre (« Ancien membre » du modèle).
 * @param {Map<string, { name: string | null }>} members
 * @param {string} orgId
 * @param {string | null} author
 */
function authorName(members, orgId, author) {
  const member = author === null ? undefined : members.get(`${orgId}:${author}`)
  if (!member) return null
  return member.name ?? UNNAMED_AUTHOR
}

/**
 * Prend l'heure d'une personne : `comment_mails` passe à `now` si son dernier email laisse partir le suivant
 * (`dueBefore`), en une instruction. Faux : un autre passage vient de la servir, elle n'est plus membre, ou son
 * organisation vient d'être supprimée ; rien ne part, et le passage continue. C'est ce qui tient « un par heure » entre deux commandes lancées ensemble.
 */
async function claimHour(session, { orgId, userId }, now) {
  const [row] = await session((sql) => sql`select platform.comment_digest_claim(${orgId}::uuid, ${userId}::uuid, ${now}::timestamptz, ${dueBefore(now)}::timestamptz) as claimed`)
  return row.claimed
}

/**
 * Un envoi en échec : l'heure de la personne revient à ce qu'elle était (ses commentaires partiront au passage
 * suivant, aucun n'est marqué), et l'échec s'écrit au journal de l'équipe plateforme, la personne par son identifiant,
 * l'erreur par son seul code (`failureCode`) : ni adresse, ni message du relais. Rien pour une organisation supprimée
 * pendant l'envoi.
 */
async function recordFailure(session, { person, previous, now, error, started }) {
  const { orgId, userId } = person
  await session(
    (sql) => sql`
      select platform.comment_digest_failed(${orgId}::uuid, ${userId}::uuid, ${now}::timestamptz, ${previous}::text::timestamptz, ${failureCode(error)}::text, ${Date.now() - started}::integer)`,
  )
}

/**
 * Marque les commentaires envoyés à une personne. Un commentaire supprimé entre-temps, ou une personne qui n'est plus
 * membre, n'écrit aucune ligne (lecture jointe, jamais une clé refusée) ; un commentaire déjà marqué reste tel quel.
 * Rend le nombre de commentaires marqués.
 * @returns {Promise<number>}
 */
async function markSent(session, { orgId, userId }, commentIds, now) {
  const [row] = await session((sql) => sql`select platform.comment_digest_mark(${orgId}::uuid, ${userId}::uuid, ${commentIds}::uuid[], ${now}::timestamptz) as marked`)
  return row.marked
}

/**
 * Le service : un passage. Pour chaque personne qui a des commentaires à recevoir, lisibles par elle aujourd'hui, qu'elle
 * n'a pas marqués lus, que son assistant n'a pas lus ou qui la mentionnent, et dont l'heure est passée : un email, puis ses commentaires marqués. Rend le compte du passage ; un échec d'envoi est
 * compté et nommé sur `printError`, jamais levé. `session` : la transaction de chaque geste (`taskSession`) ; `send` :
 * l'envoi par le relais, ou un transport de capture ; `styles` : l'habillage aux couleurs de l'hôte (`mailStyles`), le
 * neutre sans lui.
 * @param {{ session: Session, send: (mail: { to: string, subject: string, text: string, html: string }) => Promise<unknown>,
 *   now: Date, printError: (line: string) => void, styles?: ReturnType<typeof mailStyles> }} deps
 * @returns {Promise<{ mails: number, comments: number, failures: number }>}
 */
export async function notifyComments({ session, send, now, printError, styles }) {
  const report = { mails: 0, comments: 0, failures: 0 }
  const people = [...(await pendingByPerson(session)).values()]
  if (people.length === 0) return report
  const { members, reads, assistantReads, personReads, orgs } = await readFacts(session, people)
  const withoutAddress = new Set()
  for (const person of people) {
    const member = members.get(`${person.orgId}:${person.userId}`)
    const org = orgs.get(person.orgId)
    // Ce qu'elle a marqué lu à l'écran ne part pas ; ce que son assistant a lu ou marqué non plus, sauf une mention directe.
    const told = (/** @type {any} */ comment) =>
{
      const key = `${comment.id}:${person.userId}`
      return personReads.get(key) === true || ((personReads.has(key) || assistantReads.has(key)) && !comment.mentions.includes(person.userId))
    }
    const readable = person.comments.filter((comment) => reads.has(`${comment.node_id}:${person.userId}`) && !told(comment))
    if (!member?.email || !org || readable.length === 0 || !isDue(member.sent_at, now)) continue
    const origin = linkOrigin(org.hosts)
    if (origin === null) {
      withoutAddress.add(org.slug)
      continue
    }
    const lines = readable.map((comment) => ({
      title: comment.title,
      path: comment.path,
      threadId: comment.thread_id,
      author: authorName(members, person.orgId, comment.author),
      unnamed: comment.author !== null && members.get(`${person.orgId}:${comment.author}`)?.name === null,
      viaAssistant: comment.via_assistant,
      mentioned: comment.mentions.includes(person.userId),
      text: comment.text,
    }))
    const started = Date.now()
    if (!(await claimHour(session, person, now))) continue
    try {
      await send(commentsDigestMail({ to: member.email, orgName: org.name, logoUrl: org.logo_url, origin, lines, styles }))
    } catch (error) {
      await recordFailure(session, { person, previous: member.sent_at_text, now, error, started })
      report.failures += 1
      printError(`comments notify : envoi en échec pour une personne de ${org.slug} (${failureCode(error)}) ; ses commentaires partiront au passage suivant.`)
      continue
    }
    const marked = await markSent(session, person, readable.map((comment) => comment.id), now)
    if (marked === 0) {
      printError(`comments notify : email parti pour une personne de ${org.slug}, aucun commentaire marqué comme envoyé (supprimés entre-temps, ou base occupée) : ceux qui restent repartiront dans son prochain email.`)
    }
    report.mails += 1
    report.comments += readable.length
  }
  for (const slug of withoutAddress) printError(`comments notify : l'organisation ${slug} n'a aucune adresse (org_domains) : ses commentaires attendent.`)
  return report
}

const UNREADABLE_RELAY = "comments notify : PLATFORM_SMTP_URL n'est pas une adresse smtp:// ou smtps:// lisible"

/**
 * La commande. `role` : le rôle de la connexion (`taskDbUrl`) ; `connect` : le client postgres.js ; `transport` : le
 * relais ; `now` : l'heure du passage (ces trois remplacés par les tests). Rend le code de sortie : 0 passage fait, ou
 * hôte sans relais (dit, rien n'est marqué) ; 1 un envoi en échec, relais illisible, base injoignable.
 * @param {{ dbUrl: string, role?: 'server' | 'admin', env: Record<string, string | undefined>, print: (line: string) => void, printError: (line: string) => void,
 *   connect?: typeof postgres, transport?: { sendMail(message: object): Promise<unknown> }, now?: Date }} options
 */
export async function commentsNotifyCommand({ dbUrl, role = 'server', env, print, printError, connect = postgres, transport, now = new Date() }) {
  const relay = relaySettings(env)
  if ('missing' in relay) {
    print(`comments notify : aucun relais d'envoi (${relay.missing.join(', ')} absente(s) de l'environnement) : aucun email envoyé, rien n'est marqué comme envoyé.`)
    return 0
  }
  const smtp = 'unreadable' in relay ? null : (transport ?? smtpTransport(relay.url))
  if ('unreadable' in relay || !smtp) {
    printError(UNREADABLE_RELAY)
    return 1
  }
  const secrets = [urlPassword(dbUrl), urlPassword(relay.url)]
  const sql = connectTask(connect, { url: dbUrl, role, name: 'oto-platform comments notify' })
  try {
    const report = await notifyComments({ session: taskSession(sql, role), send: (mail) => smtp.sendMail({ ...mail, from: relay.from }), now, printError, styles: mailStyles(env) })
    print(`comments notify : ${report.mails} email(s) envoyé(s), ${report.comments} commentaire(s), ${report.failures} échec(s).`)
    return report.failures > 0 ? 1 : 0
  } catch (error) {
    printError(mask(`comments notify : ${error?.message ?? error}`, secrets))
    return 1
  } finally {
    await sql.end({ timeout: 5 }).catch((error) => printError(mask(`comments notify : connexion mal fermée : ${error?.message ?? error}`, secrets)))
  }
}
