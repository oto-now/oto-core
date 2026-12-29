/**
 * L'email groupé des commentaires d'une page (parcours 5.4), en fonctions pures : qui un commentaire prévient, quand
 * une personne peut recevoir son email suivant, l'adresse d'où s'ouvrent ses liens, et le modèle en français (objet,
 * texte, HTML, un bloc par page commentée) à la marque de l'organisation. La partie base et l'envoi sont dans `comments-notify.mjs`. En `.mjs`
 * sous `cli/` : la commande de l'hôte les charge sans compilation, ce qu'elle ne peut pas d'un module de `server/`.
 * Sans ce module, la règle « un email par personne et par heure » et le choix des destinataires ne se testeraient que
 * sur une base.
 */
import { escapeHtml, httpsLogo, MAIL_STYLES } from './mail.mjs'

/** Un email par personne et par heure au plus. */
export const MAIL_WINDOW_MS = 60 * 60 * 1000

/**
 * Ce que la fenêtre tolère : la tâche horaire de l'hôte ne part jamais deux fois au même instant de l'heure, et sans
 * tolérance un passage lancé une seconde plus tôt que le précédent repousserait l'email d'une heure entière.
 */
export const WINDOW_SLACK_MS = 5 * 60 * 1000

/** Longueur de l'extrait d'un commentaire dans l'email. */
export const EXCERPT_CHARS = 200

/** Longueur d'un titre de page, et du nom de l'organisation, dans l'objet de l'email. */
export const SUBJECT_NAME_CHARS = 80

/**
 * Le paramètre d'adresse qui ouvre un fil à l'arrivée sur sa page : `COMMENT_THREAD_PARAM` de `schemas/comments.ts`,
 * que la commande ne charge pas (un test tient l'égalité).
 */
export const THREAD_PARAM = 'fil'

/**
 * @typedef {object} NotifiedComment
 * @property {string | null} author  son auteur, nul quand la personne est oubliée
 * @property {readonly string[]} mentions  les personnes qu'il mentionne
 * @property {boolean} first  le premier commentaire de son fil : un nouveau fil
 * @property {string | null} threadAuthor  l'auteur du fil
 * @property {readonly string[]} earlierAuthors  les auteurs des commentaires qui le précèdent dans le fil
 * @property {readonly string[]} managers  ceux qui gèrent la page (`managersOf`)
 */

/**
 * @typedef {object} PageManagerFacts
 * @property {string | null} ownerKind  le propriétaire effectif de la page : `org`, `team`, `user`, nul s'il est introuvable
 * @property {string | null} ownerUser  la personne d'un espace personnel
 * @property {readonly string[]} admins  les administrateurs de l'organisation
 * @property {readonly string[]} teamLeads  les responsables de l'équipe propriétaire ; vide sans équipe
 * @property {readonly string[]} fullAccess  les personnes qu'une règle « Accès complet » posée sur la page ou un ancêtre
 *   vise, elles, leur équipe ou toute l'organisation
 */

/**
 * Ceux qui gèrent une page, chacun une fois, par son propriétaire : les administrateurs pour Tout le monde, les
 * responsables pour un dossier d'équipe, la personne pour son espace ; avec eux, qui a reçu l'Accès complet sur la page ou
 * un ancêtre. Pas tous ceux qui l'écrivent : une page de Tout le monde ouverte en écriture préviendrait toute
 * l'organisation à chaque fil. Un administrateur ne gère ici un dossier d'équipe que par une règle. Les faits se lisent
 * en SQL par chaque lecteur (`comments-notify.mjs`, `server/comments/followed.ts`), la règle est ici seule.
 * @param {PageManagerFacts} facts
 * @returns {string[]}
 */
export function managersOf(facts) {
  const byOwner = facts.ownerKind === 'org' ? facts.admins : facts.ownerKind === 'team' ? facts.teamLeads : facts.ownerKind === 'user' && facts.ownerUser !== null ? [facts.ownerUser] : []
  return [...new Set([...byOwner, ...facts.fullAccess])]
}

