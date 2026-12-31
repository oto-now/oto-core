/**
 * Le dossier d'un export d'organisation : ses noms, son manifeste et sa notice, partagés par `org export`, qui l'écrit,
 * et `org import`, qui le lit. Un seul format, une seule version.
 */
import { organisationHostedNote, personSendsNote, unreadableNote } from './hosted-sends.mjs'
import { PRIVATE_FIELDS } from './org-fields.mjs'
import { EXPORTED, INSIDE, LEFT } from './org-map.mjs'

export const FORMAT = 'oto-organisation'
export const FORMAT_VERSION = 1

export const MANIFEST = 'manifeste.json'
export const NOTICE = 'LISEZ-MOI.md'
export const PEOPLE = 'personnes.jsonl'
/** La description des champs, écrite par `org-format.mjs`. */
export const CHAMPS = 'CHAMPS.md'
/** Les envois d'une personne depuis des comptes hébergés, dans son archive seule. */
export const SENDS = 'envois.jsonl'
/** @param {string} table */
export const tableFile = (table) => `donnees/${table}.jsonl`
/** @param {string} id */
export const objectFile = (id) => `fichiers/${id}`

/** Ce que le manifeste et la notice disent des secrets, mot pour mot. */
export const SECRETS_NOTE = 'Les secrets enregistrés par oto n’y sont pas ; ceux écrits dans vos contenus y sont, changez-les.'

const ADDRESS_NOTE =
  'L’adresse d’une page ne dit que des dossiers de cet export : celle d’une page rangée sous un dossier qui n’y est pas commence après lui. Une adresse qu’une personne a écrite, dans une page, un commentaire, un retour ou une demande, y reste telle que ses lecteurs la voient.'

/** Les fichiers que la carte ne prend pas (`ONLY`, et ceux qui ne sont dans aucune page), dits au manifeste et dans la notice. */
const FILES_NOTE = 'Les fichiers temporaires, déposés pour un envoi sans être rangés dans une page, et les fichiers dont l’envoi n’est pas allé au bout.'

const JOURNAL_NOTE =
  'Le journal dit la date, la personne, l’outil, la fonction, la réussite et la durée. Une méthode qui finit par « :started » est un appel commencé dont la fin n’est pas connue. Les arguments n’y sont pas, car ils peuvent citer un contenu privé. Ni les textes d’erreur, ni l’appareil n’y sont ; la page visée n’y est que si elle est dans cet export. Une page partagée sans avoir changé d’adresse garde les lectures du temps où elle était privée : rien ne date ce partage.'

/** Dans l'archive d'une personne : ce que son journal porte, et ses limites. @param {boolean} member */
const ownJournalNote = (member) =>
  `\`${tableFile('journal')}\` porte vos propres appels, aussi loin que le service les garde. ${
    member
      ? 'Le champ `args` donne ce que vous, ou votre assistant, avez demandé, tel que le service l’a gardé. Une demande de plus de 2 048 caractères n’y est pas : `_truncated` le dit. À la place d’une valeur, `[masked]` : son nom indique un secret, ou elle est trop imbriquée ; `[personal]` : une donnée personnelle ; `[withheld]` : une valeur que le service n’a pas gardée ; `[unknown]` et `[unreadable]` : un nom que le service ne connaît pas, ou qui n’avait pas la forme attendue. Nous avons retiré la phrase qui ouvre une conversation, les mots d’une recherche, le code de la conversation, et ce que le service ajoute à une ligne : l’effet de l’appel, la personne qui a partagé le compte, le coût, le travail lancé et le motif d’un refus. Les appels que l’application a faits en votre nom y sont, sans leur contenu. Une demande peut reprendre un contenu de l’organisation et des données d’autres personnes : destinataires, messages, fiches. Ne la transmettez pas sans y penser.'
      : 'Vous n’êtes plus membre de l’organisation : le contenu de vos demandes, qui peut reprendre le sien, n’y est pas.'
  } Les réponses reçues ne sont pas gardées.`

