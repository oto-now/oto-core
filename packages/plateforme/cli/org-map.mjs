/**
 * La carte des tables d'une organisation, une seule pour toutes les commandes : `org delete`, `org export` et
 * `org import` (`administration-et-cellule.md` § Export et import d'une organisation). Chaque table de `platform` est
 * exportée, laissée avec sa raison, ou sans organisation ; chaque colonne d'une table exportée part ou reste avec sa
 * raison. Un essai la confronte au catalogue de la base : une table ou une colonne ajoutée y échoue tant qu'elle n'est
 * pas rangée ici. Jamais une colonne secrète dans `columns` pour faire passer l'essai : elle partirait chez le client.
 */

/**
 * Ce qu'un contenu suit : l'espace d'une page (`nodes`), directement ou par un de ses blocs, de ses fils ou de ses
 * fichiers, ou celui d'un compte. Une ligne qui suit un contenu Privé est laissée avec lui.
 * @typedef {'nodes' | 'accounts' | 'blocks' | 'comment_threads' | 'files'} Followed
 */

/**
 * @typedef {object} ExportedTable
 * @property {string} name
 * @property {{ table: string, column: string } | null} parent  rattachement d'une table sans `org_id`
 * @property {string[]} key  clé primaire, ordre des lignes
 * @property {string[]} columns  colonnes exportées
 * @property {Record<string, string>} excluded  colonnes laissées et leur raison
 * @property {Record<string, Followed>} follows  colonne → contenu suivi ; la ligne part s'il part (`id` : la ligne est ce contenu)
 * @property {string[]} cut  références vidées quand le contenu qu'elles désignent est laissé
 * @property {string[]} people  colonnes qui désignent une personne
 * @property {Record<string, string>} refs  colonne → table désignée, que l'import renumérote
 * @property {{ skip?: string[], left?: string }} load  à l'import : les personnes dont l'absence saute la ligne, ou la
 *   raison qui laisse toute la table
 * @property {'uuid' | 'sim' | null} newKey  la sorte de clé `id` que l'import fabrique
 */

const cols = (/** @type {string} */ text) => text.split(' ')

/** Pourquoi une colonne reste. */
const WHY = {
  secret: 'secret, ou information sur ce secret',
  third: 'identifiant ou droits chez un service tiers',
  computed: 'calculée par la base',
  technical: 'état technique du serveur',
  conversation: 'code d’une conversation, qui ne sert plus',
  content: 'peut citer un contenu que son lecteur n’ouvre pas',
  request: 'le contenu d’une demande, qui peut citer un contenu que son lecteur n’ouvre pas : dans l’archive de sa personne seulement, tant qu’elle est membre',
  size: 'taille d’une demande ou d’une réponse, qui renseigne sur un contenu que son lecteur n’ouvre pas',
  personal: 'peut désigner le compte personnel de quelqu’un',
  device: 'appareil ou logiciel d’une personne',
  agreement: 'accord donné par une personne avant de relier son compte ou une clé ; cette personne peut en demander une copie',
}

/** @param {string} reason @param {string} names */
const left = (reason, names) => Object.fromEntries(cols(names).map((name) => [name, reason]))

/** @returns {ExportedTable} */
const table = (/** @type {string} */ name, /** @type {any} */ spec) => ({ parent: null, key: ['id'], excluded: {}, follows: {}, cut: [], people: [], refs: {}, load: {}, newKey: null, ...spec, name })

const JOURNAL = 'l’historique des appels reste celui de l’instance d’origine'
const HOST = 'réglage de l’équipe de l’instance, à refaire sur la nouvelle'

