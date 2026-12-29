/**
 * org-transfer — carte des tables de `platform` et fonctions pures de l'export-import d'une
 * organisation (E09-S04, H112) : contrôle du fichier, personnes citées, ordre des nœuds,
 * remplacement des identifiants, lots d'insertion, résumé. Rien n'écrit ici : `scripts/org-export.mjs`
 * et `scripts/org-import.mjs` parlent à la base. Pour le plafond de lignes d'ESLint, les arguments et
 * les variables vivent dans `org-transfer-args.mjs`, le plan d'import et l'empreinte dans
 * `org-transfer-plan.mjs`.
 *
 * Outillage du dépôt, à la connexion d'administration (ADR-006 § 3, E01-S10 AC-f4) : jamais importé
 * par le paquet ni par l'hôte.
 */
import { randomBytes, randomInt } from 'node:crypto'
import { UUID } from './env.mjs'

export const FORMAT = 'oto-platform-org-export'
export const VERSION = 1

/**
 * Politique d'une colonne qui désigne une personne absente de la cible : `sauter` (la ligne), `null`,
 * `auteur` (`--auteur-par-defaut`) ; `membre` : la ligne n'entre que si la personne est un membre
 * importé (`nodes_guard` refuse un espace personnel dont le propriétaire n'est pas membre).
 * @typedef {'sauter' | 'null' | 'auteur' | 'membre'} PersonPolicy
 */

/**
 * @typedef {object} TableSpec
 * @property {string} name
 * @property {boolean} journal  groupe journal : exporté et importé sur option (`--with-journal`)
 * @property {{ table: string, column: string } | null} parent  rattachement d'une table sans `org_id`
 * @property {string[]} key  clé primaire, ordre des lignes de l'export
 * @property {'uuid' | 'ctx' | 'sim' | null} newKey  clé fabriquée à l'import (null : composée de
 *   références, ou identité régénérée par la base)
 * @property {string[]} columns  colonnes exportées, une à une
 * @property {string[]} excluded  colonnes que la base calcule ou garde secrètes, jamais lues
 * @property {Record<string, string>} refs  clés remplacées : colonne → table désignée
 * @property {string[]} nullWhenSkipped  références remises à null quand leur cible est sautée
 * @property {Record<string, PersonPolicy>} people  colonnes de personne et leur politique
 * @property {{ column: string, value: string }} [only]  seules les lignes où la colonne vaut cette valeur
 *   s'exportent (fichiers joints : `ready`)
 * @property {string} [present]  seules les lignes où cette colonne n'est pas nulle s'exportent (fichiers : ceux d'un
 *   nœud ; un fichier en transit, sans nœud, n'est lisible que par son auteur et ne quitte jamais l'organisation)
 * @property {'connector' | 'account_id'} [notPrivate]  la colonne qui nomme un connecteur, ou un compte : les lignes d'un
 *   connecteur privé (clé `custom_<8 hex>`), ou d'un de ses comptes, ne s'exportent pas (`PRIVATE_CONNECTOR_KEY`)
 */

/** @returns {TableSpec} */
function table(name, spec) {
  return { journal: false, parent: null, key: ['id'], newKey: 'uuid', excluded: [], refs: {}, nullWhenSkipped: [], people: {}, ...spec, name }
}

const cols = (text) => text.split(' ')

/**
 * Ordre d'insertion = ordre du tableau (clés étrangères, déclencheurs d'E01-S04 et d'E01-S06).
 * `org_domains` est exportée, jamais importée (`--domain`) ; `platform_staff` n'est jamais exportée.
 * @type {TableSpec[]}
 */