/** Dans l'archive d'une personne : ses favoris et ce que son assistant a lu, et ce qui n'y est pas. @param {boolean} member */
const ownListsNote = (member) =>
  member
    ? `\`${tableFile('node_favorites')}\`, \`${tableFile('comment_reads')}\` et \`${tableFile('comment_assistant_reads')}\` portent vos favoris, les fils de commentaires que vous avez marqués lus ou non lus, et ce que votre assistant a lu des commentaires, avec l’adresse et le titre de chaque contenu. Seuls y sont les contenus que vous lisez encore à la date de l’export, hors corbeille ; l’adresse d’un contenu qui n’est pas à vous ne dit que des dossiers que vous lisez. Ces trois fichiers sont là pour être lus : aucun import ne les reprend.`
    : 'Vous n’êtes plus membre de l’organisation : vos favoris, les fils que vous aviez marqués, et ce que votre assistant avait lu des commentaires, ont été effacés à votre départ.'

const USAGE_NOTE =
  'Le relevé de consommation nomme, pour chaque appel, la personne, le connecteur, la fonction et la date. Il ne dit ni le destinataire ni le contenu. Seuls y sont les appels servis par une clé de l’instance et comptés, avec l’unité, la quantité et l’état. Il ne porte aucun montant : vos factures se téléchargent à part. Un appel encore en cours n’a pas de quantité ; un compte personnel n’y est pas désigné.'

/**
 * @typedef {{ sha256: string, octets: number }} Sealed
 * @typedef {object} Contents  ce qu'un dossier contient
 * @property {'organisation' | 'espace-prive'} kind
 * @property {{ id: string, slug: string, name: string }} org
 * @property {string | null} person  la personne d'un espace privé
 * @property {boolean} member  cette personne est encore membre
 * @property {string} snapshot  la date de l'instantané
 * @property {Record<string, number>} rows
 * @property {number} people
 * @property {Record<string, Sealed>} files
 * @property {{ id: string, name: string }[]} missing  les fichiers joints que le stockage n'a pas rendus
 * @property {number} secretShapes
 * @property {string} contact  où écrire à l'équipe de l'instance
 * @property {{ nodes: number, accounts: number, feedback: number }} left
 * @property {import('./hosted-sends.mjs').HostedConnector[]} hosted  les connecteurs à comptes hébergés que l'hôte a ouverts
 * @property {import('./hosted-sends.mjs').SendsList | null} sends  la liste des envois d'une personne ; `null` : aucune
 */

/**
 * Ce qu'une archive laisse d'une table, à l'intérieur de ses colonnes compris, et pourquoi. L'archive d'une personne porte
 * des champs que l'autre laisse (`PRIVATE_FIELDS`), vides, donc laissés, si elle n'est plus membre.
 * @param {import('./org-map.mjs').ExportedTable} table @param {Contents['kind']} [kind] @param {boolean} [member]
 * @returns {Record<string, string>}
 */
export function leftOf(table, kind, member = true) {
  const own = kind === 'espace-prive' && member ? (PRIVATE_FIELDS[table.name] ?? {}) : {}
  return Object.fromEntries(Object.entries({ ...table.excluded, ...INSIDE[table.name] }).filter(([name]) => !(name in own)))
}

/** Les colonnes laissées de chaque table écrite. */
function leftColumns(/** @type {Contents} */ { rows, kind, member }) {
  const all = EXPORTED.filter((table) => table.name in rows).map((table) => /** @type {const} */ ([table.name, leftOf(table, kind, member)]))
  return Object.fromEntries(all.filter(([, left]) => Object.keys(left).length > 0))
}