/** Les tables exportées, dans l'ordre où l'import les écrit (clés étrangères, déclencheurs). @type {ExportedTable[]} */
export const EXPORTED = [
  table('orgs', { newKey: 'uuid', columns: cols('id slug name prefix brand settings flags rules_version created_at updated_at') }),
  table('org_domains', { key: ['host'], columns: cols('host org_id created_at'), refs: { org_id: 'orgs' }, load: { left: 'une adresse se rattache par l’équipe de l’instance' } }),
  table('second_factor_orgs', { key: ['org_id'], columns: cols('org_id required_at'), refs: { org_id: 'orgs' } }),
  table('teams', {
    newKey: 'uuid',
    // Le dossier de l'équipe : reposé par l'import une fois les pages écrites.
    columns: cols('id org_id slug name lead_user_id created_at root_node_id'),
    cut: ['root_node_id'],
    people: ['lead_user_id'],
    refs: { org_id: 'orgs', root_node_id: 'nodes' },
  }),
  table('members', { key: ['org_id', 'user_id'], columns: cols('org_id user_id role default_team_id profile created_at email name last_sign_in_at'), people: ['user_id'], refs: { org_id: 'orgs', default_team_id: 'teams' }, load: { skip: ['user_id'] } }),
  table('member_exclusions', { key: ['org_id', 'user_id'], columns: cols('org_id user_id excluded_at excluded_by'), people: ['user_id', 'excluded_by'], refs: { org_id: 'orgs' }, load: { left: 'qui a été retiré n’a pas d’adresse à rapprocher, et l’entrée par domaine arrive fermée' } }),
  table('team_members', { parent: { table: 'teams', column: 'team_id' }, key: ['team_id', 'user_id'], columns: cols('team_id user_id role created_at'), people: ['user_id'], refs: { team_id: 'teams' }, load: { skip: ['user_id'] } }),
  table('private_connectors', { newKey: 'uuid', columns: cols('id org_id name namespace version removed_at created_at'), refs: { org_id: 'orgs' } }),
  table('private_connector_versions', { key: ['private_connector_id', 'version'], columns: cols('private_connector_id org_id version document restored_from purged_at created_at'), refs: { org_id: 'orgs', private_connector_id: 'private_connectors' } }),
  table('private_connector_applications', { key: ['private_connector_id'], columns: cols('private_connector_id org_id client_id updated_at'), excluded: left(WHY.secret, 'client_secret_ciphertext secret_origin'), refs: { org_id: 'orgs', private_connector_id: 'private_connectors' }, load: { left: 'une application attend son secret, à saisir de nouveau' } }),
  table('host_apis', { key: ['org_id'], columns: cols('org_id address document version served_at created_at updated_at'), excluded: left(WHY.technical, 'etag refreshed_at refused_address refused_at problems'), refs: { org_id: 'orgs' }, load: { left: HOST } }),
  table('accounts', {
    newKey: 'uuid',
    columns: cols('id org_id connector owner_kind owner_team_id owner_user_id label status mode created_at updated_at settings status_reason description access created_by'),
    excluded: {
      ...left(WHY.secret, 'secret_ciphertext secret_fields secret_updated_at secret_origin token_ciphertext token_expires_at token_obtained_at'),
      ...left(WHY.third, 'granted_scopes access_level linked_id linked_at provider_grant application_id provider_org_id'),
      ...left(WHY.technical, 'health'),
      ...left(WHY.agreement, 'terms_version terms_accepted_at terms_agreements shares_unconfirmed_at'),
    },
    follows: { id: 'accounts' },
    people: ['owner_user_id', 'created_by'],
    refs: { org_id: 'orgs', owner_team_id: 'teams' },
  }),
  table('nodes', {
    newKey: 'uuid',
    columns: cols('id org_id parent_id path kind title summary status revision meta owner_kind owner_team_id owner_user_id created_by updated_by created_at updated_at position deleted_at'),
    excluded: left(WHY.computed, 'lpath search_tsv'),
    follows: { id: 'nodes' },
    cut: ['parent_id'],
    people: ['owner_user_id', 'created_by', 'updated_by'],
    refs: { org_id: 'orgs', parent_id: 'nodes', owner_team_id: 'teams' },
  }),
  table('node_origins', { parent: { table: 'nodes', column: 'node_id' }, key: ['node_id'], columns: cols('node_id created_at updated_at created_by updated_by revision taken_at'), follows: { node_id: 'nodes' }, refs: { node_id: 'nodes' } }),
  // Les fichiers joints reçus en entier (`ONLY`) ; un fichier en transit n'est lisible que par son auteur.
  table('files', {
    newKey: 'uuid',
    columns: cols('id org_id node_id name mime size status created_by created_at origin_kind origin_function origin_by origin_at'),
    excluded: { ...left(WHY.conversation, 'origin_ctx'), ...left(WHY.content, 'copied_from'), ...left(WHY.technical, 'expires_at transit_object') },
    follows: { node_id: 'nodes' },
    people: ['created_by', 'origin_by'],
    refs: { org_id: 'orgs', node_id: 'nodes' },
  }),
  table('node_drafts', { parent: { table: 'nodes', column: 'node_id' }, key: ['node_id'], columns: cols('node_id base_revision title summary kind meta created_by updated_by created_at updated_at'), follows: { node_id: 'nodes' }, people: ['created_by', 'updated_by'], refs: { node_id: 'nodes' } }),
  // Deux lignes par bloc (`published`, `draft`) sous le même `id`.
  table('blocks', {
    newKey: 'uuid',
    key: ['id', 'state'],
    columns: cols('id state org_id node_id position type text data key provenance revision claimed_by claimed_by_user lease_until last_claimed_at unwritten_claims created_by updated_by created_at updated_at'),
    excluded: left(WHY.computed, 'search_tsv'),
    follows: { node_id: 'nodes' },
    people: ['claimed_by_user', 'created_by', 'updated_by'],
    refs: { org_id: 'orgs', node_id: 'nodes' },
  }),
  table('row_origins', { parent: { table: 'blocks', column: 'block_id' }, key: ['block_id', 'block_state'], columns: cols('block_id block_state created_at updated_at created_by updated_by revision taken_at'), follows: { block_id: 'blocks' }, refs: { block_id: 'blocks' } }),
  table('node_versions', { parent: { table: 'nodes', column: 'node_id' }, key: ['node_id', 'revision'], columns: cols('node_id revision title summary kind meta blocks author created_at'), follows: { node_id: 'nodes' }, people: ['author'], refs: { node_id: 'nodes' } }),
  // Une ancienne adresse part si chaque dossier qu'elle nomme part, et la page sous le même nom (`org-scope.mjs`).
  table('node_aliases', { key: ['org_id', 'old_path'], columns: cols('org_id old_path node_id created_by created_at'), follows: { node_id: 'nodes' }, people: ['created_by'], refs: { org_id: 'orgs', node_id: 'nodes' } }),
  // Un lien part s'il mène à une page exportée, sous l'adresse que l'export donne à cette page (`org-scope.mjs`).
  table('links', { columns: cols('org_id source_node_id source_block_id target_path target_key target_node_id'), excluded: left(WHY.computed, 'id'), follows: { source_node_id: 'nodes', target_node_id: 'nodes' }, refs: { org_id: 'orgs', source_node_id: 'nodes', source_block_id: 'blocks', target_node_id: 'nodes' } }),
  // Une source part si la page qui cite et sa cible partent ; `position` se recompte sur celles qui partent (`org-scope.mjs`).
  table('citations', {
    columns: cols('org_id node_id state position target_node_id target_key target_file_id target_url label dated_on'),
    excluded: left(WHY.computed, 'id'),
    follows: { node_id: 'nodes', target_node_id: 'nodes', target_file_id: 'files' },
    refs: { org_id: 'orgs', node_id: 'nodes', target_node_id: 'nodes', target_file_id: 'files' },
  }),
  table('comment_threads', { newKey: 'uuid', columns: cols('id org_id node_id block_id quote block_revision status resolved_by resolved_at created_by created_at'), follows: { node_id: 'nodes' }, people: ['resolved_by', 'created_by'], refs: { org_id: 'orgs', node_id: 'nodes', block_id: 'blocks' } }),
  table('comments', { newKey: 'uuid', columns: cols('id org_id thread_id author text mentions created_at edited_at to_assistant via_assistant'), follows: { thread_id: 'comment_threads' }, people: ['author'], refs: { org_id: 'orgs', thread_id: 'comment_threads' } }),
  table('access_rules', { newKey: 'uuid', columns: cols('id org_id node_id account_id subject_team_id subject_user_id level created_by created_at subject_org'), follows: { node_id: 'nodes', account_id: 'accounts' }, people: ['subject_user_id', 'created_by'], refs: { org_id: 'orgs', node_id: 'nodes', account_id: 'accounts', subject_team_id: 'teams' }, load: { skip: ['subject_user_id'] } }),
  table('node_shares', { newKey: 'uuid', columns: cols('id org_id node_id include_children created_by created_at revoked_at'), excluded: left(WHY.secret, 'token'), follows: { node_id: 'nodes' }, people: ['created_by'], refs: { org_id: 'orgs', node_id: 'nodes' } }),
  table('account_share_events', { columns: cols('org_id account_id action subject_kind subject_id level previous_level actor_user_id at'), excluded: left(WHY.computed, 'id'), follows: { account_id: 'accounts' }, people: ['actor_user_id'], refs: { org_id: 'orgs', account_id: 'accounts' }, load: { left: 'la base écrit ce journal quand l’import repose les partages' } }),
  table('connector_activations', { key: ['org_id', 'connector'], columns: cols('org_id connector state activated_by closed_by created_at updated_at'), people: ['activated_by', 'closed_by'], refs: { org_id: 'orgs' } }),
  // La trace des prestataires autorisés : l'organisation l'emporte, l'import ne la rejoue pas.
  table('provider_authorizations', { columns: cols('org_id connector gesture digest content authorized_at'), excluded: left(WHY.computed, 'id'), refs: { org_id: 'orgs' }, load: { left: 'une autorisation vaut pour l’instance où elle a été donnée' } }),
  table('connector_seats', { key: ['org_id', 'connector', 'user_id'], columns: cols('org_id connector user_id assigned_by assigned_at'), people: ['user_id', 'assigned_by'], refs: { org_id: 'orgs' }, load: { left: 'les places d’un connecteur se vendent par instance' } }),
  table('invitations', { newKey: 'uuid', columns: cols('id org_id email role team_id invited_by created_at expires_at accepted_at accepted_by declined_at revoked_at'), excluded: left(WHY.secret, 'token_hash'), people: ['invited_by', 'accepted_by'], refs: { org_id: 'orgs', team_id: 'teams' }, load: { left: 'une invitation ouvre un accès : à refaire par un administrateur' } }),
  table('invitation_teams', { parent: { table: 'invitations', column: 'invitation_id' }, key: ['invitation_id', 'team_id'], columns: cols('invitation_id team_id created_at'), refs: { invitation_id: 'invitations', team_id: 'teams' }, load: { left: 'suit son invitation' } }),
  table('platform_grants', { newKey: 'uuid', columns: cols('id org_id user_id granted_by granted_at expires_at revoked_at revoked_by reason user_email user_name'), people: ['user_id', 'granted_by', 'revoked_by'], refs: { org_id: 'orgs' }, load: { left: 'l’accès de l’équipe d’une instance ne passe pas à une autre' } }),
  table('sim_outbox', { newKey: 'sim', columns: cols('id org_id account_id connector function payload status created_by created_at sent_by sent_at'), follows: { account_id: 'accounts' }, people: ['created_by', 'sent_by'], refs: { org_id: 'orgs', account_id: 'accounts' } }),
  table('feedback', { columns: cols('org_id number user_id type target text state resolution handled_by handled_at created_at'), excluded: { ...left(WHY.computed, 'id'), ...left(WHY.conversation, 'ctx') }, people: ['user_id', 'handled_by'], refs: { org_id: 'orgs' }, load: { left: JOURNAL } }),
  // Le relevé de consommation. Un compte personnel n'est pas désigné ; `quantity` ne part qu'une fois arrêtée (`org-scope.mjs`).
  table('usage_ledger', {
    key: ['call_id', 'unit'],
    columns: cols('held_at settled_at org_id user_id account_id connector function unit quantity state'),
    excluded: {
      ...left(WHY.technical, 'call_id expires_at'),
      worst: 'la réserve prise avant l’appel, une estimation et non une consommation',
      settled_from: 'la façon dont le service a arrêté la quantité, propre à son fonctionnement',
      client_key_bypassed: 'appel passé par la clé du service alors qu’un compte existait pour ce connecteur : ce compte est parfois celui d’une personne, et un compte personnel n’est pas désigné',
    },
    cut: ['account_id'],
    people: ['user_id'],
    refs: { org_id: 'orgs', account_id: 'accounts' },
    load: { left: 'l’instance d’arrivée n’a rien servi de ce passé' },
  }),
  // Les consultations, additionnées par page et par jour, des seuls jours où plusieurs personnes l'ont lue (`GROUPED`).
  table('node_views', {
    key: ['org_id', 'node_id', 'user_id', 'day'],
    columns: cols('org_id node_id day views'),
    excluded: { user_id: 'qui a lu quoi n’est pas dit', last_at: 'l’heure d’une lecture désignerait son lecteur' },
    follows: { node_id: 'nodes' },
    refs: { org_id: 'orgs', node_id: 'nodes' },
    load: { left: 'les consultations restent celles de l’instance d’origine' },
  }),
  // Le journal des appels : `tool` et `called` ne sont que des noms que le serveur connaît ; `target` ne reste que si elle désigne une page exportée (`org-scope.mjs`).
  table('journal', { columns: cols('ts org_id user_id team_id method tool target is_error duration_ms'), excluded: { ...left(WHY.computed, 'id'), ...left(WHY.conversation, 'ctx'), ...left(WHY.request, 'args'), ...left(WHY.content, 'error'), ...left(WHY.size, 'args_chars result_chars'), ...left(WHY.personal, 'account_id'), ...left(WHY.device, 'host user_agent') }, people: ['user_id'], refs: { org_id: 'orgs', team_id: 'teams' }, load: { left: JOURNAL } }),
]