export const TABLES = [
  table('orgs', { columns: cols('id slug name prefix brand settings flags rules_version created_at updated_at') }),
  table('org_domains', { key: ['host'], newKey: null, columns: cols('host org_id created_at'), refs: { org_id: 'orgs' } }),
  table('teams', {
    // `root_node_id` : le dossier de l'équipe, inséré après elle dans la même transaction (clé différée) ; un fichier d'avant
    // ne le porte pas, et l'équipe retrouve son dossier à l'adresse de son slug (`teams_root_sync`).
    columns: cols('id org_id slug name lead_user_id created_at root_node_id'),
    refs: { org_id: 'orgs', root_node_id: 'nodes' }, people: { lead_user_id: 'null' },
  }),
  table('members', {
    key: ['org_id', 'user_id'],
    newKey: null,
    columns: cols('org_id user_id role default_team_id profile created_at email name last_sign_in_at'),
    refs: { org_id: 'orgs', default_team_id: 'teams' },
    people: { user_id: 'sauter' },
  }),
  table('team_members', {
    parent: { table: 'teams', column: 'team_id' },
    key: ['team_id', 'user_id'],
    newKey: null,
    columns: cols('team_id user_id role created_at'),
    refs: { team_id: 'teams' },
    people: { user_id: 'sauter' },
  }),
  table('accounts', {
    columns: cols('id org_id connector owner_kind owner_team_id owner_user_id label status health mode created_at updated_at settings status_reason description access created_by'),
    notPrivate: 'connector',
    // Le secret, ce qui en dit l'état, le jeton d'un échange ou d'un consentement et ses droits accordés ne quittent
    // jamais la base : un compte importé se reconnecte par qui le gère.
    excluded: ['secret_ciphertext', 'secret_fields', 'secret_updated_at', 'secret_origin', 'token_ciphertext', 'token_expires_at', 'token_obtained_at', 'granted_scopes', 'linked_id', 'linked_at', 'terms_version', 'terms_accepted_at', 'terms_agreements'],
    refs: { org_id: 'orgs', owner_team_id: 'teams' },
    // Qui a ajouté le compte, absent de la cible : nul, jamais prêté à l'auteur par défaut, qui ne l'a pas ajouté.
    people: { owner_user_id: 'sauter', created_by: 'null' },
  }),
  table('nodes', {
    columns: cols(
      'id org_id parent_id path kind title summary status revision meta owner_kind owner_team_id owner_user_id created_by updated_by created_at updated_at position deleted_at',
    ),
    excluded: ['lpath', 'search_tsv'],
    refs: { org_id: 'orgs', parent_id: 'nodes', owner_team_id: 'teams' },
    people: { owner_user_id: 'membre', created_by: 'auteur', updated_by: 'auteur' },
  }),
  // Fichiers joints (E10-S02, ADR-016 § 8, AC-e4) : les lignes `ready` seules (un envoi en cours ne se transfère
  // pas) ; leurs octets vont dans `<fichier>.files/` (`org-transfer-files.mjs`). L'import leur donne un nouvel
  // identifiant, que `deepReplace` reporte dans le `file_id` des blocs et des instantanés. Un fichier en transit (sans
  // nœud, `expires_at` posé) ne s'exporte jamais : `expires_at`, nul sur toute ligne exportée, n'est pas lue. L'origine
  // part avec sa sorte, sa fonction, son auteur et sa date, que `files_origin` garde (une origine datée) ; ni sa
  // conversation, que `files_origin` vérifie avant l'import de `ctx`, ni la source d'une copie, qu'il relit sous les droits
  // d'un appelant que l'import n'a pas (et qui peut être un fichier en transit, jamais exporté).
  table('files', {
    columns: cols('id org_id node_id name mime size status created_by created_at origin_kind origin_function origin_by origin_at'),
    excluded: ['expires_at', 'origin_ctx', 'copied_from', 'transit_object'],
    refs: { org_id: 'orgs', node_id: 'nodes' },
    people: { created_by: 'null', origin_by: 'null' },
    only: { column: 'status', value: 'ready' },
    present: 'node_id',
  }),
  table('node_drafts', {
    parent: { table: 'nodes', column: 'node_id' },
    key: ['node_id'],
    newKey: null,
    columns: cols('node_id base_revision title summary kind meta created_by updated_by created_at updated_at'),
    refs: { node_id: 'nodes' },
    people: { created_by: 'auteur', updated_by: 'auteur' },
  }),
  // Deux lignes par bloc (`published`, `draft`) sous le même `id` : un seul nouvel uuid (`newIds`).
  table('blocks', {
    key: ['id', 'state'],
    columns: cols(
      'id state org_id node_id position type text data key provenance revision claimed_by claimed_by_user lease_until created_by updated_by created_at updated_at',
    ),
    excluded: ['search_tsv'],
    refs: { org_id: 'orgs', node_id: 'nodes' },
    people: { claimed_by_user: 'null', created_by: 'auteur', updated_by: 'auteur' },
  }),
  table('node_versions', {
    parent: { table: 'nodes', column: 'node_id' },
    key: ['node_id', 'revision'],
    newKey: null,
    columns: cols('node_id revision title summary kind meta blocks author created_at'),
    refs: { node_id: 'nodes' },
    people: { author: 'auteur' },
  }),
  table('node_aliases', {
    key: ['org_id', 'old_path'],
    newKey: null,
    columns: cols('org_id old_path node_id created_by created_at'),
    refs: { org_id: 'orgs', node_id: 'nodes' },
    people: { created_by: 'auteur' },
  }),
  table('links', {
    newKey: null,
    columns: cols('org_id source_node_id source_block_id target_path target_key target_node_id'),
    excluded: ['id'],
    refs: { org_id: 'orgs', source_node_id: 'nodes', source_block_id: 'blocks', target_node_id: 'nodes' },
    nullWhenSkipped: ['target_node_id'],
  }),
  // Les commentaires d'une page : un fil suit son nœud (un nœud sauté emporte ses fils, et un fil sauté ses commentaires,
  // `CASCADING` du plan) ; son bloc (`block_id`, sans clé étrangère) et les membres mentionnés (`mentions`) changent
  // d'identifiant avec les autres (`deepReplace`). Une personne absente de la cible laisse ses commentaires sans auteur.
  // Chaque table sur une ligne : le fichier est au plafond de lignes d'ESLint.
  table('comment_threads', { columns: cols('id org_id node_id block_id quote block_revision status resolved_by resolved_at created_by created_at'), refs: { org_id: 'orgs', node_id: 'nodes', block_id: 'blocks' }, people: { resolved_by: 'null', created_by: 'null' } }),
  table('comments', { columns: cols('id org_id thread_id author text mentions created_at edited_at to_assistant via_assistant'), refs: { org_id: 'orgs', thread_id: 'comment_threads' }, people: { author: 'null' } }),
  table('access_rules', {
    columns: cols('id org_id node_id account_id subject_team_id subject_user_id level created_by created_at subject_org'),
    refs: { org_id: 'orgs', node_id: 'nodes', account_id: 'accounts', subject_team_id: 'teams' },
    people: { subject_user_id: 'sauter', created_by: 'auteur' },
    notPrivate: 'account_id',
  }),
  // Liens publics (E05-S10, ADR-013) : le jeton est un secret, jamais exporté ; l'import en tire un neuf
  // (défaut de la colonne) et pose le lien désactivé (`finish` du plan) : rien n'est public dans la cible.
  table('node_shares', {
    columns: cols('id org_id node_id include_children created_by created_at revoked_at'),
    excluded: ['token'],
    refs: { org_id: 'orgs', node_id: 'nodes' },
    people: { created_by: 'null' },
  }),
  table('connector_activations', {
    key: ['org_id', 'connector'],
    newKey: null,
    columns: cols('org_id connector state activated_by closed_by created_at updated_at'),
    refs: { org_id: 'orgs' },
    notPrivate: 'connector',
    // `closed_by` : `null`, jamais l'auteur de l'import, qui n'a pas fermé le connecteur (une fermeture sans auteur connu).
    people: { activated_by: 'auteur', closed_by: 'null' },
  }),
  // Les équipes d'une invitation suivent la leur (une invitation laissée emporte les siennes, `CASCADING` du plan) ; la
  // première y est déjà, posée par le déclencheur de l'invitation : l'import saute ce doublon (`org-import.mjs`). Chaque
  // table sur une ligne : le fichier est au plafond de lignes d'ESLint.
  // `token_hash` ne sort pas : l'invitation importée perd son jeton et reste admise par son adresse seule.
  table('invitations', { columns: cols('id org_id email role team_id invited_by created_at expires_at accepted_at accepted_by declined_at revoked_at'), excluded: ['token_hash'], refs: { org_id: 'orgs', team_id: 'teams' }, people: { invited_by: 'auteur', accepted_by: 'null' } }),
  table('invitation_teams', { parent: { table: 'invitations', column: 'invitation_id' }, key: ['invitation_id', 'team_id'], newKey: null, columns: cols('invitation_id team_id created_at'), refs: { invitation_id: 'invitations', team_id: 'teams' } }),
  table('platform_grants', {
    columns: cols('id org_id user_id granted_by granted_at expires_at revoked_at revoked_by reason user_email user_name'),
    refs: { org_id: 'orgs' },
    // `granted_by` : `null`, jamais l'auteur par défaut, qui n'a pas accordé l'accès (trace d'audit).
    people: { user_id: 'sauter', granted_by: 'null', revoked_by: 'null' },
  }),
  table('ctx', {
    journal: true,
    key: ['code'],
    newKey: 'ctx',
    columns: cols('code org_id user_id rules_version contexts host user_agent created_at root'),
    refs: { org_id: 'orgs', root: 'ctx' },
    people: { user_id: 'sauter' },
  }),
  table('journal', {
    journal: true,
    newKey: null,
    columns: cols('ts org_id user_id team_id ctx method tool target args args_chars result_chars is_error error duration_ms host user_agent account_id'),
    excluded: ['id'],
    refs: { org_id: 'orgs', team_id: 'teams', ctx: 'ctx', account_id: 'accounts' },
    nullWhenSkipped: ['account_id'],
    people: { user_id: 'null' },
    notPrivate: 'account_id',
  }),
  table('admin_journal', {
    journal: true,
    newKey: null,
    columns: cols('ts org_id user_id ctx method tool op target args args_chars result_chars is_error error duration_ms host user_agent'),
    excluded: ['id'],
    refs: { org_id: 'orgs' },
    people: { user_id: 'null' },
  }),
  table('feedback', {
    journal: true,
    newKey: null,
    columns: cols('org_id number user_id ctx type target text state resolution handled_by handled_at created_at'),
    excluded: ['id'],
    refs: { org_id: 'orgs', ctx: 'ctx' },
    people: { user_id: 'sauter', handled_by: 'null' },
  }),
  table('sim_outbox', {
    journal: true,
    newKey: 'sim',
    columns: cols('id org_id account_id connector function payload status created_by created_at sent_by sent_at'),
    refs: { org_id: 'orgs', account_id: 'accounts' },
    notPrivate: 'connector',
    people: { created_by: 'auteur', sent_by: 'null' },
  }),
]