/** @param {Contents} contents */
export function manifestOf(contents) {
  const whole = contents.kind === 'organisation'
  return {
    format: FORMAT,
    version: FORMAT_VERSION,
    contenu: contents.kind,
    instantane: contents.snapshot,
    organisation: { id: contents.org.id, slug: contents.org.slug, nom: contents.org.name },
    ...(whole ? {} : { personne: contents.person }),
    lignes: contents.rows,
    personnes: contents.people,
    ...(contents.sends ? { envois: contents.sends.lines.length, destinataires_illisibles: contents.sends.unreadable } : {}),
    secrets: { avis: SECRETS_NOTE, formes_reconnues_dans_les_contenus: contents.secretShapes },
    ...(whole
      ? {
          laisse: {
            espaces_prives: contents.left.nodes,
            comptes_personnels: contents.left.accounts,
            retours_non_montres: contents.left.feedback,
            fichiers: FILES_NOTE,
            tables: LEFT,
          },
          journal: JOURNAL_NOTE,
          consommation: USAGE_NOTE,
        }
      : {}),
    colonnes_laissees: leftColumns(contents),
    fichiers_absents_du_stockage: contents.missing.map(({ id }) => id),
    fichiers: contents.files,
  }
}

/** Ce que chaque table contient, pour un lecteur qui ne connaît pas oto. @type {Record<string, string>} */
export const ABOUT = {
  orgs: 'l’organisation et ses réglages',
  org_domains: 'ses adresses',
  second_factor_orgs: 'l’exigence du second facteur',
  teams: 'les équipes',
  members: 'les membres et leur rôle',
  member_exclusions: 'les personnes retirées',
  team_members: 'qui est dans quelle équipe',
  private_connectors: 'les connecteurs privés',
  private_connector_versions: 'leurs définitions, version par version',
  private_connector_applications: 'l’application que chacun utilise, sans son secret',
  host_apis: 'l’API de l’organisation : adresse et description',
  accounts: 'les comptes de connecteur, sans leur clé',
  nodes: 'les pages, dossiers, procédures et tableaux (titre, adresse, propriétaire), corbeille comprise',
  node_origins: 'dates et auteurs d’origine des pages reprises d’un autre outil',
  files: 'les fichiers joints : nom, type, page ; leurs octets sont dans `fichiers/<id>`',
  node_drafts: 'les brouillons en cours',
  blocks: 'le contenu des pages et les lignes des tableaux (type « row »)',
  row_origins: 'dates et auteurs d’origine des lignes reprises',
  node_versions: 'les versions publiées',
  node_aliases: 'les anciennes adresses des pages',
  links: 'les liens entre les pages',
  citations: 'les sources des pages : une page, un fichier joint ou une adresse',
  comment_threads: 'les fils de commentaires',
  comments: 'les commentaires',
  access_rules: 'les règles d’accès',
  node_shares: 'les liens publics, sans leur jeton',
  account_share_events: 'l’historique des partages de comptes',
  connector_activations: 'les connecteurs ouverts',
  provider_authorizations: 'les prestataires autorisés',
  connector_seats: 'les places des connecteurs',
  invitations: 'les invitations',
  invitation_teams: 'les équipes de chaque invitation',
  platform_grants: 'les accès à l’organisation ouverts dans l’application à l’équipe qui exploite le service ; l’administration technique du serveur et de la base n’y figure pas',
  sim_outbox: 'les envois simulés',
  feedback: 'les retours envoyés',
  usage_ledger: 'le relevé de consommation des connecteurs, sans montant',
  node_views: 'les consultations : le total par page et par jour, si trois personnes au moins l’ont lue ce jour-là, sans dire qui',
  node_favorites: 'vos favoris : les contenus que vous avez placés en tête de votre menu, visibles de vous seul',
  comment_assistant_reads: 'ce que votre assistant a lu des commentaires : le fil, la page et les dates, visibles de vous seul',
  comment_reads: 'les fils de commentaires que vous avez marqués lus ou non lus : le fil, la page et les dates',
  journal: 'le journal des appels, aussi loin que le service le garde, sans les réponses reçues',
}

export const SENDS_ABOUT =
  'les envois faits depuis vos comptes reliés, par vous ou par une personne à qui vous les avez partagés (« par »), et les vôtres depuis un compte partagé avec vous'