/**
 * Les tables que seule l'archive d'une personne porte, et pour ses seules lignes : `LEFT` les laisse hors de celle de
 * l'organisation, et aucun import ne les reprend. `path` et `title` s'y ajoutent (`org-own.mjs`) ; une ligne dont la
 * personne ne lit plus le contenu n'y est pas.
 * @type {ExportedTable[]}
 */
export const OWN = [
  table('node_favorites', { key: ['org_id', 'user_id', 'node_id'], columns: cols('org_id user_id node_id created_at'), people: ['user_id'] }),
  table('comment_assistant_reads', { key: ['thread_id', 'user_id'], columns: cols('thread_id user_id org_id last_comment_at read_at'), people: ['user_id'] }),
  table('comment_reads', { key: ['thread_id', 'user_id'], columns: cols('thread_id user_id org_id read_through screen_through marked_at'), people: ['user_id'] }),
]

/** Ce que l'export retire à l'intérieur d'une colonne (`provenanceOf`, `org-scope.mjs`), et pourquoi. @type {Record<string, Record<string, string>>} */
export const INSIDE = {
  blocks: { 'provenance.ctx': WHY.conversation, 'provenance.host': WHY.device },
  node_versions: { 'blocks.provenance.ctx': WHY.conversation, 'blocks.provenance.host': WHY.device },
}