/**
 * Ce que `platform` sert hors de la carte, jamais exporté : les tables sans organisation, et toute vue
 * (ses lignes sont celles de tables de la carte). La spécification OpenAPI liste tables et vues
 * ensemble : la garde d'AC14 les confronte à la carte plus cette liste.
 */
export const NEVER_EXPORTED = ['platform_staff', 'identities']
// Le lexique (E01-S13) a une organisation, mais se dérive de son contenu publié : jamais exporté,
// l'import le reconstruit par les déclencheurs de `nodes` et de `blocks`. L'état de pseudonymisation (pseudonymisation,
// J2) se pose de même au premier jeton servi : l'organisation importée reçoit un sel neuf, donc d'autres jetons.
NEVER_EXPORTED.push('lexicon', 'pseudonym_orgs')
// Les tickets de dépôt par lien (E10-S02 lot f, ADR-018) : 15 minutes, un envoi, liés à une conversation ; un ticket
// ne se transfère pas (AC-f10).
// Les vues des pages (1.4.13) : des comptes de consultation par personne et par jour, gardés 90 jours ; l'organisation
// importée recommence à compter.
NEVER_EXPORTED.push('upload_tickets', 'node_views')
// Les exclusions (entrée sans invitation) nomment des personnes qui ne sont plus membres : l'export ne porte pas leur
// email, l'import n'aurait rien pour les rapprocher.
NEVER_EXPORTED.push('member_exclusions')
// Les connecteurs (prise des connecteurs) : une liste de l'hôte, sans organisation ; l'organisation importée cite ses
// noms, que l'hôte cible doit connaître (clés étrangères).
NEVER_EXPORTED.push('connectors')
// Les demandes de consentement à un connecteur `oauth2_user` : dix minutes, liées à une personne et à un navigateur ;
// une demande ne se transfère pas.
NEVER_EXPORTED.push('connector_consents')
// Les demandes de branchement hébergé (`accountIdentity`) : une heure, liées à une personne ; et l'identifiant chez le
// tiers d'un compte (`linked_id`, exclu ci-dessus) ne s'écrit que par la personne qui branche son propre compte.
NEVER_EXPORTED.push('hosted_link_requests')
// Le journal des partages d'un compte (partage des comptes) : un déclencheur sur `access_rules` l'écrit ; l'import, qui
// repose les règles, y écrit leurs lignes « posée » hors session. Les lignes de la source citeraient des équipes et des
// personnes par leurs anciens identifiants. Les traces des fichiers en transit effacés (`20261021190000`) : 30 jours, lues
// par leur auteur ; un fichier en transit reste hors de l'export, sa trace aussi.
// Les travaux en tâche de fond (`20261022230000`), chiffrés sous la clé de la source : un travail se relance. L'état de l'email groupé des commentaires (`20261112090000`) : l'hôte cible a son relais et sa tâche horaire, l'organisation importée y repart sans envoi passé.
// L'API de l'hôte (`host_apis`, fonctions d'un hôte) : un réglage de l'équipe plateforme, refait sur l'hôte cible par l'administration.
// Les connecteurs privés (`private_connectors`, leurs versions, leur application OAuth, chiffrée sous la clé de la source et saisie de nouveau) : écrits par l'équipe plateforme seule, comme l'API de
// l'hôte ; refaits sur l'hôte cible par l'administration, où leur définition se relit et se réenregistre. Leurs comptes
// et leurs activations restent aussi hors de l'export (`notPrivate`).
// Les sièges désignés d'un connecteur à clé de l'hôte (`connector_seats`) : bornés par la capacité que l'hôte vend à
// l'organisation, qu'un import ne porte pas ; un administrateur les désigne de nouveau sur l'hôte cible. Les identifiants
// libérés en attente de suppression chez le tiers (`hosted_releases`) : sans organisation, propres à l'hôte qui paie la clé.
NEVER_EXPORTED.push('account_share_events', 'erased_files', 'jobs', 'comment_mails', 'comment_mail_items', 'host_apis', 'private_connectors', 'private_connector_versions', 'private_connector_applications', 'connector_seats', 'hosted_releases')
// Le grand livre de la clé de l'hôte (`usage_ledger`) : ce que la clé de l'hôte source a servi, que cet hôte facture ;
// l'hôte cible n'a rien servi de ce passé.
NEVER_EXPORTED.push('usage_ledger')
// L'exigence d'un second facteur (`second_factor_orgs`) : l'hôte cible peut ne pas savoir le prouver ; `org-export` le dit.
// L'équipe plateforme de l'hôte source : ses propres organisations (`platform_orgs`) et les connecteurs qui lui sont fermés
// (`staff_closed_connectors`), que l'outillage et la migration de l'hôte cible posent.
// La file des objets à retirer du stockage (`file_removals`) : des clés du bucket de la source, que sa purge vide. Et les jetons
// de confirmation déjà pris (`confirmation_uses`) : une heure, signés par la clé de la source, sans organisation.
// L'origine d'un contenu repris d'une autre plateforme (`node_origins`, `row_origins`) : écrite par le serveur seul, pour un
// administrateur qui la reprend d'une source ; l'import d'une organisation n'en est pas une.
// Le journal des accords donnés avant un branchement (`terms_agreements`, `terms_texts`) : la preuve reste chez l'hôte qui l'a
// recueillie, jusqu'à son terme ; sur l'hôte cible, un compte se rebranche et l'accord s'y donne de nouveau.
// Les envois depuis un compte hébergé (`connector_sends`) : à la personne, sous la clé de la source ; un compte se rebranche
// sur l'hôte cible, et ses plafonds y repartent de son branchement.
NEVER_EXPORTED.push('second_factor_orgs', 'platform_orgs', 'former_platform_staff', 'staff_closed_connectors', 'file_removals', 'confirmation_uses', 'node_origins', 'row_origins', 'terms_agreements', 'terms_texts', 'connector_sends')