/** Les fichiers joints que le stockage n'a plus, nommés en tête de la notice : leur ligne est là, pas leur contenu. */
function missingLines(/** @type {Contents} */ { missing }) {
  if (missing.length === 0) return []
  const plain = (/** @type {string} */ name) => name.replace(/[\s`]+/g, ' ')
  return ['## Fichiers joints manquants', `Cet export est incomplet : ${missing.length} fichier(s) joint(s) manquent, leur contenu n’est plus dans notre stockage.`, missing.map(({ id, name }) => `- \`${plain(name)}\` (${id})`).join('\n')]
}

/** @param {Contents} contents */
export function noticeOf(contents) {
  const whole = contents.kind === 'organisation'
  const { left, sends } = contents
  const hostedNote = whole ? organisationHostedNote(contents.hosted) : null
  const absent = whole
    ? [
        `- Les espaces privés (${left.nodes}) et les comptes personnels (${left.accounts}) : ils appartiennent à l’usage de chaque personne, qui peut demander le sien à ${contents.contact}.`,
        ...(left.feedback > 0 ? [`- ${left.feedback} retour(s) envoyé(s) à l’équipe d’oto, que vos administrateurs ne voient pas. Chaque personne peut demander les siens.`] : []),
        ...(hostedNote ? [`- ${hostedNote}`] : []),
        `- ${FILES_NOTE}`,
        ...Object.entries(LEFT).map(([name, reason]) => `- \`${name}\` : ${reason}.`),
      ]
    : ['- Le contenu partagé de l’organisation : il est dans l’export de l’organisation.', `- ${FILES_NOTE}`]
  return `${[
    `# ${contents.org.name} : ${whole ? 'export de l’organisation' : 'export d’un espace privé'}`,
    `Vos données telles qu’elles étaient le ${contents.snapshot}, à un seul et même instant.${whole ? '' : ' Ce dossier se remet à sa personne, à elle seule.'}`,
    `**${SECRETS_NOTE}** Les fichiers joints ne sont pas examinés : ils peuvent en porter aussi.`,
    ADDRESS_NOTE,
    ...(sends ? [personSendsNote(contents.hosted, contents.contact)] : []),
    ...(sends && sends.unreadable > 0 ? ['## Destinataires manquants', unreadableNote(sends.unreadable)] : []),
    ...missingLines(contents),
    '## Lire ce dossier',
    'Chaque fichier de `donnees/` porte une table : une ligne, un enregistrement, au format JSON (UTF-8). Un éditeur de texte les ouvre, et la plupart des outils de données les lisent. Les dates sont en temps universel. `CHAMPS.md` explique chaque champ de chaque fichier.',
    '`personnes.jsonl` donne le nom et l’adresse derrière chaque identifiant de personne ; une personne partie n’a que son identifiant. `fichiers/` porte les fichiers joints, nommés par leur identifiant : leur vrai nom est dans `donnees/files.jsonl`. `manifeste.json` donne le nombre de lignes et l’empreinte SHA-256 de chaque fichier.',
    [...Object.entries(contents.rows).map(([name, count]) => `- \`${tableFile(name)}\` : ${ABOUT[name]} (${count})`), ...(sends ? [`- \`${SENDS}\` : ${SENDS_ABOUT} (${sends.lines.length})`] : [])].join('\n'),
    '## Ce qui n’y est pas',
    absent.join('\n'),
    ...(whole ? [JOURNAL_NOTE, USAGE_NOTE] : [ownJournalNote(contents.member), ownListsNote(contents.member)]),
    whole
      ? `Ce dossier contient des données personnelles : noms, adresses, activité de vos membres. Gardez-le en lieu sûr et limitez qui peut l’ouvrir. Vos factures se téléchargent à part. Une question, ou un manque : ${contents.contact}.`
      : `Ce dossier contient des données personnelles. Gardez-le en lieu sûr. Une question, ou un manque : ${contents.contact}.`,
  ].join('\n\n')}\n`
}
