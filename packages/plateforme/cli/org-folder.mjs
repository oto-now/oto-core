/**
 * Le dossier d'un export d'organisation : ses noms, son manifeste et sa notice, partagés par `org export`, qui l'écrit,
 * et `org import`, qui le lit. Un seul format, une seule version.
 */
import { EXPORTED, LEFT } from './org-map.mjs'

export const FORMAT = 'oto-organisation'
export const FORMAT_VERSION = 1

export const MANIFEST = 'manifeste.json'
export const NOTICE = 'LISEZ-MOI.md'
export const PEOPLE = 'personnes.jsonl'
/** @param {string} table */
export const tableFile = (table) => `donnees/${table}.jsonl`
/** @param {string} id */
export const objectFile = (id) => `fichiers/${id}`

/** Ce que le manifeste et la notice disent des secrets, mot pour mot. */
export const SECRETS_NOTE = 'Les secrets enregistrés par oto n’y sont pas ; ceux écrits dans vos contenus y sont, changez-les.'

const JOURNAL_NOTE =
  'Les journaux disent la date, la personne, l’outil, la fonction, la réussite et la durée. Ni les arguments, ni les textes d’erreur, ni l’appareil n’y sont ; la page visée n’y est que si elle est dans cet export.'

/**
 * @typedef {{ sha256: string, octets: number }} Sealed
 * @typedef {object} Contents  ce qu'un dossier contient
 * @property {'organisation' | 'espace-prive'} kind
 * @property {{ id: string, slug: string, name: string }} org
 * @property {string | null} person  la personne d'un espace privé
 * @property {string} snapshot  la date de l'instantané
 * @property {Record<string, number>} rows
 * @property {number} people
 * @property {Record<string, Sealed>} files
 * @property {string[]} missing  les fichiers joints que le stockage n'a pas rendus
 * @property {number} secretShapes
 * @property {{ nodes: number, accounts: number, feedback: number }} left
 */

/** Les colonnes laissées de chaque table écrite, et leur raison. */
function leftColumns(/** @type {Contents} */ { rows }) {
  return Object.fromEntries(EXPORTED.filter((table) => table.name in rows && Object.keys(table.excluded).length > 0).map((table) => [table.name, table.excluded]))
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
    secrets: { avis: SECRETS_NOTE, formes_reconnues_dans_les_contenus: contents.secretShapes },
    ...(whole
      ? {
          laisse: {
            espaces_prives: contents.left.nodes,
            comptes_personnels: contents.left.accounts,
            retours_non_montres: contents.left.feedback,
            tables: LEFT,
          },
          journaux: JOURNAL_NOTE,
        }
      : {}),
    colonnes_laissees: leftColumns(contents),
    fichiers_absents_du_stockage: contents.missing,
    fichiers: contents.files,
  }
}

/** Ce que chaque table contient, pour un lecteur qui ne connaît pas oto. @type {Record<string, string>} */
const ABOUT = {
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
  files: 'les fichiers joints : nom, type, page ; leurs octets sont dans fichiers/<id>',
  node_drafts: 'les brouillons en cours',
  blocks: 'le contenu des pages et les lignes des tableaux (type « row »)',
  row_origins: 'dates et auteurs d’origine des lignes reprises',
  node_versions: 'les versions publiées',
  node_aliases: 'les anciennes adresses des pages',
  links: 'les liens entre les pages',
  comment_threads: 'les fils de commentaires',
  comments: 'les commentaires',
  access_rules: 'les règles d’accès',
  node_shares: 'les liens publics, sans leur jeton',
  account_share_events: 'l’historique des partages de comptes',
  connector_activations: 'les connecteurs ouverts',
  connector_seats: 'les places des connecteurs',
  invitations: 'les invitations',
  invitation_teams: 'les équipes de chaque invitation',
  platform_grants: 'les accès donnés à l’équipe de l’instance',
  sim_outbox: 'les envois simulés',
  feedback: 'les retours envoyés',
  journal: 'le journal des appels',
  admin_journal: 'le journal d’administration',
}

/** @param {Contents} contents */
export function noticeOf(contents) {
  const whole = contents.kind === 'organisation'
  const { left } = contents
  const absent = whole
    ? [
        `- Les espaces privés (${left.nodes}) et les comptes personnels (${left.accounts}) : ils sont à leurs personnes.`,
        ...(left.feedback > 0 ? [`- ${left.feedback} retour(s) envoyé(s) à l’équipe de l’instance, que vos administrateurs ne voient pas.`] : []),
        ...Object.entries(LEFT).map(([name, reason]) => `- \`${name}\` : ${reason}.`),
      ]
    : ['- Le contenu partagé de l’organisation : il est dans l’export de l’organisation.']
  return `${[
    `# ${contents.org.name} : ${whole ? 'export de l’organisation' : 'export d’un espace privé'}`,
    `Vos données telles qu’elles étaient le ${contents.snapshot}, à un seul et même instant.${whole ? '' : ' Ce dossier se remet à sa personne, à elle seule.'}`,
    `**${SECRETS_NOTE}**`,
    '## Lire ce dossier',
    'Chaque fichier de `donnees/` porte une table : une ligne, un enregistrement, au format JSON (UTF-8). Un tableur, un éditeur de texte ou n’importe quel langage les ouvre. Les dates sont en temps universel.',
    '`personnes.jsonl` donne le nom et l’adresse derrière chaque identifiant de personne ; une personne partie n’a que son identifiant. `fichiers/` porte les fichiers joints, nommés par leur identifiant : leur vrai nom est dans `donnees/files.jsonl`. `manifeste.json` donne le nombre de lignes et l’empreinte SHA-256 de chaque fichier.',
    Object.entries(contents.rows).map(([name, count]) => `- \`${tableFile(name)}\` : ${ABOUT[name]} (${count})`).join('\n'),
    '## Ce qui n’y est pas',
    absent.join('\n'),
    ...(whole ? [JOURNAL_NOTE] : []),
    ...(contents.missing.length > 0 ? [`${contents.missing.length} fichier(s) joint(s) manquent, absents du stockage : leurs identifiants sont dans le manifeste.`] : []),
  ].join('\n\n')}\n`
}