/** @param {string} name */
function tableSpec(name) {
  return TABLES.find((spec) => spec.name === name) ?? null
}

// Les lignes d'une organisation dans une table de la carte (`orgRowsSql`), et le filtre des connecteurs privés
// (`notPrivate`), dans `org-transfer-rows.mjs` : ce fichier est au plafond de lignes d'ESLint.
export { orgRowsSql, PRIVATE_CONNECTOR_KEY } from './org-transfer-rows.mjs'

/** Base 32 de Crockford, recopiée de `server/ctx.ts` (E03-S01) : un script n'importe pas le paquet. */
export const CTX_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function newCtxCode() {
  const pick = () => Array.from({ length: 4 }, () => CTX_ALPHABET[randomInt(CTX_ALPHABET.length)]).join('')
  return `${pick()}-${pick()}`
}

/** Même forme que le défaut de `sim_outbox.id` (E01-S06, N30). */
export function newSimId() {
  return `sim_${randomBytes(4).toString('hex')}`
}

/**
 * Remplace, à toute profondeur, chaque chaîne égale à une clé de `idMap` par sa valeur ; les clés
 * d'objet et les autres chaînes restent (HN-E09S04-2).
 * @param {unknown} value
 * @param {Map<string, string>} idMap
 * @returns {any}
 */