/** Seules les lignes où la colonne vaut cette valeur s'exportent. @type {Record<string, { column: string, value: string }>} */
export const ONLY = { files: { column: 'status', value: 'ready' } }

/**
 * Les tables dont seul un total part : une ligne par groupe, et seulement si `atLeast` personnes différentes y sont
 * additionnées : moins nombreuses, elles se reconnaîtraient.
 * @type {Record<string, { by: string[], sum: string, atLeast: number }>}
 */
export const GROUPED = { node_views: { by: ['org_id', 'node_id', 'day'], sum: 'views', atLeast: 3 } }

/** Les tables que l'archive d'une organisation laisse, et pourquoi ; celles d'`OWN` sont dans l'archive de leur personne. @type {Record<string, string>} */
export const LEFT = {
  admin_journal: 'les gestes de l’équipe qui exploite le service, que la base ne montre qu’à elle',
  connector_consents: 'jetons à usage unique, dix minutes',
  hosted_link_requests: 'jetons à usage unique, une heure',
  connector_openings: 'l’ouverture d’un connecteur est écrite par l’équipe de l’instance, à refaire sur la nouvelle',
  org_oauth_applications: 'une application OAuth tient aux adresses de l’instance et à son secret, à saisir de nouveau',
  pending_revocations: 'des autorisations chez un service tiers, que l’instance d’origine révoque elle-même',
  connector_sends: 'les envois faits depuis un compte personnel, que seules les personnes concernées peuvent lire',
  terms_agreements: 'la preuve des accords donnés avant de relier un compte ou une clé : elle contient l’adresse de la personne et son identifiant, le texte accepté, les cases cochées, la langue et les dates. L’éditeur du service la garde comme preuve, pendant la durée indiquée dans sa politique de confidentialité ; la personne peut en demander une copie',
  account_share_proofs: 'la trace des partages d’un compte supprimé, que l’équipe qui exploite le service garde avec l’accord de sa personne',
  upload_tickets: 'jetons à usage unique, quinze minutes',
  pseudonym_orgs: 'le sel de la pseudonymisation, un secret',
  ctx: 'les codes des conversations, qui ne servent plus',
  lexicon: 'les mots de la recherche, tirés du contenu exporté',
  jobs: 'tâches techniques en cours, chiffrées',
  comment_assistant_reads: 'ce que l’assistant de chacun a lu des commentaires, que la personne seule peut voir',
  comment_reads: 'les fils de commentaires que chacun a marqués lus ou non lus, une donnée de la personne seule',
  comment_mails: 'suivi technique des courriels',
  comment_mail_items: 'suivi technique des courriels',
  file_removals: 'file technique du stockage',
  erased_files: 'traces techniques de fichiers effacés',
  node_favorites: 'les favoris de chacun, que personne d’autre ne voit',
  platform_access_blocks: 'la fermeture de la porte à l’équipe de cette instance, à refaire sur la nouvelle',
  platform_orgs: 'marque interne de l’équipe qui exploite le service',
}