/**
 * Les personnes qu'un commentaire prévient, chacune une fois : celles qu'il mentionne ; pour une réponse, l'auteur du
 * fil et ceux qui y ont déjà écrit ; pour un nouveau fil, ceux qui gèrent la page (`managersOf`). Jamais son auteur. Un
 * commentaire écrit par un assistant prévient comme un autre. Qui lit encore la page se décide à l'envoi, sur la base
 * (`comments-notify.mjs`).
 * @param {NotifiedComment} comment
 * @returns {string[]}
 */
export function recipientsOf(comment) {
  const concerned = comment.first ? comment.managers : [comment.threadAuthor, ...comment.earlierAuthors]
  return [...new Set([...comment.mentions, ...concerned])].filter((person) => person !== null && person !== comment.author)
}

/**
 * Une personne peut-elle recevoir un email à `now` ? Oui sans email précédent, ou quand le précédent a une heure
 * (`MAIL_WINDOW_MS`, à `WINDOW_SLACK_MS` près).
 * @param {Date | null} lastSentAt
 * @param {Date} now
 */
export function isDue(lastSentAt, now) {
  return lastSentAt === null || lastSentAt.getTime() <= dueBefore(now).getTime()
}

/**
 * L'instant avant lequel un email précédent laisse partir le suivant à `now`.
 * @param {Date} now
 * @returns {Date}
 */
export function dueBefore(now) {
  return new Date(now.getTime() - MAIL_WINDOW_MS + WINDOW_SLACK_MS)
}

/** Une adresse du poste de développement (`localhost`, `*.localhost`), la seule servie en `http:`. */
const isLocal = (/** @type {string} */ host) => host === 'localhost' || host.endsWith('.localhost')

/**
 * L'origine des liens d'un email, parmi les adresses de l'organisation (`org_domains`) : une adresse de confiance,
 * jamais un en-tête de requête (`security-patterns.md § XSS Prevention`) ; une adresse qui n'est pas du poste de
 * développement d'abord, puis l'ordre alphabétique (les deux derniers critères de `reachableHost`,
 * `server/organisations.ts`), en `https:` hors du poste. `null` sans adresse : aucun lien ne se bâtit.
 * @param {readonly string[]} hosts
 * @returns {string | null}
 */
export function linkOrigin(hosts) {
  const [host] = [...hosts].sort((a, b) => Number(isLocal(a)) - Number(isLocal(b)) || a.localeCompare(b))
  return host === undefined ? null : `${isLocal(host) ? 'http' : 'https'}://${host}`
}

/**
 * Un texte sur une ligne, blancs réduits, `max` caractères au plus, « … » compris quand il est coupé, jamais au milieu
 * d'une paire de substitution (la règle de `clip`, `server/journal.ts`, que la commande ne charge pas).
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function clipLine(text, max) {
  const plain = text.replace(/\s+/g, ' ').trim()
  if (plain.length <= max) return plain
  const end = max - 1
  const last = plain.charCodeAt(end - 1)
  return `${plain.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end)}…`
}

/**
 * L'extrait d'un commentaire : son texte brut, blancs réduits, `EXCERPT_CHARS` caractères au plus (`clipLine`).
 * @param {string} text
 * @returns {string}
 */
export function excerpt(text) {
  return clipLine(text, EXCERPT_CHARS)
}

/**
 * @typedef {object} DigestLine
 * @property {string} title  le titre de la page
 * @property {string} path  son chemin
 * @property {string} threadId  le fil du commentaire, que le lien ouvre sur la page
 * @property {string | null} author  le nom de l'auteur du commentaire, nul quand il n'est plus membre
 * @property {boolean} viaAssistant  écrit par l'assistant de son auteur
 * @property {boolean} [unnamed]  son auteur est un membre sans nom (`author` le dit « Un membre »)
 * @property {boolean} mentioned  le commentaire mentionne la personne qui reçoit l'email
 * @property {string} text  le texte du commentaire
 */

/**
 * L'auteur tel que l'écran le nomme : « Ancien membre » sans nom, « Assistant de <nom> » pour un assistant,
 * « Assistant d'un membre » pour celui d'un membre sans nom.
 */