export function deepReplace(value, idMap) {
  if (typeof value === 'string') return idMap.get(value) ?? value
  if (Array.isArray(value)) return value.map((item) => deepReplace(item, idMap))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, deepReplace(item, idMap)]))
  }
  return value
}

/** Profondeur d'un nœud : 0 pour la racine, sinon le nombre de segments de son chemin (H51). */
export function nodeDepth(node) {
  return node.parent_id === null ? 0 : node.path.split('/').length
}

/**
 * Les nœuds, parents d'abord : par profondeur de chemin, puis par chemin.
 * @template {Record<string, any>} T  une ligne de `nodes` (`parent_id`, `path`)
 * @param {T[]} rows
 * @returns {T[]}
 */
export function orderNodes(rows) {
  return [...rows].sort((a, b) => nodeDepth(a) - nodeDepth(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** Les `by` d'une provenance (document : `{by}` ; ligne : `{<colonne>: {by}}`), à toute profondeur. */
function provenanceAuthors(value, ids) {
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value)) {
    if (key === 'by' && typeof item === 'string' && UUID.test(item)) ids.add(item)
    else provenanceAuthors(item, ids)
  }
}

/**
 * Chaque personne citée par une colonne de personne de la carte ou par `provenance.by` (blocs et
 * instantanés), triée.
 * @param {Record<string, Record<string, any>[]>} tables
 * @returns {string[]}
 */
export function collectPeople(tables) {
  const ids = new Set()
  for (const spec of TABLES) {
    const rows = tables[spec.name] ?? []
    const values = Object.keys(spec.people).flatMap((column) => rows.map((row) => row[column]))
    for (const value of values) if (typeof value === 'string') ids.add(value)
  }
  for (const block of tables.blocks ?? []) provenanceAuthors(block.provenance, ids)
  const entries = (tables.node_versions ?? []).flatMap((version) => (Array.isArray(version.blocks) ? version.blocks : []))
  for (const entry of entries) provenanceAuthors(entry?.provenance, ids)
  return [...ids].sort()
}

/** Première colonne d'une ligne que la carte ne connaît pas, ou null. */
function unknownColumn(spec, rows) {
  const known = new Set(spec.columns)
  for (const row of rows) {
    const column = Object.keys(row ?? {}).find((name) => !known.has(name))
    if (column) return column
  }
  return null
}

/** Tables dont le fichier porte les clés : une référence vers elles doit y trouver sa ligne. */
const KEYED = ['orgs', 'teams', 'nodes', 'accounts']

/**
 * Première référence du fichier vers une ligne qu'il ne porte pas (`<table>.<colonne>`), ou null : un
 * fichier altéré ferait écrire l'import dans une autre organisation (règle d'accès sur un de ses
 * nœuds, membre d'une de ses équipes), ce que `security-patterns.md § Outillage à clé service` exclut.
 * `org_id` est requise : nulle ou absente (nullable dans `journal` et `admin_journal`), la ligne
 * s'écrirait hors de l'organisation créée, et l'annulation ne la supprimerait pas. Seules les clés de
 * type chaîne désignent une ligne : une clé absente ferait passer toute référence absente.
 */
function foreignReference(doc) {
  const keys = Object.fromEntries(
    KEYED.map((name) => [name, new Set((doc.tables[name] ?? []).map((row) => row.id).filter((id) => typeof id === 'string'))]),
  )
  for (const spec of TABLES) {
    const refs = Object.entries(spec.refs).filter(([, target]) => keys[target])
    for (const row of doc.tables[spec.name] ?? []) {
      const found = refs.find(([column, target]) => (row[column] != null || column === 'org_id') && !keys[target].has(row[column]))
      if (found) return `${spec.name}.${found[0]}`
    }
  }
  return null
}

/**
 * Contrôle du fichier avant toute écriture (AC11) : format, version, tables et colonnes de la carte
 * seulement (`rows`, `vocabulary` ou autre : refusé, jamais ignoré, HN-E09S04-12), une organisation
 * identifiée par un uuid, aucune référence hors du fichier ni ligne hors de l'organisation
 * (HN-E09S04-14).
 * @param {any} doc
 */
export function validateDoc(doc) {
  if (!doc || typeof doc !== 'object') throw new Error('Fichier invalide : un objet JSON est attendu.')
  if (doc.format !== FORMAT) throw new Error(`Format inconnu : ${doc.format} (attendu ${FORMAT}).`)
  if (doc.version !== VERSION) throw new Error(`Version inconnue : ${doc.version} (attendue ${VERSION}).`)
  if (!Array.isArray(doc.people) || !doc.tables || typeof doc.tables !== 'object') {
    throw new Error('Fichier invalide : people et tables sont requis.')
  }
  for (const [name, rows] of Object.entries(doc.tables)) {
    const spec = tableSpec(name)
    if (!spec) throw new Error(`Table inconnue dans le fichier : ${name}.`)
    if (!Array.isArray(rows)) throw new Error(`Fichier invalide : tables.${name} doit être un tableau.`)
    const column = unknownColumn(spec, rows)
    if (column) throw new Error(`Colonne inconnue dans le fichier : ${name}.${column}.`)
  }
  if (doc.tables.orgs?.length !== 1) throw new Error('Fichier invalide : tables.orgs porte une organisation, et une seule.')
  const orgId = doc.tables.orgs[0]?.id
  if (typeof orgId !== 'string' || !UUID.test(orgId)) throw new Error('Fichier invalide : tables.orgs.id doit être un uuid.')
  const reference = foreignReference(doc)
  if (reference) throw new Error(`Fichier invalide : ${reference} désigne une ligne absente du fichier.`)
}

/**
 * Lots d'insertion : `maxRows` lignes au plus, et moins quand le JSON d'un lot dépasse `maxBytes`
 * (textes de blocs et instantanés sont longs) ; une ligne plus grosse part seule.
 * @template T
 * @param {T[]} rows
 * @returns {T[][]}
 */
export function batches(rows, maxRows = 500, maxBytes = 1_000_000) {
  const result = []
  let current = []
  let size = 0
  for (const row of rows) {
    const bytes = Buffer.byteLength(JSON.stringify(row))
    if (current.length > 0 && (current.length >= maxRows || size + bytes > maxBytes)) {
      result.push(current)
      current = []
      size = 0
    }
    current.push(row)
    size += bytes
  }
  if (current.length > 0) result.push(current)
  return result
}

/** Nombre de lignes et de tables non vides, d'un export comme d'un import. */
export function countRows(tables) {
  const counts = Object.values(tables).map((rows) => rows.length)
  return { rows: counts.reduce((sum, count) => sum + count, 0), tables: counts.filter((count) => count > 0).length }
}

const ticket = (number) => `FB-${String(number).padStart(4, '0')}`

/**
 * Résumé d'un import (AC6, AC9, AC13) : lignes écrites, personnes absentes (dont les comptes non
 * confirmés de la cible, HN-E09S04-24), lignes sautées par table, invitations laissées, accès
 * plateforme révoqués (autre projet, HN-E09S04-25), tickets renumérotés, adresses posées.
 * @param {{ slug: string, inserted: Record<string, unknown[]>, skipped: Record<string, number>,
 *   absent: string[], unconfirmed: string[], closedInvitations: number, revokedGrants: number,
 *   tickets: [number, number][], domains: string[] }} result
 * @returns {string[]}
 */
export function formatSummary({ slug, inserted, skipped, absent, unconfirmed, closedInvitations, revokedGrants, tickets, domains }) {
  const { rows, tables } = countRows(inserted)
  const lines = [`Organisation ${slug} importée : ${rows} lignes dans ${tables} tables.`]
  if (absent.length > 0) lines.push(`Personnes absentes (${absent.length}) : ${absent.join(', ')}`)
  if (unconfirmed.length > 0) lines.push(`Dont comptes non confirmés dans la cible : ${unconfirmed.join(', ')}`)
  const skips = Object.entries(skipped).filter(([, count]) => count > 0)
  if (skips.length > 0) lines.push(`Lignes sautées : ${skips.map(([name, count]) => `${name} ${count}`).join(', ')}`)
  if (closedInvitations > 0) lines.push(`Invitations closes ou expirées, non importées : ${closedInvitations}`)
  if (revokedGrants > 0) lines.push(`Accès plateforme en cours, révoqués à l'import (autre projet) : ${revokedGrants}`)
  const renumbered = tickets.filter(([before, after]) => before !== after)
  if (renumbered.length > 0) lines.push(`Tickets renumérotés : ${renumbered.map(([before, after]) => `${ticket(before)} → ${ticket(after)}`).join(', ')}`)
  if (domains.length > 0) lines.push(`Adresses posées : ${domains.join(', ')}`)
  return lines
}