function authorLabel(/** @type {DigestLine} */ line) {
  const name = line.author ?? 'Ancien membre'
  if (!line.viaAssistant) return name
  return line.unnamed ? "Assistant d'un membre" : `Assistant de ${name}`
}

/**
 * L'adresse qui ouvre une page sur un de ses fils : `<origine>/n/<chemin>?fil=<identifiant>`. La page ouvre le panneau
 * des commentaires sur ce fil, sur un téléphone comme sur un grand écran, lu ou non.
 * @param {string} origin
 * @param {string} path
 * @param {string} threadId
 */
export function threadUrl(origin, path, threadId) {
  const url = new URL(`/n/${path.split('/').map(encodeURIComponent).join('/')}`, origin)
  url.searchParams.set(THREAD_PARAM, threadId)
  return url.href
}

/**
 * @typedef {{ author: string, mentioned: boolean, quote: string }} DigestComment
 * @typedef {{ id: string, comments: DigestComment[] }} DigestThread
 * @typedef {{ title: string, path: string, threads: DigestThread[] }} DigestPage
 */

/**
 * Les commentaires d'un email réunis par page, puis par fil, dans l'ordre où chaque page et chaque fil paraissent
 * d'abord : une page commentée trois fois se lit en un bloc, et chacun de ses fils s'ouvre d'un lien.
 * @param {readonly DigestLine[]} lines
 * @returns {DigestPage[]}
 */
function byPage(lines) {
  /** @type {Map<string, { title: string, path: string, threads: Map<string, DigestThread> }>} */
  const pages = new Map()
  for (const line of lines) {
    const page = pages.get(line.path) ?? { title: line.title, path: line.path, threads: new Map() }
    const thread = page.threads.get(line.threadId) ?? { id: line.threadId, comments: [] }
    thread.comments.push({ author: authorLabel(line), mentioned: line.mentioned, quote: excerpt(line.text) })
    page.threads.set(line.threadId, thread)
    pages.set(line.path, page)
  }
  return [...pages.values()].map((page) => ({ ...page, threads: [...page.threads.values()] }))
}

/**
 * L'objet de l'email, qui nomme la page et l'organisation : pour un seul commentaire, son auteur, et s'il mentionne la
 * personne (« Léa Roux a commenté « Offre » · Acme », « Assistant de Léa Roux vous mentionne sur « Offre » · Acme ») ; sinon le compte et la première page
 * (« 3 nouveaux commentaires sur « Offre » et 1 autre page · Acme »). Titre et nom tenus sur une ligne,
 * `SUBJECT_NAME_CHARS` caractères chacun au plus.
 * @param {{ orgName: string, lines: readonly DigestLine[] }} input
 */
export function digestSubject({ orgName, lines }) {
  const pages = byPage(lines)
  const title = `« ${clipLine(pages[0].title, SUBJECT_NAME_CHARS)} »`
  const org = clipLine(orgName, SUBJECT_NAME_CHARS)
  if (lines.length === 1) {
    const [line] = lines
    const author = clipLine(authorLabel(line), SUBJECT_NAME_CHARS)
    return line.mentioned ? `${author} vous mentionne sur ${title} · ${org}` : `${author} a commenté ${title} · ${org}`
  }
  const others = pages.length - 1
  const where = others === 0 ? title : `${title} et ${others === 1 ? '1 autre page' : `${others} autres pages`}`
  return `${lines.length} nouveaux commentaires sur ${where} · ${org}`
}

/** Ce que dit le lien d'un fil : il ouvre la page sur ce fil, où ses commentaires se lisent et où l'on y répond. */
const openLabel = (/** @type {number} */ count) => (count === 1 ? 'Voir le commentaire et répondre' : 'Voir les commentaires et répondre')

/** L'auteur d'un commentaire dans l'email, et s'il mentionne la personne. */
const byLine = (/** @type {DigestComment} */ comment) => (comment.mentioned ? `${comment.author}, qui vous mentionne` : comment.author)

const STYLES = {
  title: 'margin:0 0 12px;font-size:17px;line-height:1.3',
  author: 'margin:0 0 4px;font-weight:bold',
}

/**
 * L'email groupé d'une personne, en français : l'objet (`digestSubject`), puis un bloc par page commentée (son titre,
 * puis pour chaque fil ses commentaires, chacun avec son auteur, s'il mentionne la personne, et un extrait de son
 * texte, et un bouton qui ouvre la page sur ce fil pour les voir et y répondre), au nom et au logo de l'organisation
 * (celui de la plateforme, `styles.logoUrl`, quand elle n'en a pas), aux couleurs de l'hôte (`styles`, `mailStyles` de
 * `mail.mjs` ; l'habillage neutre sans elles). Aucun contenu de la page n'y entre, et du commentaire son seul extrait ;
 * l'appelant n'y met que les pages que la personne lit (`comments-notify.mjs`). Fonction pure : le HTML échappe tout ce
 * qu'il reçoit.
 * @param {{ to: string, orgName: string, logoUrl: unknown, origin: string, lines: readonly DigestLine[], styles?: ReturnType<typeof import('./mail.mjs').mailStyles> }} input
 * @returns {{ to: string, subject: string, text: string, html: string }}
 */
export function commentsDigestMail({ to, orgName, logoUrl, origin, lines, styles = MAIL_STYLES }) {
  const count = lines.length
  const intro = `${count === 1 ? '1 nouveau commentaire vous concerne' : `${count} nouveaux commentaires vous concernent`} sur les pages de l'organisation ${orgName}.`
  const note = "Vous recevez au plus un email par heure : il réunit les commentaires arrivés depuis le précédent."
  const pages = byPage(lines).map((page) => ({
    ...page,
    threads: page.threads.map((thread) => ({ ...thread, url: threadUrl(origin, page.path, thread.id), open: openLabel(thread.comments.length) })),
  }))
  const text = [
    'Bonjour,',
    '',
    intro,
    '',
    ...pages.flatMap((page) => [
      page.title,
      ...page.threads.flatMap((thread) => [...thread.comments.map((comment) => `- ${byLine(comment)} : « ${comment.quote} »`), `${thread.open} : ${thread.url}`]),
      '',
    ]),
    note,
  ].join('\n')
  const logo = httpsLogo(logoUrl) ?? styles.logoUrl
  const html = [
    '<!doctype html>',
    '<html lang="fr">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>',
    `<body style="${styles.body}">`,
    `<div style="${styles.card}">`,
    // Le logo est décoratif : le nom de l'organisation le suit en titre, et le texte reste lisible images bloquées.
    logo ? `<img src="${escapeHtml(logo)}" alt="" height="40" style="display:block;height:40px;width:auto;max-width:200px;margin:0 0 24px">` : null,
    `<h1 style="margin:0 0 24px;font-size:22px;line-height:1.3">${escapeHtml(orgName)}</h1>`,
    '<p style="margin:0 0 16px">Bonjour,</p>',
    `<p style="margin:0 0 24px">${escapeHtml(intro)}</p>`,
    ...pages.flatMap((page) => [
      `<div style="${styles.section}">`,
      `<h2 style="${STYLES.title}">${escapeHtml(page.title)}</h2>`,
      ...page.threads.flatMap((thread, index) => [
        ...thread.comments.flatMap((comment) => [`<p style="${STYLES.author}">${escapeHtml(byLine(comment))}</p>`, `<p style="${styles.quote}">« ${escapeHtml(comment.quote)} »</p>`]),
        `<p style="margin:${index === page.threads.length - 1 ? '0' : '0 0 16px'}"><a href="${escapeHtml(thread.url)}" style="${styles.button}">${escapeHtml(thread.open)}</a></p>`,
      ]),
      '</div>',
    ]),
    `<p style="${styles.note}">${escapeHtml(note)}</p>`,
    '</div>',
    '</body>',
    '</html>',
  ]
    .filter((line) => line !== null)
    .join('\n')
  return { to, subject: digestSubject({ orgName, lines }), text, html }
}
