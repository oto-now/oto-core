# migrations/

Le SQL de ce dossier ne touche que le schéma `platform` et ne fait qu'ajouter (ADR-006).

L'application hôte copie ces fichiers dans `supabase/migrations/` et les applique par son
propre workflow (`supabase db push`, sur Supabase comme sur un Postgres sans Supabase), ou les
applique sans copie ni CLI Supabase par `oto-platform migrations apply`, dans le même historique.

## Fichiers

- `20260928090000_platform_pg_trgm.sql` (version 1.3.0) : avant la ligne de base, la bibliothèque de `pg_trgm`
  chargée dans la session qui applique les migrations (`create extension if not exists`, puis un appel à
  `extensions.similarity`). La ligne de base et la 1.1.0 créent des fonctions dont l'en-tête pose
  `set "pg_trgm.similarity_threshold"`, ce qu'un rôle non superutilisateur ne peut faire que si la session a chargé
  la bibliothèque : sans ce fichier, `supabase db push` s'arrêtait à la ligne de base sur un projet Supabase
  (42501). La CLI applique tous les fichiers en attente sur une seule session : joué le premier, il la charge pour
  eux. Seule migration datée avant la ligne de base, ces deux fichiers étant publiés, donc figés. Un hôte déjà
  installé la reçoit par `supabase db push --include-all`, une fois (« Hôtes déjà installés : la migration
  préalable de la 1.3.0 »). Aucune table, colonne, fonction ni index.
- `20260928100000_platform_base_v1.sql` (E01-S12, partie d ; fiche D102 ; ADR-012 § 1) : la ligne de base
  de la V1, tout le schéma `platform` en un fichier. Elle replie la ligne de base d'E01-S09
  (`20260925230100_platform_base.sql`, qui remplaçait la chaîne de vingt migrations d'E01-S02 à E01-S09)
  et les six migrations écrites après elle : `20260926084500_platform_identites.sql` (émetteur
  configurable, `platform.identities`, E01-S11), `20260926110000_platform_recherche.sql` (routage par
  index, lexique, E01-S13), `20260927090000_platform_proprietaires.sql` (gardes du propriétaire, M26),
  `20260927150000_platform_espace_prive.sql` (espace personnel « Privé », M45),
  `20260927190000_platform_corbeille_partage.sql` (ordre des frères, corbeille, partage public par lien,
  accès général, E05-S10, ADR-013, ADR-014) et `20260927200000_platform_retraits_v1.sql` (retraits en
  deux temps d'E01-S12 partie c, ADR-006 § 2). Même schéma, mêmes privilèges : comparés sur deux
  Postgres 16 nus, préparés comme un hôte Supabase, contre la chaîne complète de l'historique (vingt-six
  migrations) comme contre la ligne de base d'E01-S09 suivie des six (story E01-S12, AC-d2). Elle
  s'installe sur Supabase comme sur un Postgres nu (job `bare-postgres`) : ni `moddatetime` (le Postgres
  managé de Scaleway la refuse), ni table `auth.users`, ni clé vers elle ; `updated_at` avance par
  `platform.set_updated_at()` ; l'email et le nom d'une personne sont des copies, dans `members`,
  `platform_staff` et `platform_grants` ; une personne s'oublie par `forgetPerson` (`/operator`), qui appelle `platform.forget_user(id)`. Aucun
  privilège à `service_role` : l'outillage passe par la connexion d'administration, le serveur par
  `platform_app` ; `supabase_auth_admin` reçoit le hook d'inscription, dans un bloc qui vérifie d'abord
  que le rôle existe.
  Produite par `pg_dump --schema-only --schema=platform --no-owner` (PostgreSQL 16) d'une base où la
  chaîne était appliquée, puis normalisée : commentaires, lignes psql et réglages de session de pg_dump
  retirés ; `check_function_bodies` coupé le temps du fichier ; les trois extensions en tête ; une ligne
  de section par genre d'objet ; la contrainte `blocks_key_check` gardée avec son `between`, que pg_dump
  écrit en deux comparaisons et que Postgres relirait aplaties. Elle ne porte aucune donnée : les mises
  à jour de données des migrations repliées (lexique rempli, espaces renommés « Privé », clés de profil
  retirées) n'ont rien à changer sur une installation neuve. Toute migration nouvelle vient après elle,
  horodatage postérieur, et ne fait qu'ajouter (`pnpm check:migrations`) ; seule `20260928090000` la précède.
- `20260928110000_platform_profil.sql` (E05-S11, lot a ; page « Profil ») : `update_my_profile`
  re-versionnée avec sa signature et ses privilèges. La fiche d'une personne prend, en plus du nom et de la
  langue, son prénom (`first_name`) et son nom de famille (`last_name`), 80 caractères chacun, et sa couleur
  (`theme`, un des huit thèmes du jeu Oto) ; écrire le prénom ou le nom de famille recompose `name`
  (« Prénom Nom »), que lisent tous les lecteurs du nom ; les deux vidés retirent `name`. Aucune table ni
  colonne.
- `20260928120000_platform_private.sql` (E05-S11, lot h ; fiche D107 b) : le dossier des espaces
  personnels passe de `perso` à `private`. `is_context_path`, `create_org`, `unique_handle`,
  `members_tree_sync` et `nodes_guard` re-versionnées (mêmes signatures), la policy
  `nodes_delete_manager` recréée, `private` ajouté aux slugs d'équipe réservés (`perso` y reste). Les
  nœuds `perso` et `perso/…` changent de chemin comme par un déplacement : chaque ancien chemin devient
  un alias du nœud (`node_aliases`), `updated_at` ne bouge pas. S'arrête, sans rien changer, sur une
  organisation dont une équipe ou un nœud tient déjà `private`.
- `20260929090000_platform_e05s13.sql` (E05-S13, lot M ; fiches D127, D128) : plusieurs responsables par
  équipe, `team_members.role` seule source du responsable (`node_level_of` le lit, `team_members_guard` ne
  le recalcule plus ni ne refuse de retirer un responsable) ; une écriture héritée de `teams.lead_user_id`
  (`teams_lead_sync`) nomme la personne responsable sans retirer les autres, puis remet la colonne à `null`.
  L'équipe par défaut n'est plus écrite (`accept_invitations` ; `authenticated` perd l'écriture de
  `members.default_team_id`) et la colonne est vidée ; colonnes `teams.lead_user_id` et
  `members.default_team_id` gardées jusqu'à leur retrait en 1.1 (ADR-006 § 2). `create_org` et
  `members_tree_sync` posent le résumé du Contexte au modèle par portée ; un résumé resté l'ancien texte
  généré est remplacé, `updated_at` gardé. Mêmes signatures, privilèges redits ; aucune table, colonne,
  policy ni index.
- `20260930100000_v1_1_0.sql` (version 1.1.0 ; fiches D124, D131, D145) : les six migrations des epics E10 et
  E11, écrites une par story pendant le développement puis réunies avant le tag, au contenu identique, dans
  l'ordre de leurs horodatages ; une bannière nomme la story et le fichier d'origine de chaque partie, un seul
  bloc `-- ROLLBACK:` en fin de fichier les reprend dans l'ordre inverse. Aucune version publiée ne portait les
  six fichiers d'origine (§ « Hôtes qui avaient appliqué une migration de la 1.1.0 »).
  1. E11-S04, lot a (`20260929140000_route_candidates_formulations.sql`) : `platform.lexicon_fix(org, mot)`,
     la correction d'un mot de 5 à 40 lettres par le mot le plus proche du lexique de l'organisation
     (trigrammes ≥ 0,3), exécutable par aucun rôle client ; `route_candidates` remplacée (même porte, deux
     colonnes de plus, `s_phrase` et `lexical_title` : formulations du résumé cherchées une à une, lexèmes
     pesés par leur rareté, titre compté à part, demande corrigée par `lexicon_fix`, nœud à la corbeille
     jamais présélectionné) ; `search_content` recréée, sa correction par `lexicon_fix` et la corbeille
     écartée avant la coupe (M58). Privilèges redits ; aucune table, colonne, policy ni index.
  2. E11-S10, lot a (`20260929160000_private_spaces.sql`) : l'espace « Privé » de chaque membre dès sa
     première connexion. `platform.ensure_private_space(org, user)`, `security definer`, accordée à
     personne (`revoke` de `public`, aucun `grant`) : sans dossier `private` ni ligne `members`, elle
     rend sans rien écrire ; sinon elle pose le handle manquant (`unique_handle`, depuis
     `members.email`), puis crée `private/<handle>` et son Contexte s'ils manquent ; un espace tenu par
     une autre personne n'est pas touché, un second appel n'écrit rien. `members_tree_sync` l'appelle
     (signature et privilèges inchangés, déclencheur inchangé). La migration répare tous les membres,
     un à la fois, pour que `unique_handle` voie les handles posés aux tours précédents. Aucune table,
     colonne, policy ni index.
  3. E10-S04 (`20260929170000_platform_page_markdown.sql` ; fiches D111 b, D114, D115) : `blocks_type_check`
     et `blocks_shape_check` élargies en une instruction. Trois types de bloc : `simple_table` (`columns`,
     `rows`, `align` facultatif ; 1 à 20 colonnes, 200 rangées, cellules d'une ligne sans blanc de bord, `|`
     écrit `\|`), `divider` (`text` nul) et `toggle` (`data.summary` d'une ligne, 200 caractères ; corps dans
     `text`, sans ligne blanche de bord ni ligne `<details…` ou `</details>`). Un élément de `list` est une
     chaîne ou `{text, children: {items, ordered?, start?}}`, trois niveaux, 500 éléments en tout ;
     `heading.level` de 1 à 5. Toute ligne existante reste valide. `block_search_text` re-versionnée (même
     signature, privilèges redits) : sous-éléments, cellules et résumé d'un repli cherchables ; même texte
     qu'avant pour toute forme existante (`search_tsv` n'est pas recalculée). Aucune table, colonne, policy
     ni index.
  4. E11-S03, lot a (`20260929180000_ctx_contexts.sql` ; fiche D132) : colonne `platform.ctx.contexts jsonb`
     (contrainte `ctx_contexts_check` : nulle ou objet), la révision publiée de chaque Contexte servi à la
     conversation, `{<chemin>: <révision>}` ; un code périme quand l'un d'eux change, non plus par
     `orgs.rules_version`. Additive : un code émis avant est nul, donc périmé, et les conversations ouvertes
     au déploiement rappellent `context` une fois. Déclencheur, policies et index inchangés.
  5. E11-S02, lot d (`20260929190000_discard_draft.sql` ; ADR-011 § 3) : `platform.discard_draft(node,
     stamp)`, `security definer`, accordée à `authenticated` : refuse un nœud hors des organisations de
     l'appelant (`42501`), prend le verrou consultatif 7401 de `publish_node`, rend `55000` sans brouillon et
     `PT409` sur un tampon changé, puis supprime les blocs `draft` et la ligne `node_drafts` ; `nodes` et les
     blocs publiés ne bougent pas. Le droit (niveau écriture, nœud déjà publié) est décidé par le service.
     Aucune table, colonne, policy ni index.
  6. E10-S02 (`20260929200000_platform_files.sql` ; ADR-016, fiches D111, D113, D118) : les fichiers joints
     à un nœud. Table `files` (`org_id`, `node_id` en cascade, `name` de 1 à 255 caractères, `mime`, `size`
     de 1 octet à 50 Mo, `status` `pending` ou `ready`, `created_by`, `created_at` ; aucun octet, la clé
     d'objet vaut `<org_id>/<id>`), index `(org_id, status)` et `(node_id)`, RLS d'isolation par
     organisation (quatre policies, l'insertion attribuée à l'appelant sur un nœud de l'organisation),
     privilèges d'`authenticated` (mise à jour de `status` seule). `blocks_type_check` et
     `blocks_shape_check` élargies : bloc `file` (`{file_id, name, size, mime}`, `text` nul) ; `image.data`
     porte `src` ou `file_id`, jamais les deux, et `width` facultatif (`small`, `medium`, `full`). Toute
     ligne existante reste valide. `block_search_text` re-versionnée : le nom d'un fichier est cherchable,
     même texte qu'avant pour toute forme existante. `forget_user` re-versionnée : `files.created_by` mis à
     nul, les tickets de la personne supprimés. Mêmes signatures, privilèges redits.
     `public_file_by_token(org, token, file)`, `security definer`, `search_path` vide, accordée à `anon`
     seul (ADR-016 § 7, ADR-017 § 5) : lien actif, nœud du fichier publié, hors corbeille, dans le périmètre
     du lien et lisible par son auteur, fichier `ready` cité par un bloc publié (`file` ou `image`) de ce
     nœud ; rend `id`, `name`, `mime`, `size` et le chemin du nœud, ou rien, la même réponse pour tout
     refus. `duplicate_subtree` remplacée (retirée puis recréée aussitôt, mêmes arguments, mêmes contrôles,
     accordée à `authenticated`) : le type rendu gagne `copied_files`, les paires (ancien, nouveau) des
     fichiers de chaque nœud copié ; chaque fichier qu'un bloc publié d'un nœud copié cite reçoit une ligne
     neuve `pending` sous la copie, et le `file_id` des blocs copiés, donc de l'instantané de la copie, est
     réécrit (ADR-016 § 6, fiche D118) ; le service copie les objets après le commit et passe les lignes à
     `ready`. Table `upload_tickets` (ADR-018 ; empreintes SHA-256 des deux jetons, celui de `curl` et celui
     du formulaire, uniques, jamais un jeton ; personne, `ctx`, type, mode, destination et ses paramètres ;
     `expires_at`, `used_at`), index `(org_id, expires_at)`, RLS d'isolation par organisation (lecture de
     ses tickets et des tickets expirés, insertion attribuée à l'appelant, suppression d'un ticket expiré
     seulement ; aucune mise à jour) ; `consume_upload_ticket(org, empreinte, formulaire)`, `security
     definer`, `search_path` vide, accordée à `anon` seul : un `update` conditionnel sur l'empreinte du
     jeton de la porte appelante, qui sert le ticket une fois, par l'un ou l'autre jeton, rend la personne,
     son e-mail dans `members` et la destination, ou rien.
- `20260930150000_v1_1_3.sql` (version 1.1.3) : les migrations de la version, réunies dans ce fichier, chacune
  sous une bannière qui nomme sa story ; un seul bloc `-- ROLLBACK:` en fin de fichier, les parties dans l'ordre
  inverse.
  1. E11-S19 (ADR-002 § 2 amendé ; HN-E11S19-1) : l'auteur d'un Contexte n'est plus refusé par sa propre
     écriture ; `write` avance la ligne `ctx` de son code à la révision qu'il vient de publier
     (`acceptOwnContextWrite`, `server/ctx.ts`). Policy `ctx_update_own` sur `platform.ctx`, `for update` à
     `authenticated`, en `using` et `with check` : la ligne de l'appelant (`user_id = auth.uid()`) dans une de
     ses organisations (`member_orgs()`) ; `grant update (contexts)` à `authenticated`, sur cette seule colonne.
     Le reste (chemin attendu, révision précédente gardée, Contexte publié à la révision dite) est décidé par
     le service, dans la requête. Aucune table, colonne ni index.
  2. E11-S18 (HN-E11S18-13) : `functions` rejoint les slugs réservés d'une équipe (`teams_slug_reserved`,
     supprimée puis recréée avec la liste d'avant plus `functions`), comme `journal` : `read` y liste les
     fonctions. Une équipe dont le slug est déjà `functions` fait échouer cette partie : lui donner un autre
     slug dans la base (`update platform.teams set slug = …`) avant d'appliquer. Aucune table, colonne ni index.
- `20261001150000_v1_2_1.sql` (version 1.2.1) : `search_content` rend une colonne de plus, `block_total`, le nombre
  de blocs publiés du nœud que la recherche trouve, avant sa coupe à trois blocs par nœud (`null` sur une ligne
  de titre ou de résumé) : `find` dit les blocs qu'il ne montre pas. Le type rendu change : la fonction est
  retirée puis recréée aussitôt, mêmes arguments, mêmes privilèges, le reste à l'identique de 20260930100000.
  Elle commence par un appel à `extensions.similarity`, qui charge la bibliothèque de `pg_trgm` dans la session :
  sans lui, `supabase db push` refuse la clause `set "pg_trgm.similarity_threshold"` de la fonction sur un projet
  Supabase (42501). Aucune table, colonne ni index.
- `20261006090000_platform_connecteurs.sql` (version 1.5.0, prise des connecteurs) : table `connectors` (`name`
  clé, contrôlé comme `connector_activations.connector`, `label`), RLS active, lecture par `authenticated`
  (`connectors_select_authenticated`, `using (true)` : une liste de noms sans organisation), aucune écriture
  accordée ; ses lignes : `mail` et `notion`, puis chaque nom déjà cité par `accounts`, `connector_activations`
  et `sim_outbox`, insérés avant les clés, de sorte qu'un hôte installé l'applique sans échec (un nom hors du
  contrôle la fait échouer, en le nommant). Clés étrangères `accounts_connector_fkey`,
  `connector_activations_connector_fkey` et `sim_outbox_connector_fkey` vers `connectors(name)`, `on update
  cascade` (un renommage se fait à un seul endroit) et `on delete restrict` (un connecteur cité ne se supprime
  pas). `account_secret(compte)`, `security definer`, `search_path` vide, révoquée à `public` et `anon`, accordée
  à `authenticated` : le chiffré du secret au seul membre de l'organisation du compte (`member_orgs`), rien
  sinon ; `secret_ciphertext` reste sans droit de lecture. Pas de nouvelle colonne.
- `20261007090000_platform_connecteurs_declares.sql` (version 1.5.0, moteur des connecteurs décrits) :
  `declare_connector(nom, libellé)`, `security definer`, `search_path` vide, révoquée à `public` et `anon`, accordée à
  `authenticated` : ajoute à `connectors` le nom d'un connecteur que l'hôte déclare (`registerConnectors`), avant sa
  première activation ou son premier compte, `on conflict do nothing` (un nom présent ne change pas, libellé compris) ;
  réservée à un membre d'une organisation (`member_orgs`, sinon `42501`), le nom au motif de `connectors_name_check`, le
  libellé de 80 caractères au plus (`22023`). Aucune table, colonne ni policy. Fichier à part de `20261006090000`, déjà
  appliqué au projet de test ; les deux se fusionnent en `<horodatage>_v1_5_0.sql` avant le tag (D124).
- `20261008090000_platform_comptes_a_champs.sql` (version 1.5.0, comptes à plusieurs champs et réglages) : colonnes
  d'`accounts` `settings` (`jsonb`, `{}`, un objet, contrôle `accounts_settings_check`), `secret_fields` (`text[]`,
  `{}`), `secret_updated_at`, `token_ciphertext`, `token_expires_at`, `status_reason` (500 caractères au plus) ;
  `secret_updated_at` reprend `updated_at` pour un secret déjà posé ; droits de colonnes à `authenticated`, sans
  lecture de `token_ciphertext` ; `account_token(compte)`, `security definer`, `search_path` vide, révoquée à `public`
  et `anon`, accordée à `authenticated` : le chiffré du jeton au seul membre de l'organisation du compte. Fusionnée
  avec les deux précédentes avant le tag.
- `20261014090000_platform_premier_administrateur.sql` (premier administrateur d'une organisation créée par l'équipe
  plateforme, décision du 2026-10-14) : `seat_org_admin(org, personne, email, nom)`, `security definer`, `search_path`
  vide, révoquée à `public`, accordée à aucun rôle (interne, comme `org_skeleton`) : la ligne `members` au rôle `admin`
  (handle, email, nom), ou le rôle `admin` d'un membre présent ; rend `joined`, `promoted` ou `unchanged`.
  `signup_org` réécrite sur elle, même signature et même résultat. `claim_org_admin(org)`, `security definer`,
  `search_path` vide, révoquée à `public`, accordée à `authenticated` : l'appelant de l'équipe plateforme qui
  administre l'organisation (`is_staff()` et `is_org_admin`), email dans les claims, en devient membre `admin`, sinon
  `42501`. Aucune table, colonne ni policy.
- `20261014120000_platform_bloc_integration.sql` (version 1.4.3, bloc « Intégration ») : `blocks_type_check` admet
  `embed` ; `blocks_shape_check` lui ajoute sa forme (texte nul, `url` en `https://` de 9 à 2 000 caractères sans blanc
  ni guillemet, `height` facultative parmi `small`, `medium`, `large`). Les deux contraintes sont retirées puis reposées
  telles que les écrit la partie 3 de `20260930100000_v1_1_0.sql`, le type nouveau en plus : aucun bloc existant ne
  change. Aucune table, colonne ni fonction.
- `20261014130000_platform_chemin_help.sql` (version 1.4.3, guide de la plateforme) : `teams_slug_reserved` admet aussi
  `help`, le chemin où `read` sert le guide : une équipe dont le slug est déjà `help` fait échouer la migration, à renommer
  avant. Fichier à part de `20261014120000`, déjà poussée. Aucune table, colonne ni fonction.
- `20261016090000_platform_consentement.sql` (consentement d'une personne, `oauth2_user`) : `accounts.granted_scopes`
  (les droits accordés au dernier consentement ou renouvellement, en clair) ; la table `connector_consents`, les
  demandes de consentement en cours (empreinte SHA-256 du `state`, jamais le `state` ; personne, organisation,
  connecteur, écran de retour ; dix minutes, consommées une fois), sous RLS : chacun pose, lit et consomme les siennes,
  tout membre purge les échues. Les jetons se rangent dans les colonnes de `20261008090000`.
- `20261017090000_platform_comptes_rattaches.sql` (compte rattaché, `accountIdentity`) : `accounts.linked_id`,
  l'identifiant du compte chez le tiers, et `linked_at`, sans aucun droit de colonne à `authenticated` (l'insertion d'un
  compte passe donc aux droits de colonnes) ; la table `hosted_link_requests`, les demandes de branchement en cours
  (personne, organisation, connecteur, `create` ou `reconnect`, écran de retour ; une heure, consommées par la liaison),
  sous la même RLS que `connector_consents` ; les fonctions `security definer` `account_linked_id` (lecture à l'appel),
  `my_hosted_accounts`, `hosted_linked_elsewhere` et `link_hosted_account`, seul écrivain de `linked_id`, qui refait
  sous verrou les gardes du branchement.
- `20261017150000_platform_etat_des_comptes.sql` (état d'un compte, `marksAccount`) : la marque d'un compte (clé
  refusée, crédits épuisés) dans `accounts.health`, sous `mark` (`{reason, at}`) ; `authenticated` perd l'insertion et
  la mise à jour de `health`, qui ne s'écrit plus que par la fonction `security definer` `mark_account` : poser ou
  lever la marque d'un compte d'une organisation de l'appelant, rien d'autre, sans écriture quand rien ne change.
- `20261018090000_platform_partage_des_comptes.sql` (partage des comptes) : `access_rules` admet une règle
  d'organisation sur un compte (`access_rules_one_subject`) et le niveau `sensitive` sur un compte seulement
  (`access_rules_level_check`) ; les règles de compte à `write` passent à `sensitive`, pour garder ce qu'elles
  ouvraient ; la table `account_share_events`, journal des partages (lue sous RLS par un membre, écrite par le seul
  déclencheur `access_rules_account_share_journal`, fonction `security definer` `account_share_journal`) ;
  `forget_user` met la personne à nul dans ce journal.
- `20261019090000_platform_fichiers_en_transit.sql` (fichier en transit) : `files.node_id` devient facultatif et
  `files.expires_at` apparaît, posée pour un fichier sans nœud et pour lui seul (`files_transit_check`) ; les quatre
  policies de `files` cachent un fichier en transit à tout autre que son auteur (insertion `pending` attribuée à
  l'appelant, avec son échéance) ; les fonctions `security definer` `org_files_bytes` (le quota de l'organisation, les
  fichiers en transit des autres compris, une somme et rien d'autre) et `purge_transit_files` (les échus de
  l'organisation, de toute personne, identifiants seuls). Premier `alter column … drop not null` du paquet, admis par
  `check:migrations` : la colonne admet toute ligne qu'elle admettait.
- `20261019100000_platform_retention.sql` (pseudonymisation, J1) : la fonction `platform.purge_expired(journal_days,
  feedback_days)`, qui retire les lignes de `journal` et `admin_journal` plus anciennes que `journal_days` jours et les
  tickets `feedback` plus anciens que `feedback_days` ; une durée `null` laisse sa table, une durée hors de 1 à 36 500
  est refusée (22023) ; elle rend le nombre de lignes retirées par table. Aucun rôle de session ne l'exécute (`REVOKE`
  de `PUBLIC`, `anon`, `authenticated`) : la connexion d'administration la lance, par `oto-platform journal purge`.
  Aucune table, colonne ni index : elle lit par les index `ts` de la ligne de base.
- `20261019110000_platform_pseudonymes.sql` (pseudonymisation, J2) : la table `platform.pseudonym_orgs`, une ligne par
  organisation (version de clé, sel, témoin de la clé maître, génération), sans aucune personne ; RLS sans politique ni
  privilège. Elle ne se lit que par `platform.pseudonym_org(org, salt, witness)`, qui pose la ligne au premier appel
  (le premier sel gagne) et la rend avec le slug, et ne change que par `platform.invalidate_pseudonyms(org)`, qui
  avance la génération ; toutes deux pour un membre de l'organisation ou l'équipe plateforme (42501 sinon). La ligne
  part avec l'organisation (`ON DELETE CASCADE`).
- `20261019120000_platform_pseudonymes_lecture.sql` (pseudonymisation, J2) : `select` sur `platform.pseudonym_orgs`
  pour `authenticated`, sous la politique `pseudonym_orgs_select_member` (les organisations de l'appelant) : toute
  table de `platform` porte la RLS et une politique (suite d'isolation). La ligne ne nomme personne et ne porte aucune
  clé ; aucune session ne l'écrit.
- `20261019130000_platform_role_serveur.sql` (faits affirmés, lot 1) : exige le rôle `platform_server`, posé par
  `oto-platform db prepare` (lève en le nommant s'il manque, s'il n'hérite pas d'`authenticated` ou si
  `authenticator` en est membre). Réserve à ce rôle `link_hosted_account`, `mark_account`, `join_org`, `signup_org`,
  `purge_transit_files`, `pseudonym_org` et `declare_connector` (révoquées à `public`, `anon`, `authenticated`) ;
  crée `platform.mark_files_ready(org, files)`, seul passage d'un fichier à `ready`, et révoque `update(status)` sur
  `files`. Sur `accounts` : plus d'`update` des colonnes de propriété et d'identité pour `authenticated` ; état,
  raison, réglages, secret, jeton et portées écrits par `platform_server` seul ; l'`insert` réduit aux colonnes que
  la personne choisit. Les échéances que pose le serveur (`files.expires_at` d'un fichier en transit,
  `upload_tickets`, `connector_consents`) sont gardées à l'horloge de la base par `platform.expires_at_clock`
  (42501 sur une autre valeur). Avant de l'appliquer : relancer `oto-platform db prepare`.
- `20261019140000_platform_suppressions.sql` (faits affirmés, suite du lot 1) : `delete` révoqué à `authenticated`
  (donc à `platform_server`) sur `orgs`, `accounts` et `connector_activations`, qu'aucun service ne supprime sous une
  session ; leurs policies `orgs_delete_admin`, `accounts_delete_admin` et `connector_activations_delete_admin`
  neutralisées (`false`, recréées sous leur nom : `check:migrations` refuse un `drop`). Une organisation et ses
  comptes se suppriment par `oto-platform org delete`, les comptes d'une personne oubliée par `forget_user`. Les
  tables où `authenticated` supprime encore sont la liste fermée de `tests/integration/role-du-serveur.test.ts`.
  Aucune table, colonne ni fonction ; rien à relancer avant.
- `20261019150000_platform_role_dans_les_policies.sql` (faits affirmés, suite du lot 1) : les policies
  `members_delete_admin`, `teams_delete_admin`, `team_members_delete_admin`, `org_domains_delete_admin` et
  `orgs_update_admin` exigent le rôle que leur service exige (`is_org_admin` ; pour une adresse, `is_staff()` en plus ;
  pour un membre d'une équipe, aussi le responsable qui retire un membre, par la fonction nouvelle `leads_team`),
  recréées sous leur nom. Un membre simple, sous sa session ou celle du serveur, n'y touche plus aucune ligne.
  `access_rules_delete_manager` et `nodes_delete_manager` restent à l'appartenance. Rien à relancer avant.
- `20261020090000_platform_vues.sql` (1.4.13, accueil) : la table `node_views`, une ligne par page, par personne et
  par jour, le nombre de vues à l'écran ; « Les plus consultés » et la dernière visite de l'accueil la lisent. RLS :
  lecture dans l'organisation, écriture de ses propres lignes sur une page de son organisation, suppression des lignes
  de plus de 90 jours ; clés vers `orgs`, `nodes` et `members` en cascade (une personne retirée ou oubliée emporte ses
  lignes). Additive ; rien à relancer avant.
- `20261020190000_platform_role_dans_les_ajouts_et_modifications.sql` (suite de `20261019150000`) : les policies
  d'ajout et de modification exigent le rôle que leur service exige, sur leur `using` comme sur leur `with check`,
  recréées sous leur nom : `members_insert_admin`, `members_update_admin`, `teams_insert_admin`, `teams_update_admin`,
  `connector_activations_insert_admin` et `connector_activations_update_admin` (`is_org_admin`) ;
  `team_members_insert_admin` (`is_org_admin`, ou responsable de l'équipe pour un membre, `leads_team`) et
  `team_members_update_admin` (`is_org_admin`) ; `invitations_insert_admin` (`is_org_admin`, ou responsable au rôle
  `member` dans son équipe) et `invitations_update_revoke` (l'émetteur ou `is_org_admin`) ; `org_domains_insert_admin` et
  `platform_grants_insert_staff` (`is_staff()` et `is_org_admin`) ; `feedback_update_admin` (`is_org_admin`, et `is_staff()`
  ou l'option « Retours visibles », `feedback_visible` ; `handled_by` à l'appelant) ; `platform_grants_update_revoke` (`is_org_admin` ou `is_staff()`) ; `accounts_insert_admin`
  (compte d'organisation : `is_org_admin` ; d'équipe de l'organisation : `is_org_admin` ou `leads_team` ; le compte
  personnel reste à `accounts_insert_own`) ; `access_rules_insert_manager`, `access_rules_update_manager` et
  `access_rules_delete_manager` (sur un nœud, sa gestion, `node_level_for` ≥ 3 ; `manage` par `is_org_admin`, nœud ou
  compte). Les fonctions `security definer` (`accept_invitations`, `join_org`, `signup_org`, `create_org`,
  `seat_org_admin`, `claim_org_admin`, `teams_lead_sync`) n'y passent pas. Aucune table, colonne ni fonction ; rien à
  relancer avant.
- `20261021090000_platform_role_dans_les_noeuds.sql` (suite de `20261020190000`) : les écritures des nœuds exigent le
  niveau que leur service exige. Mise à jour de `nodes` : la fonction de déclencheur `nodes_gesture_guard` (déclencheurs
  `nodes_guard_gesture`, avant chaque ligne, et `nodes_guard_trash`, en fin d'instruction), sous `authenticated` et
  `platform_server` seulement : date de corbeille `null`, son ancienne valeur ou `now()` ; déplacement et propriétaire,
  gestion (`node_level_for` ≥ 3 sur la ligne d'avant) ; chemin sous le même parent et contenu, écriture (≥ 2) ; parent
  d'arrivée, écriture ; corbeille et restauration, gestion du nœud dont le parent reste en place, lecture de ce qui part
  dessous ; `position` seule, rien ; refus `42501`. Policies recréées sous leur nom : `nodes_delete_manager` (plus de 30
  jours à la corbeille, `is_org_admin` sur un nœud à la corbeille, l'auteur d'une page jamais publiée),
  `node_drafts_update_writer` (≥ 2), `node_shares_insert_member` (≥ 3), `node_shares_update_member` (un lien actif, ≥ 3
  ou `is_org_admin` pour le désactiver), `sim_outbox_update_writer` (un brouillon envoyé au nom de l'appelant),
  `member_exclusions_insert_member` (`is_org_admin`). Une fonction et deux déclencheurs, aucune table ni colonne ; rien à
  relancer avant.
- `20261021100000_platform_role_dans_les_fonctions.sql` (suite de `20261021090000`) : les fonctions `security definer`
  qu'une session exécute et qui écrivent un nœud exigent, sous une personne, le niveau de leur service (`node_level_for`).
  `open_draft`, `publish_node` (la surcharge au tampon ; l'autre l'appelle) et `discard_draft` : l'écriture (≥ 2), un
  nœud caché refusé comme un nœud absent (`42501`) ; `discard_draft` refuse aussi une page jamais publiée (`42501`).
  `duplicate_subtree` : la lecture du nœud (`P0002` comme un nœud absent) et de chaque descendant de `p_nodes` (`22023`
  comme un nœud absent), l'écriture du parent de la copie (`42501`) : un membre ne copie plus sous un dossier qu'il lit
  une page ou des descendants qui lui sont cachés, que la copie, héritant de son parent, lui rendait lisibles. Fonctions
  recréées (`create or replace`) sous leur signature, leurs droits et leur `search_path` ; sans personne, rien ne change.
  Aucune table ni colonne ; rien à relancer avant.
- `20261021110000_platform_role_dans_la_creation.sql` (suite de `20261021100000`) : créer un nœud exige l'écriture de
  son parent (`create`), par la fonction de déclencheur `nodes_gesture_guard`, recréée (`create or replace`) et posée
  avant chaque ajout (`nodes_guard_creation`), sous `authenticated` et `platform_server` seulement (refus `42501`, un
  parent caché comme un parent lu) ; sa branche du contenu ne garde que `updated_by`. `nodes` s'accorde colonne par
  colonne à `authenticated` (et à `platform_server`, qui en hérite) : l'ajout, les colonnes d'`insertNode` (`org_id`,
  `parent_id`, `path`, `kind`, `title`, `summary`, `created_by`, `updated_by`) ; la mise à jour, `parent_id`, `path`,
  `owner_kind`, `owner_team_id`, `owner_user_id`, `updated_by`, `position` et `deleted_at`. Un membre ne se pose plus
  propriétaire d'une page qu'il crée, n'en choisit ni la corbeille, ni l'état, ni la révision, ni l'identifiant, ni les
  dates, ni les métadonnées, ni la position, et ne change plus l'identifiant ni le contenu d'une page (que seul
  `publish_node` publie). `nodes_insert_writer` inchangée. Une fonction recréée, un déclencheur, des droits ; aucune
  table ni colonne ; rien à relancer avant.
- `20261021120000_platform_role_dans_les_blocs.sql` (suite de `20261021110000`) : les policies d'écriture de `blocks`
  (`blocks_insert_writer`, `blocks_update_writer`, `blocks_delete_writer`), recréées sous leur nom, gardent leur
  définition et exigent en plus l'écriture du nœud du bloc (`node_level_for` ≥ 2, comme `requireWrite` des fonctions
  `table.*` et `saveDraft`), sur le `using` comme sur le `with check` : un membre simple n'ajoute, ne modifie ni ne
  supprime plus une ligne d'un tableau qu'il ne fait que lire, ou qui lui est caché, ni le brouillon d'une telle page
  (zéro ligne, ou `42501`). `nodes_gesture_guard`, recréée (`create or replace`), vérifie aussi le dernier auteur d'un
  nœud : posé à l'ajout, ou changé, il vaut `auth.uid()` (`42501`). Les fonctions `security definer` et les cascades ne
  sont pas touchées. Trois policies et une fonction ; aucune table ni colonne ; rien à relancer avant.
- `20261021130000_platform_role_dans_la_lecture.sql` (suite de `20261021120000`) : les policies de lecture du contenu,
  recréées sous leur nom, exigent le niveau du service qui lit : `blocks_select_level` (un bloc publié, la lecture du
  nœud, `node_level_for` ≥ 1, une ligne parmi les tableaux lisibles ; un bloc de brouillon, la lecture de son
  brouillon), `node_drafts_select_writer` (≥ 2), `node_versions_select_level` et `links_select_level` (≥ 1),
  `files_select_member` (son auteur ; un fichier joint, ≥ 1 ou son nœud à la corbeille), `node_shares_select_member`
  (≥ 3 ou `is_org_admin`) : un membre ne lit plus le contenu d'une page qui lui est cachée, le brouillon d'une page
  qu'il ne fait que lire, ni le jeton d'un lien public qu'il ne partage pas. `blocks_insert_writer` et
  `blocks_update_writer` vérifient en plus le dernier auteur d'un bloc (nul ou `auth.uid()`, `42501`). Trois fonctions
  `security definer` (`usage_authorship`, `usage_written`, `usage_published_weeks`) rendent à l'administrateur les
  comptes des statistiques d'usage, que `server/usage-statistics.ts` de la même version appelle. `nodes_select_level`,
  `node_aliases` et `node_views` inchangées. Huit policies et trois fonctions ; aucune table ni colonne ; rien à
  relancer avant.
- `20261021140000_platform_role_dans_la_corbeille.sql` (suite de `20261021130000`) : `files_select_member`, recréée
  sous son nom, perd la branche de la corbeille : le fichier d'une page à la corbeille ne se lit plus que par son
  auteur ou qui lit la page (`node_level_for` ≥ 1). La purge, qui comptait sur elle, passe par deux fonctions
  `security definer`, que `server/nodes/trash.ts` et `server/team-trash.ts` de la même version appellent :
  `purge_trash(org)` (membre de l'organisation, sinon `42501` ; les nœuds à la corbeille depuis plus de 30 jours dont
  tout le sous-arbre l'est aussi, délai fixé en base) et `erase_team_trash(org, team)` (`is_org_admin`, sinon `42501` ;
  les pages de l'équipe à la corbeille, quelle que soit leur date) ; chacune supprime nœuds et fichiers, lus ou non,
  hors racine, `private` et Contextes, et rend les identifiants des fichiers. Une policy et deux fonctions ; aucune
  table ni colonne ; rien à relancer avant.
- `20261021150000_platform_role_dans_les_vues.sql` (suite de `20261021140000`) : `node_views_select_member`, recréée
  sous son nom, ne montre que ses propres lignes ; `node_views_insert_own` et `node_views_update_own` exigent en plus
  la lecture de la page (`node_level_for` ≥ 1) ; le droit DELETE d'`authenticated` sur `node_views` est retiré et
  `node_views_delete_expired` neutralisée (`false`). Deux fonctions `security definer`, que `server/home-contents.ts`
  et `server/node-views.ts` de la même version appellent : `node_view_counts(org, jours, limite)` (membre, sinon
  `42501` ; fenêtre de 1 à 90 jours, sinon `22023` ; les pages vivantes les plus vues, puis celles que l'appelant lit)
  et `sweep_node_views(org)` (membre, sinon `42501` ; les lignes de plus de 90 jours, délai fixé en base).
  `nodes_delete_manager`, recréée sous son nom, perd ses deux branches de la corbeille : sous une session, un nœud ne
  se supprime plus que par son auteur, jamais publié (`undoCreation`). Cinq policies et deux fonctions ; aucune table
  ni colonne ; rien à relancer avant.
- `20261023120000_v1_6_0.sql` (version 1.6.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  sept migrations ajoutées depuis 1.5.1, écrites une par chantier pendant le développement puis réunies avant le tag,
  au contenu identique, dans l'ordre de leurs horodatages ; une bannière nomme le sujet et le fichier d'origine de
  chaque partie, et chaque partie garde son bloc `-- ROLLBACK:` à sa fin (aucune ligne changée) : pour défaire, les
  parties dans l'ordre inverse. Aucune version publiée ne portait les sept fichiers d'origine (§ « Hôtes qui avaient
  appliqué une migration de la 1.6.0 »).
  1. `20261021160000_platform_transit_de_24_heures.sql` (fichier en transit de 24 h, décision du 21/10) : la garde
     `files_expires_at_clock`, recréée sous son nom, exige pour un fichier en transit l'échéance `now()` + 24 heures au
     lieu d'une heure, celle que pose `TRANSIT_HOURS` du paquet de la même version ; les deux concordent, et le paquet et
     la migration s'appliquent ensemble : le paquet sans elle voit toute entrée en transit refusée (`42501`), elle sans
     le paquet refuse l'heure du paquet précédent. Un fichier déjà en transit garde son échéance. Un déclencheur ; aucune
     table, colonne ni fonction ; rien à relancer avant.
  2. `20261021170000_platform_role_dans_la_suppression_des_fichiers.sql` (suite de `20261021140000`, issue #81) :
     `files_delete_member`, recréée sous son nom, exige l'écriture du nœud (`node_level_for` ≥ 2) pour supprimer la ligne
     d'un fichier joint ; un fichier en transit ne se supprime toujours que par son auteur. La purge des envois abandonnés,
     qui comptait sur la policy large, passe par une fonction `security definer` que `server/files/service.ts` de la même
     version appelle : `purge_pending_files(org)` (membre de l'organisation, sinon `42501` ; les lignes `pending` de plus
     d'une heure, délai fixé en base, d'un fichier joint sur toute page, lue ou non, et les envois en transit de
     l'appelant ; ne rend que les identifiants). Une policy et une fonction ; aucune table ni colonne ; rien à relancer
     avant.
  3. `20261021180000_platform_ecriture_des_blocs_par_instruction.sql` (suite de `20261021120000` et `20261021130000`) :
     l'écriture d'un nœud (`node_level_for` ≥ 2) qu'exige l'écriture de ses blocs se juge une fois par nœud et par
     instruction, par un déclencheur de fin d'instruction sur les lignes écrites (`blocks_write_guard`, trois
     déclencheurs : ajout, modification, suppression), sous `authenticated` et `platform_server` : une instruction qui
     touche un nœud qu'on n'écrit pas est refusée en entier (`42501`). `blocks_insert_writer`, `blocks_update_writer` et
     `blocks_delete_writer`, recréées sous leur nom, ne gardent que la forme, l'auteur et le dernier auteur, et pour une
     ligne d'un tableau modifiée ou supprimée l'écriture du tableau sur cette seule ligne (zéro ligne pour qui le lit).
     Même garantie qu'avant ; une page de 1 000 blocs s'écrit en une instruction sous le délai d'une session. Une
     fonction, trois déclencheurs, trois policies ; aucune table ni colonne ; rien à relancer avant.
  4. `20261021190000_platform_trace_des_fichiers_effaces.sql` (fichiers et stockage, § Adresse unique et lecture d'un
     fichier en transit ; durée décidée par Alexis le 21/10) : la trace d'un fichier en transit effacé, échu ou consommé,
     30 jours (`erased_files` : identifiant, organisation, auteur, date, cause, fin de la trace), lisible par son seul
     auteur, hors quota, sans nom ni taille. Un déclencheur (`files_erased_trace`) la pose à la suppression d'une ligne
     `ready` en transit, quel que soit le chemin ; aucune pour une ligne `pending`, ni pour une personne qui n'est plus
     membre. Clés vers `orgs` et `members` en cascade : une organisation supprimée ou une personne retirée, ou oubliée,
     emporte ses traces. `purge_transit_files`, recréée, retire aussi les traces passées. Une table, une fonction, un
     déclencheur, une policy ; rien à relancer avant.
  5. `20261021230000_platform_garder_un_fichier_en_transit.sql` (fichiers et stockage, § Garder un fichier en transit sur
     une page ; étape 3 du chantier « fichier », décidée par Alexis le 21/10) : `keep_transit_file(p_file, p_node)`,
     `security definer`, joint un fichier en transit au nœud et lève son échéance, dans une seule instruction, pour son
     seul auteur, `ready`, non échu, sur un nœud de son organisation hors corbeille, hors tableau, qu'il écrit ; sinon
     `42501`. Aucun privilège de `files` ne s'ouvre. Une fonction ; rien à relancer avant.
  6. `20261021233000_platform_origine_des_fichiers.sql` (fichiers et stockage, § Origine d'un fichier ; étape 4 du
     chantier « fichier », décidée par Alexis le 21/10) : six colonnes facultatives de `files`, `origin_kind` (`upload`,
     `link`, `function`), `origin_function`, `origin_ctx`, `origin_by`, `origin_at`, `copied_from`. Le service écrit les
     trois premières et `copied_from` (`INSERT` accordé sur elles seules) ; le déclencheur `files_origin` (`security
     definer`) pose l'auteur et la date, vérifie que la conversation est celle de l'auteur (`42501` sinon) et, pour une
     copie, reprend l'origine d'une source de la même organisation que l'appelant lit (`42501` sinon). `origin_by` mis à
     nul quand la personne quitte l'organisation ou est oubliée (clé vers `members`). `duplicate_subtree` recréée : ses
     copies portent `copied_from`. Les lignes d'avant restent sans origine ; rien à relancer avant.
  7. `20261022230000_platform_travaux_en_tache_de_fond.sql` (fonctions longues, décidées par Alexis le 22/10) : la table
     `jobs` des travaux en tâche de fond, lisible par son seul auteur, sans aucune écriture sous une session. Arguments et
     résultat chiffrés par le serveur (le coffre) ; empreinte des arguments pour rendre un travail identique en cours
     (index unique partiel). Cinq fonctions `security definer` réservées au rôle du serveur : `enqueue_job` (mise en file
     par l'auteur), `claim_jobs` (`for update skip locked`, bail du délai plus 30 s sous un jeton neuf), `mark_job_sent`,
     `finish_job` (passages conditionnés par l'état et le jeton) et `sweep_jobs` (bail réclamé expiré remis en file, bail
     envoyé expiré `outcome_unknown`, en file depuis 24 h `not_started`, résultat effacé 24 h après la fin, ligne retirée
     30 jours après). Clés vers `orgs` et `members` en cascade : une personne retirée, ou oubliée, emporte ses travaux.
     Une table, cinq fonctions, une policy ; rien à relancer avant.
- `20261028090000_platform_regle_de_la_racine.sql` (règle de la racine, décidée par JB le 28/10 ; droits d'accès,
  § Règles d'accès) : `node_level_of`, re-versionnée à signature identique, ne compte une règle posée sur la racine
  (`guide`) que pour les nœuds dont l'organisation est le propriétaire effectif (Tout le monde, son Contexte compris) ;
  sous une équipe, ou sans propriétaire connu, elle est ignorée, aussi pour le responsable qu'elle nommerait (cas 1 bis) ;
  dans un espace personnel, elle l'était déjà. `node_level_for` et les policies et fonctions qui l'appellent suivent sans
  être recréées. Le paquet de la même version calcule pareil (`nodeLevelOf`) : le paquet sans la migration calcule l'ancien
  droit en base (recherche, policies) et le nouveau dans le service, la migration sans le paquet l'inverse. Une règle déjà
  posée sur la racine garde sa ligne et cesse de compter sous une équipe. Privilèges redits ; aucune table, colonne,
  policy ni index ; rien à relancer avant.
- `20261113180000_v1_7_0.sql` (version 1.7.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  deux migrations ajoutées depuis 1.6.2, écrites une par chantier pendant le développement puis réunies avant le tag,
  au contenu identique, dans l'ordre de leurs horodatages ; une bannière nomme le sujet et le fichier d'origine de
  chaque partie, et chaque partie garde son bloc `-- ROLLBACK:` à sa fin (aucune ligne changée) : pour défaire, les
  parties dans l'ordre inverse. Aucune version publiée ne portait les deux fichiers d'origine (§ « Hôtes qui avaient
  appliqué une migration de la 1.7.0 »).
  1. `20261112090000_platform_commentaires.sql` (commentaires d'une page) : les tables `comment_threads` (un fil sur un
     nœud, ou sur un bloc publié avec un passage cité et la révision du bloc ; `open` ou `resolved`) et `comments`
     (auteur, texte de 1 à 4 000 caractères, membres mentionnés, date de modification). RLS au rôle de leur service :
     lus au niveau lecture du nœud, hors corbeille ; écrits par l'appelant pour lui-même sur un nœud qu'il lit ; l'état
     d'un fil par son auteur ou au niveau écriture ; le texte et la suppression d'un commentaire par son auteur seul ;
     un fil supprimé par son auteur, ses réponses avec lui. Clés vers `orgs` et `nodes` en cascade (une page purgée
     emporte ses fils). `forget_user`, re-versionnée à signature identique, laisse les commentaires et les fils de la
     personne sans elle et la sort des mentions. L'état de l'email groupé (`oto-platform comments notify`) :
     `comment_mails` (le dernier email d'une personne dans une organisation) et `comment_mail_items` (les commentaires
     déjà envoyés à une personne), écrites par la seule connexion d'administration, lues par la personne seule, en
     cascade depuis `members` et `comments`. Quatre tables, cinq index, dix policies ; additive ; rien à relancer avant.
  2. `20261113090000_platform_contact_reserve.sql` (contact d'une organisation) : `org_contact`, re-versionnée à
     signature identique, ne rend plus de ligne qu'à un membre de l'organisation ou à l'équipe plateforme ; un
     non-membre n'en reçoit aucune. Privilèges redits ; aucune table, colonne, policy ni index ; rien à relancer avant.
- `20261117220000_v1_8_0.sql` (version 1.8.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  deux migrations ajoutées depuis 1.7.0, écrites une par lot pendant le développement puis réunies avant le tag, au
  contenu identique, dans l'ordre de leurs horodatages ; une bannière nomme le fichier d'origine de chaque partie, et
  chaque partie garde son bloc `-- ROLLBACK:` à sa fin (aucune ligne changée) : pour défaire, les parties dans l'ordre
  inverse. Aucune version publiée ne portait les deux fichiers d'origine (§ « Hôtes qui avaient appliqué une migration
  de la 1.8.0 »).
  1. `20261114120000_platform_ecran_connecteurs.sql` (écran Connecteurs, lot 1 ; connecteurs et comptes,
     § Écran Connecteurs) : la colonne `accounts.description` (200 caractères au plus, lue par `authenticated`, jamais
     insérée par lui) ; `UPDATE(label, description)` à `platform_server`, qui renomme et décrit un compte une fois décidé
     qui le gère ; `platform.record_account_probe`, `security definer` réservée au rôle du serveur, qui range le dernier
     test d'un compte dans `health.last_probe` ; la policy `connector_activations_insert_server` (activation implicite au
     premier compte d'un connecteur jamais activé, une ligne active au nom de l'appelant) ; l'index unique
     `uq_accounts_org_id_label` (organisation, libellé) remplacé par `uq_accounts_owner_label` (organisation,
     propriétaire, libellé, `nulls not distinct`), plus large : il admet toute ligne qu'admettait l'ancien. Le seul
     retrait d'index admis par `check:migrations` : un index unique remplacé dans le même fichier par un index unique de la
     même table dont les clés couvrent les siennes et en ajoutent. Une colonne, une fonction, une policy, un index
     remplacé ; rien à relancer avant.
  2. `20261116161500_platform_ecran_connecteurs_lot2.sql` (écran Connecteurs, lot 2 ; connecteurs et comptes,
     § Écran Connecteurs) : la colonne `connector_activations.closed_by` (qui a fermé un connecteur ; nulle sur une ligne
     active ou fermée avant ce fichier, aucune ligne réécrite) ; `forget_user`, re-versionnée à signature identique, l'efface
     comme `activated_by` ; `platform.record_account_probe` à cinq arguments (le code de la raison d'un test, rangé sous
     `code`), celle à quatre restant, plus appelée par le paquet ; `platform.forget_account_probe`, qui retire le dernier
     test d'un compte quand sa saisie change. Les deux fonctions neuves sont `security definer`, réservées au rôle du
     serveur. Une colonne, trois fonctions ; rien à relancer avant.
- `20261119210949_v1_9_0.sql` (version 1.9.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  deux migrations ajoutées depuis 1.8.0 (la 1.8.1 n'en ajoute aucune), écrites une par lot pendant le développement
  puis réunies avant le tag, au contenu identique, dans l'ordre de leurs horodatages ; une bannière nomme le fichier
  d'origine de chaque partie, et chaque partie garde son bloc `-- ROLLBACK:` à sa fin (aucune ligne changée) : pour
  défaire, les parties dans l'ordre inverse. Aucune version publiée ne portait les deux fichiers d'origine
  (§ « Hôtes qui avaient appliqué une migration de la 1.9.0 »).
  1. `20261119083000_platform_supervision.sql` (supervision de la plateforme ; administration et cellule, N9) : trois
     fonctions `security definer`, réservées à l'équipe plateforme (`is_staff()`, sinon 42501), exécutables par
     `authenticated` : `staff_org_overview(since)` (identité et chiffres de chaque organisation : membres, équipes,
     appels `tools/call` depuis `since`, connecteurs actifs, comptes ; `since` nul refusé, 22004),
     `staff_org_members(org)` (membres, email, nom, rôle, date d'entrée) et `staff_org_accounts(org)` (comptes
     regroupés par connecteur, titulaire, état et mode) ; `org` nul : toutes les organisations. Ni clé, ni colonne
     `secret_*`, ni libellé ou identifiant de compte, ni contenu. Le paquet sans elle échoue sur la supervision ; aucune
     table, colonne, policy ni index ; rien à relancer avant.
  2. `20261119104631_platform_acces_du_compte.sql` (connecteur à plusieurs accès ; connecteurs et comptes,
     § Plusieurs accès) : la colonne `accounts.access` (le nom de l'accès qui a ouvert le compte, nul pour un connecteur
     à un seul accès ; lue et écrite à la création par `authenticated`, jamais modifiée) et la colonne
     `connector_consents.access` (l'accès d'une demande de consentement), chacune avec sa contrainte de forme. Additif :
     aucune ligne réécrite ; le paquet sans elle échoue sur la lecture des comptes. Rien à relancer avant. Un connecteur
     qui passe d'un accès à plusieurs arrête ses comptes existants (`access` nul) : leur reprise est dans connecteurs et
     comptes, § Plusieurs accès.
- `20261122184838_platform_attente_sans_echeance.sql` (version 1.10.0, sa seule migration, gardée sous
  son nom comme `20261028090000` en 1.6.2 : un seul fichier par version, fiche D124 ; identité et connexion, § Personne en attente, sans email) : `invitations.expires_at` facultatif, sa valeur
  par défaut (sept jours) gardée pour l'invitation envoyée par email ; nul, l'inscription sans email de `member.add`
  (`registerInvitation`), qui n'expire pas. `authenticated` reçoit `insert(expires_at)`. Six fonctions recréées,
  privilèges redits à l'identique, où une échéance nulle compte comme ouverte : `invitations_guard`
  (`already_invited`), `accept_invitations`, `identity_for_caller`, `hook_before_user_created`, `org_usage` et
  `join_org` (plafond des membres). Aucune ligne réécrite ; le paquet sans elle échoue sur `member.add`. Rien à
  relancer avant. Rollback dans le fichier.
- `20261123150000_platform_api_de_l_hote.sql` (version 2.0.0, sa seule migration, gardée sous son nom comme
  `20261122184838` en 1.10.0 : un seul fichier par version, fiche D124 ; fonctions d'un hôte, § Source par
  organisation) : la table
  `platform.host_apis`, une ligne par organisation au plus : l'adresse `https` de l'API de l'hôte, le document OpenAPI
  servi (validé par le profil hôte de la lib de connecteurs), sa version, son `ETag`, les dates de service et de
  rafraîchissement, et le dernier refus (adresse, date, problèmes) ; un refus ne remplace jamais le document servi.
  Lue par les membres de l'organisation (`member_orgs()`), écrite par l'équipe plateforme (`member_orgs()` et
  `is_staff()`) ; ni secret, ni colonne de personne ; jamais exportée (`NEVER_EXPORTED`). Additif ; le paquet sans elle
  échoue sur le catalogue d'une organisation. Rien à relancer avant.
- `20261127170000_platform_connecteurs_prives.sql` (version 2.1.0, sa seule migration, gardée sous son nom comme
  `20261123150000` en 2.0.0 : un seul fichier par version, fiche D124 ; connecteurs privés, § Stockage) : les tables
  `platform.private_connectors` (un connecteur privé par espace servi `custom_…`, unique dans l'organisation ; sa clé
  interne `custom_<8 hex>`, unique dans l'instance ; sa version servie ; son retrait, qui garde clé et historique) et
  `platform.private_connector_versions` (chaque version enregistrée, en ajout seul : le document validé, la version
  qu'un retour reprend, sa purge, sa date ; clé composée qui la garde dans l'organisation de son connecteur ; seule la
  commande `private-connector purge-version`, sous le rôle propriétaire, remplace un document par un tombeau `{}`). La
  version servie existe toujours (clé étrangère contrôlée en fin de transaction). Lues par les membres
  de l'organisation (`member_orgs()`) ; écrites sous le rôle du serveur seul (`platform_server` : `insert`, et
  `update(version, removed_at)` sur la première), pour l'équipe plateforme sur une organisation qu'elle atteint
  (`member_orgs()` et `is_staff()`) ; aucune suppression sous une session. Ni secret, ni colonne de personne ; jamais
  exportées (`NEVER_EXPORTED`), supprimées avec l'organisation. Additif ; le paquet sans elles échoue sur
  l'administration d'un connecteur privé. Rien à relancer avant.
- `20261129180000_platform_origine_du_secret.sql` (version 2.2.0, sa seule migration, gardée sous son nom comme
  `20261127170000` en 2.1.0 : un seul fichier par version, fiche D124 ; connecteurs privés, exposition, § Origine d'un secret) : la colonne
  `platform.accounts.secret_origin`, l'origine de la définition servie d'un connecteur privé quand le secret d'un de ses
  comptes est posé ; à l'appel, une origine changée depuis refuse le compte jusqu'à une nouvelle saisie. Nulle pour un
  compte d'un connecteur de l'instance. Lue par `authenticated`, mise à jour sous le rôle du serveur seul
  (`platform_server`), avec le secret. Additif ; le paquet sans elle échoue sur la saisie d'un secret et sur l'appel
  d'un compte. Rien à relancer avant.
- `20261202185231_v2_3_0.sql` (version 2.3.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  quatre migrations ajoutées depuis 2.2.0, écrites une par lot pendant le développement puis réunies avant le tag, au
  contenu identique, dans l'ordre de leurs horodatages ; une bannière nomme le fichier d'origine de chaque partie, et
  les parties 2 à 4 gardent leur bloc `-- ROLLBACK:` à leur fin (aucune ligne changée) : pour défaire, les parties dans
  l'ordre inverse. Aucune version publiée ne portait les quatre fichiers d'origine (§ « Hôtes qui avaient appliqué une
  migration de la 2.3.0 »).
  1. `20261130150000_platform_conversation_d_un_ctx.sql` (contexte servi, § Le code `ctx`) : la colonne `ctx.root`, le
     code qui a ouvert la conversation, posée quand un code en remplace un autre (code périmé renouvelé, `context` léger
     dont un Contexte a changé), nulle pour le premier code ; les statistiques comptent une conversation par
     `coalesce(root, code)`. Écrite à l'émission, sous le privilège d'insertion existant ; exportée, remplacée à
     l'import comme `code`. Additif, aucune ligne réécrite ; le paquet sans elle échoue à l'émission d'un code. Rien à
     relancer avant.
  2. `20261201100000_platform_profil_d_arrivee.sql` (le nom d'une personne qui arrive dans un espace, décidé par JB le
     19/11, borné le 26/11 ; identité et connexion) : la fonction `members_profile_on_arrival` et son déclencheur
     `before insert` sur `members` : dans un espace que la personne crée (l'organisation née dans la transaction de son
     arrivée, sans membre avant elle), un profil sans nom reprend le nom, le prénom et le nom de famille du profil de la
     même personne dans un autre espace, chacun coupé à 80 caractères ; rejoindre l'espace d'un autre laisse le profil
     vierge. Aucune ligne existante reprise ; aucune table, colonne ni policy. Le paquet ne dépend pas d'elle ; rien à
     relancer avant.
  3. `20261201120000_platform_copie_garde_les_masquages.sql` (droits d'accès, § Règles d'accès) : `duplicate_subtree`
     recréée sous sa signature, son retour et son droit : chaque copie reprend les règles `none` de son original,
     `created_by` à l'appelant ; quand elles cachent la copie à qui copie, qui lit l'original, une règle à son seul nom
     lui rend sur cette copie le niveau auquel il lit l'original. Aucune table, colonne ni policy ; rien à relancer
     avant. Rollback dans le fichier.
  4. `20261201150000_platform_equipes_d_une_invitation.sql` (identité et connexion, § Personne en attente, sans email) :
     la table `platform.invitation_teams` (`invitation_id`, `team_id`, clé composée ; index sur `team_id`), les équipes
     où une personne invitée ou inscrite sans email entre à sa première connexion. Lue par l'administrateur et le
     responsable de l'équipe de la ligne, ajoutée et retirée par eux sur une invitation ouverte, une équipe de la même
     organisation (`is_org_admin`, `leads_team`) ; aucune colonne de personne. `invitations.team_id` reste, écrit comme
     avant avec la première équipe ; le déclencheur `invitation_teams_from_team_id` (`security invoker`, exécutable par
     aucun rôle client) la recopie dans la table, et les invitations déjà écrites y entrent à l'application (aucune
     ligne d'`invitations` réécrite). `accept_invitations` recréée, privilèges redits, ne lit plus que
     `invitation_teams`, et prend d'abord le verrou de classe 7101 de chaque invitation ouverte (organisation, adresse),
     celui que prend `changeInvitationTeams` avant d'écrire les équipes. Second changement, l'espace d'un contenu
     (droits d'accès, règle de JB du 27/11, qui remplace D18 B) : `nodes_gesture_guard` recréée (`create or replace`,
     corps de `20261021120000`), un propriétaire de nœud changé sous une session exigeant en plus l'écriture (2) de
     l'appelant dans l'espace qui le reçoit, lue sur la ligne écrite : l'appelant seul pour une personne, la racine pour
     l'organisation, le dossier de l'équipe, le parent pour un propriétaire hérité ; refus `42501`. `transferOwner`
     décide la même règle avant d'écrire. Additif ; le paquet sans elle échoue sur l'invitation et la liste des
     invitations ; un paquet plus ancien avec elle garde son comportement (une équipe), et son `transfer_owner` vers un
     espace où l'appelant n'écrit pas est refusé par la base (`42501`, traduit en `forbidden`). Rien à relancer avant.
     Rollback dans le fichier.
- `20261203120000_v2_4_0.sql` (version 2.4.0 ; un seul fichier de migration par version publiée, fiche D124) : la
  migration ajoutée depuis 2.3.0, écrite pendant le développement puis réunie avant le tag, au contenu identique, sous
  une bannière qui nomme son fichier d'origine, son bloc `-- ROLLBACK:` à sa fin. Aucune version publiée ne portait le
  fichier d'origine.
  1. `20261203120000_platform_jeton_d_invitation.sql` (identité et connexion, mode Supabase, le jeton d'une
     invitation) : la colonne `invitations.token_hash` (empreinte SHA-256 en hexadécimal, contrôlée par
     `invitations_token_hash_check`, écrite par `inviteMember` sous la session de qui invite), la fonction
     `verify_invitation_token(email, token)` (`security definer`, accordée au seul `supabase_auth_admin` quand le rôle
     existe) et `hook_before_user_created` recréé (corps de `20261122184838`, droit inchangé) : une invitation ouverte
     qui porte une empreinte n'admet que son jeton, lu dans les métadonnées du compte demandé ; une invitation ouverte
     sans empreinte, écrite avant ou inscrite sans email, admet l'adresse comme avant. Additif, aucune ligne réécrite ;
     le paquet sans elle échoue à l'invitation par email. Rien à relancer avant. Rollback dans le fichier.
- `20261207120000_platform_teinte_prune.sql` (une neuvième teinte, Prune, charte d'oto.now) : `update_my_profile`
  re-versionnée avec sa signature et ses privilèges, son corps celui de `20260928110000` ; la couleur d'une personne
  (`theme`) peut être `prune`. Additif, aucune table ni colonne, aucune ligne réécrite ; le paquet sans elle refuse
  `prune` dans Profil (22023). Rien à relancer avant. Rollback dans le fichier.
- `20261210073911_platform_retour_commun_du_consentement.sql` (non publiée ; connecteurs et comptes, § Consentement
  d'une personne) : la colonne `connector_consents.origin` (l'origine de confiance de l'organisation d'où part un
  consentement, `https://<hôte>[:port]`, `http` sur le poste local seul, 300 caractères au plus ; nulle sans elle et pour
  une demande posée avant), écrite au départ par le seul rôle du serveur (`platform_server`), et la fonction `platform.connector_consent_origin(p_state_hash)` (`security
  definer`, `stable`, exécutable par `anon` seul), qui rend l'origine retenue d'une demande en cours par l'empreinte de
  son `state`, si son hôte est une adresse de l'organisation de la demande (`org_domains`), sans la consommer : le retour commun
  d'un hôte qui déclare `consentReturnOrigin` y lit où renvoyer le navigateur. Additif ; le paquet sans elle échoue au
  départ d'un consentement ; un paquet plus ancien avec elle laisse la colonne nulle. Rien à relancer avant. Rollback
  dans le fichier.
- `20261210074618_platform_espace_ecrit.sql` (l'espace écrit sur le nœud, décidé avec JB le 03/11 ; droits d'accès,
  § Propriétaires, déplacements, personnel) : chaque nœud reçoit, figé dans `owner_kind`, `owner_team_id` et
  `owner_user_id`, le propriétaire qu'il héritait (aucune visibilité ne change, `updated_at` gardé) ; contrainte
  `nodes_owner_written_check` (propriétaire toujours écrit) ; déclencheur `nodes_owner_at_creation` (un ajout sans
  propriétaire prend celui de son parent ; sous une session, seul celui du parent ou le Privé de
  l'auteur, sinon `42501`) et ajout des trois colonnes accordé à `authenticated` ; `node_owner` rend le propriétaire du
  nœud et le haut de son espace ; `node_level_of` re-versionnée à signature identique (le propriétaire lu sur le nœud, le
  plancher d'un espace personnel au haut de cet espace) ; `duplicate_subtree` re-versionnée sur le corps de `20261202185231`, qui garde les masquages (la copie prend l'espace de sa
  source, sauf celle du contenu d'une autre personne, à l'appelant ; la page d'une autre personne se copie sous le
  Privé de l'appelant). Le paquet de la même version calcule pareil (`nodeLevelOf`) et choisit l'espace d'une création (`write`).
  Avant toute écriture, la reprise compte les contenus Privés qui recevraient le partage d'un dossier de la même
  personne au-dessus d'eux (le plancher d'un Privé monte au haut de son espace) et s'arrête s'il y en a, sans rien
  écrire (`espace_ecrit_partages_herites`, P0001) : les ranger hors de ce dossier ou retirer le partage, puis rejouer.
  La reprise coupe `set_updated_at` et `nodes_guard` le temps de son UPDATE (un membre retiré garde son espace
  personnel, que la garde refuserait de recopier), puis rend leur mode aux contraintes (seule la clé différée de
  `owner_team_id` passe en immédiat, le temps de rallumer les déclencheurs) ; elle réécrit tous les nœuds sans
  propriétaire en une transaction qui bloque les écritures sur `nodes`. Deux versions du paquet sur une même base
  (canari et production) ne tiennent pas autour d'elle : l'ancien paquet sur base migrée échoue sur `transfer_owner`
  `inherit` (23514), le nouveau sur base non migrée refuse toute création privée par défaut (42501) ; migration, puis
  paquet sur tous les hôtes de la base à la fois.
  Privilèges redits ; aucune table, colonne, policy ni index. Seule migration de la 2.10.0 : rien à réunir.
- `20261217105132_v3_0_0.sql` (version 3.0.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  douze migrations ajoutées depuis 2.10.0, écrites une par chantier pendant le développement puis réunies avant le tag,
  au contenu identique, dans l'ordre de leurs horodatages (`scripts/reunir-migrations.mjs`) ; une bannière nomme le
  fichier d'origine de chaque partie, et chaque partie garde son bloc `-- ROLLBACK:` à sa fin quand elle en a un (aucune
  ligne changée) : pour défaire, les parties dans l'ordre inverse. Aucune version publiée ne portait les douze fichiers
  d'origine (§ « Hôtes qui avaient appliqué une migration de la 3.0.0 »). Elle s'applique avant de déployer le paquet :
  sans elle, tout appel d'une fonction à coût sur la clé de l'hôte est refusé, la lecture des comptes et le retour d'un
  branchement hébergé échouent.
  1. `20261211141649_platform_sieges_des_connecteurs.sql` (sièges désignés d'un connecteur à clé de l'hôte, connecteurs et
     comptes § Compte de l'hôte et compte rattaché) : la table `connector_seats` (organisation, connecteur, personne,
     `assigned_by`, `assigned_at` ; clé primaire `(org_id, connector, user_id)`), sa clé vers `members` en cascade (un
     non-membre refusé, le siège d'une personne retirée libéré dans la même transaction), sa clé vers `connectors`, un index
     `(org_id, user_id)` ; RLS : lecture par les membres, ajout sous le rôle du serveur seul (`platform_server`), retrait par
     `release_seat_accounts` seule, aucune mise à jour. La table `hosted_releases` (connecteur, identifiant chez le tiers, raison, date ; clé primaire
     `(connector, linked_id)`, clé vers `connectors`, aucune vers `orgs`) : les identifiants libérés en attente de suppression
     chez le tiers, lus par le rôle du serveur seul, écrits par les fonctions qui suivent. `hosted_ids_released`
     (identifiants qu'aucun compte en usage ne porte plus : non désactivé et, compte personnel, dont la personne est encore
     membre) et `queue_hosted_releases` (sous le verrou 7601 de chaque identifiant, celui de `link_hosted_account` ; met en
     attente et rend), appelées par les seules fonctions de la base ; `release_seat_accounts`, accordée au rôle du serveur
     seul (retrait d'une désignation : la ligne de membre verrouillée d'abord, comme le retrait d'un membre, la désignation
     supprimée, comptes désactivés `seat_removed`, identifiants mis en attente et rendus ; `null` sans désignation) ; les
     déclencheurs `members_release_hosted` (après le retrait d'un membre : ses comptes reliés de l'organisation désactivés
     `member_removed`, identifiants mis en attente) et `accounts_release_hosted` (après la suppression d'un compte relié,
     organisation comprise). `link_hosted_account` re-versionnée à signature identique (la ligne de membre partagée au
     contrôle d'appartenance, lue dans `members` ; l'identifiant relié sort de `hosted_releases`). Reprise unique à l'application
     (`release_orphan_hosted_accounts`) : les comptes reliés en usage d'une personne qui n'est plus membre de leur
     organisation passent `disabled` (`member_removed`), leurs identifiants libérés en file. `forget_user` re-versionnée à signature identique (les sièges de la personne, `assigned_by`).
     Additif, sauf la reprise (des comptes orphelins désactivés) ; le paquet sans elle échoue sur les seules routes des
     sièges. Rien à relancer avant.
     Rollback dans le fichier.
  2. `20261215004835_platform_date_du_jeton.sql` (connecteurs et comptes, § Comptes à plusieurs champs et
     réglages) : la colonne `accounts.token_obtained_at`, la date d'obtention du jeton rangé dans `token_ciphertext`, posée à
     chaque écriture du jeton et effacée avec lui, lue par `authenticated`, écrite sous le rôle du serveur seul
     (`platform_server`). Après un 401, le jeton d'un échange obtenu depuis moins d'une minute ne se renouvelle pas.
     Additif ; le paquet sans elle échoue sur l'appel d'un compte à jeton ; un paquet plus ancien avec elle la laisse
     telle quelle. Rien à relancer avant. Rollback dans le fichier.
  3. `20261215154439_platform_grand_livre.sql` (connecteurs et comptes, § Grand livre de la clé de l'hôte ;
     oto-now/oto-core#353, #70) : la table `platform.usage_ledger`, une ligne par unité de chaque appel servi par la clé de
     l'hôte d'une fonction qui déclare un `cost` (appel, organisation, personne, compte, connecteur, fonction, unité, pire
     cas, quantité, état `held` ou `settled`, source de la quantité réglée, dates de réservation, d'échéance et de
     règlement ; source `unknown_outcome` pour un envoi resté sans réponse ; quantités positives ou nulles et finies, ni `NaN` ni
     `Infinity`), qu'aucune session ne voit ni n'écrit (lecture
     accordée aux personnes, fermée par `usage_ledger_select_none`, `false`, comme le lexique ; aucun droit d'écriture ;
     effacée avec son organisation, en cascade) ; cinq fonctions `security definer` accordées au
     rôle du serveur seul, en session sans personne (une transaction qui porte une personne lève 42501) : `hold_usage`
     (réserve au pire cas, sur un compte de l'organisation et du connecteur), `settle_usage` (règle une réservation en
     cours), `release_usage` (supprime une réservation en cours), `sweep_usage` (règle au pire cas les réservations
     échues, `swept`) et `read_usage` (les quantités réglées d'un mois, à la date de règlement, et au mois en cours les
     réservations) ; `forget_user` re-versionnée à signature identique, son corps celui de `20261211141649` (la personne
     s'efface du grand livre, `user_id` à nul). Additif ; le paquet sans elle refuse tout appel d'une fonction à coût sur
     la clé de l'hôte (`internal`, rien n'est envoyé) ; un paquet plus ancien avec elle n'y écrit rien. Rien à relancer
     avant. Rollback dans le fichier.
  4. `20261215171049_platform_decompte_des_sieges.sql` (sièges ramenés au plafond par le serveur de l'hôte, connecteurs et
     comptes § Compte de l'hôte et compte rattaché) : `release_seat_holder`, le cœur du retrait d'une désignation sorti de
     `release_seat_accounts` (appelée par les fonctions de la base seules) ; `release_seat_accounts` re-versionnée à
     signature identique (le contrôle de l'appelant, le verrou des limites de l'organisation, celui de `trim_host_seats`,
     puis le cœur : un retrait concurrent d'une mise au plafond ne libère pas un siège de trop) ; `org_slug(organisation)` et
     `trim_host_seats(organisation, connecteur, plafond)`, `security definer` accordées au rôle du serveur seul, en session
     sans personne (une transaction qui porte une personne lève 42501) : l'adresse courte d'une organisation par son identifiant, et le retrait des désignations les plus
     récentes au-delà du plafond, sous le verrou des limites, avec une ligne au journal de l'organisation sans personne ;
     `connector_seats.assigned_at` par défaut à `clock_timestamp()` (l'heure de l'écriture, sous le verrou des limites,
     et non le début de la transaction : l'ordre des désignations suit celui où elles ont été comptées).
     Additif, aucune ligne réécrite ; le paquet sans elle échoue sur `syncHostSeats` seul. Rien à relancer avant. Rollback
     dans le fichier.
  5. `20261215171246_platform_garde_des_sieges.sql` (garde des sièges au branchement, connecteurs et comptes § Compte de
     l'hôte et compte rattaché) : `holds_host_seat(organisation, personne, connecteur, plafond)`, `security definer`
     accordée au rôle du serveur seul : sous la ligne de membre de la personne partagée jusqu'à la fin de la transaction,
     vrai si sa désignation est parmi les `plafond` premières (date de désignation puis personne) ; la surcharge
     `link_hosted_account(…, p_seats_max integer)` (corps de 20261211141649, plus le refus `seat_required` quand le
     plafond est donné et le siège manque), accordée au rôle du serveur seul ; `link_hosted_account` à quatre paramètres
     re-versionnée à signature identique, qui appelle la surcharge sans plafond. Additif, aucune ligne réécrite ; le paquet
     sans elle échoue au retour de tout branchement hébergé. Rien à relancer avant. Rollback dans le fichier.
  6. `20261215171311_platform_conservation_grand_livre.sql` (connecteurs et comptes, § Grand livre de la clé
     de l'hôte, Conservation) : `platform.purge_usage(p_months)`, `security definer`, `search_path` vide, exécutable par
     aucun rôle de session (connexion d'administration seule, comme `purge_expired`) : retire, dans toutes les organisations,
     les lignes réglées du grand livre avant le début du mois civil UTC situé `p_months` mois avant le mois courant (avec
     12, une ligne réglée en janvier 2026 part à partir du 1er février 2027), jamais une réservation en cours ; rend le
     nombre de lignes retirées ; une durée nulle ne purge rien, hors de 1 à 1 200 mois elle est refusée (22023). Un index
     `usage_ledger_settled_at_idx` sur `settled_at` des lignes réglées sert ce balayage de toutes les organisations.
     Additif ; seul `oto-platform journal purge --usage-months` l'appelle : un paquet plus ancien l'ignore. Rien à relancer
     avant. Rollback dans le fichier.
  7. `20261215230016_platform_apercu_des_sieges.sql` (aperçu de la mise au plafond, connecteurs et comptes
     § Compte de l'hôte et compte rattaché) : `preview_host_seats(organisation, connecteur, plafond)`, `stable`,
     `security definer`, accordée au rôle du serveur seul, en session sans personne (une transaction qui porte une personne
     lève 42501) : le nombre de désignations au-delà du plafond, rangées comme `trim_host_seats` les garde, et celui des
     comptes que leur retrait désactiverait ; rien n'est écrit, aucun verrou. Additif ; le paquet sans elle échoue sur
     `previewHostSeats` seul. Rien à relancer avant. Rollback dans le fichier.
  8. `20261216090923_platform_auteur_du_compte.sql` (connecteurs et comptes, § Écran Connecteurs, « Le
     détail ») : la colonne nullable `accounts.created_by`, qui a ajouté le compte, remplie par la base à l'insertion
     (`default auth.uid()`), lue par `authenticated` (droit de lecture de la colonne), jamais insérée ni modifiée par lui ;
     l'écran en tire « Ajouté par … le … » d'un connecteur d'équipe ou de l'organisation. Aucune reprise : les comptes
     existants restent à nul (auteur inconnu, rien d'affiché). `forget_user` re-versionnée à signature identique, son corps
     celui de `20261215154439` plus l'effacement de `created_by` (le compte reste). Additif ; le paquet sans elle échoue à
     la lecture des comptes (`column a.created_by does not exist`) : appliquer la migration avant de déployer le paquet ;
     un paquet plus ancien avec elle laisse la colonne se remplir sans la lire. Rien à relancer avant. Rollback dans le
     fichier.
  9. `20261216091000_platform_cle_du_client_contournee.sql` (connecteurs et comptes, § Grand livre de la clé
     de l'hôte, la clé du client contournée) : la colonne `usage_ledger.client_key_bypassed` (`false` par défaut, lignes
     déjà écrites comprises), un appel servi par la clé de l'hôte alors que l'organisation avait son propre compte du
     connecteur, sous le niveau qu'exige la fonction pour la personne ou en erreur ; `hold_usage` à dix paramètres, le dernier la
     marque, sans défaut, accordée au rôle du serveur seul ; celle à neuf re-versionnée à signature identique, qui
     l'appelle avec `false` (un seul corps) ; `read_usage` supprimée puis recréée, son type de retour changeant : elle
     rend `client_key_bypassed` et regroupe aussi par elle (aucune version publiée ne la lit). Additif ; le paquet sans
     elle refuse tout appel d'une fonction à coût sur la clé de l'hôte (`internal`, rien n'est envoyé) et `readUsage`
     échoue : elle s'applique avant le paquet ; un paquet plus ancien avec elle réserve sans marque. Rien à relancer
     avant. Rollback dans le fichier.
  10. `20261216151041_platform_seuils_pg_trgm_dans_le_corps.sql` (base et portabilité, § Port de base,
      restauration sans superutilisateur) : `lexicon_fix`, `route_candidates` et `search_content` recréées (`create or
      replace`, signatures, types rendus, attributs et privilèges inchangés) sans clause `set "pg_trgm.…"` dans leur
      en-tête : chacune pose ses seuils au début de son corps (`set_config(…, true)`, 0,43 et 0,43 pour `route_candidates`,
      0,3 pour les deux autres) et rend à l'appelant, en sortie, la valeur qu'elle a trouvée. `lexicon_fix` et
      `route_candidates` passent en `plpgsql`, leur requête à l'identique : mêmes résultats, mêmes index de trigrammes. Un
      `pg_restore` par un rôle non superutilisateur, dans une base où `pg_trgm` est déjà installée, ne refuse plus ces trois
      fonctions (42501). Aucune table, colonne, policy ni index ; rien à relancer avant. Rollback dans le fichier.
  11. `20261217062640_platform_sieges_lus_sans_personne.sql` (décompte des sièges et file des identifiants
      libérés pour le serveur de l'hôte, connecteurs et comptes § Compte de l'hôte et compte rattaché) : trois fonctions
      `security definer`, accordées au rôle du serveur seul, en session sans personne (une transaction qui porte une
      personne lève 42501). `host_seats_usage(organisation, connecteur)`, `stable` : les désignées et les comptes branchés,
      comptés comme `orgLimitsView`. `pending_hosted_releases(connecteur)`, `stable` : les identifiants en attente
      qu'aucun compte en usage ne porte. `settle_hosted_release(connecteur, identifiant)` : sous le verrou de l'identifiant,
      le sort de la file s'il est toujours libéré. Additif ; le paquet sans elle échoue sur `hostSeatsUsage`,
      `pendingHostedReleases` et `settleHostedRelease` seuls. Rien à relancer avant. Rollback dans le fichier.
  12. `20261217065217_platform_organisation_designee_par_l_hote.sql` (identité et connexion, § Organisation et
      appartenance) : `org_by_id(id)`, `stable`, `security definer`, les colonnes d'`org_by_host`, exécutable par `anon`
      et `authenticated` comme elle : l'organisation qu'un hôte désigne par son id, lue avant toute appartenance (entrée
      sans invitation, refus `not_member`, liens publics, dépôt par lien). `connector_consent_origin` recréée (`create or
      replace`, signature et privilèges inchangés) : elle rend aussi l'origine retenue dont l'hôte n'est l'adresse d'aucune
      organisation (l'adresse commune d'un hôte qui sert plusieurs organisations), et refuse toujours celle d'une autre
      organisation. Aucune table, colonne, policy ni index ; additif, rien à relancer avant. Rollback dans le fichier.
- `20261218100938_v3_2_0.sql` (version 3.2.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  quatre migrations ajoutées depuis 3.1.0, écrites une par chantier pendant le développement puis réunies avant le tag,
  au contenu identique, dans l'ordre de leurs horodatages (`scripts/reunir-migrations.mjs`) ; une bannière nomme le
  fichier d'origine de chaque partie, et chaque partie garde son bloc `-- ROLLBACK:` à sa fin (aucune ligne changée) :
  pour défaire, les parties dans l'ordre inverse. Aucune version publiée ne portait les quatre fichiers d'origine
  (§ « Hôtes qui avaient appliqué une migration de la 3.2.0 »). Elle s'applique avec le paquet : sans elle, la
  personne d'un espace personnel qui partage un dossier avec sa propre équipe ne peut plus retirer ce partage (RLS),
  la suppression du compte personnel d'un membre parti échoue, et la base admet sous une session des règles que le
  service refuse. Aucune table, colonne ni index ; rien à relancer avant.
  1. `20261218010758_platform_prive_garde_la_gestion.sql` (droits d'accès, § Niveaux et calcul, décidé par
     Alexis le 18/12/2026) : `node_level_of` re-versionnée à signature identique, sur le corps de `20261210074618` ; une
     étape (1 ter) rend la gestion à la personne qui porte le nœud (`owner_kind` `user`) avant toute règle, de personne,
     d'équipe ou d'organisation, comme pour ses comptes : partager un dossier de son Privé avec sa propre équipe ne lui
     retire plus la gestion. Le cas de l'étape (3) qui la lui rendait, devenu inatteignable, est retiré. Le paquet de la
     même version calcule pareil (`nodeLevelOf`) et refuse une règle qui la nommerait sur son propre Privé (`owner_subject`).
     Une règle déjà posée qui la nomme garde sa ligne et cesse de compter pour elle. Privilèges redits ; aucune table,
     colonne, policy ni index ; rien à relancer avant. Le paquet sans elle : le service lui donne la gestion, mais la base
     (`node_level_for`, que lisent les policies et la recherche) lui laisse le niveau de la règle, et ses gestes de gestion
     (retirer le partage) échouent sous la RLS. Rollback dans le fichier.
  2. `20261218013706_platform_compte_d_un_membre_parti.sql` (le compte personnel d'un membre parti, décidé
     par Alexis le 15/12/2026 ; droits d'accès, § Partage d'un compte de connecteur) : la fonction
     `platform.delete_departed_account(p_account)` (`security definer`, exécutable par `authenticated`), qui, pour qui
     administre l'organisation du compte (`is_org_admin` : son administrateur, ou l'équipe plateforme sous un accès en
     cours), prend le verrou 7901 de la paire (organisation, personne), puis relit sous le verrou de la ligne du compte que
     le compte est le compte personnel de cette personne et qu'elle n'est plus membre, puis le supprime (règles, journal
     des partages et messages simulés en cascade) ; `false` sans rien écrire sinon. Le déclencheur
     `members_entry_serialized` (`before insert` sur `members`) prend le même verrou avant toute entrée d'un membre :
     suppression et retour d'un membre sérialisés. La suppression directe reste fermée aux sessions
     (`accounts_delete_admin`). Additif, aucune table, colonne, policy ni index ; le paquet sans elle ne supprime aucun
     compte, un paquet plus ancien avec elle ne l'appelle pas. Rien à relancer avant. Rollback dans le fichier.
  3. `20261218091116_platform_base_garde_la_gestion_du_prive.sql` (droits d'accès, § Sécurité et
     confidentialité ; mise en cohérence avec la règle du 18/12/2026, `20261218010758`) : la base dit la même chose que le
     service sur la personne d'un espace personnel, qui garde la gestion de ses nœuds. `nodes_gesture_guard`, sur le corps
     de `20261202185231`, ne change le propriétaire d'un nœud qui porte une personne que sous la session de cette personne
     (une connexion privilégiée n'est pas jugée, comme pour les autres gestes de la garde). `access_rules_insert_manager`
     et `access_rules_update_manager`, sur leur forme de `20261020190000`, refusent une règle dont `subject_user_id` est la
     personne qui porte le nœud visé (`owner_subject` dans le service). `duplicate_subtree`, sur le corps de
     `20261210074618`, ne reprend aucune règle `none` qui nomme la personne d'une copie Privée. Mêmes signatures,
     privilèges redits ; aucune table, colonne ni index ; les règles déjà posées qui nomment cette personne restent. Le
     paquet sans elle : le service refuse ces règles, la base les admet sous une session. Rien à relancer avant. Rollback
     dans le fichier.
  4. `20261218094438_platform_base_juge_les_regles_de_compte.sql` (droits d'accès, § Sécurité et
     confidentialité ; mise en cohérence) : la base dit la même chose que le service sur l'auteur d'une règle de compte.
     `account_level_of(personne, compte)`, nouvelle, `security definer`, exécutable par aucun rôle, porte en SQL le calcul
     d'`accountLevelOf` (personne d'un compte personnel, administrateur ou équipe plateforme sous un accès en cours hors
     compte personnel, responsable de l'équipe propriétaire sans règle qui le nomme, règles de la personne puis de ses
     équipes, défaut du propriétaire ouvert par une règle d'organisation) ; `manages_account(compte)` dit si l'appelant
     gère le compte et `may_clean_departed_account(compte)` dit le droit de l'administrateur sur le compte personnel
     d'un membre parti, toutes deux à `authenticated` ; le nom `account_level_for` de la V1 n'est pas repris. `access_rules_insert_manager` et `access_rules_update_manager`, sur leur forme de
     `20261218091116`, et `access_rules_delete_manager`, sur sa forme de `20261020190000`, exigent pour une règle de compte
     la gestion du compte (`manages_account`), le retrait aussi `may_clean_departed_account`. Aucune table, colonne ni
     index ; les règles déjà posées restent. Le paquet sans elle : le service refuse ces gestes, la base les admet sous une
     session à tout membre. Rien à relancer avant. Rollback dans le fichier.
- `20261219033238_v3_3_0.sql` (version 3.3.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  quatre migrations ajoutées depuis 3.2.0, écrites une par chantier pendant le développement puis réunies avant le tag,
  au contenu identique, dans l'ordre de leurs horodatages (`scripts/reunir-migrations.mjs`) ; une bannière nomme le
  fichier d'origine de chaque partie, et chaque partie garde son bloc `-- ROLLBACK:` à sa fin (aucune ligne changée) :
  pour défaire, les parties dans l'ordre inverse. Aucune version publiée ne portait les quatre fichiers d'origine
  (§ « Hôtes qui avaient appliqué une migration de la 3.3.0 »). Elle s'applique avec le paquet : sans elle, la base
  admet sous une session ce que le service refuse (déplacer un nœud du Privé d'une autre personne, ranger un nœud sans
  écrire dans son dossier, une règle sur le compte personnel d'un membre parti) et rend le chiffré d'un compte à tout
  membre de son organisation. Aucune table, colonne ni index ; rien à relancer avant.
  1. `20261218125549_platform_prive_deplace_par_sa_personne.sql` (droits d'accès, § Propriétaires, déplacements,
     personnel ; règle provisoire décidée par Alexis le 18/12/2026, fond à discuter avec JB dans l'issue #415) :
     `nodes_gesture_guard`, sur le corps de `20261218100938` (partie 3), refuse sous une session le changement de
     `parent_id` d'un nœud qui porte une personne (`owner_kind` `user`) par une autre que cette personne, quel que soit son
     niveau (`42501`) ; une connexion privilégiée n'est pas jugée ; la position reste libre ; le bloc, entre deux marques,
     se retire seul. `account_owner_left(compte)`, nouvelle, `security definer`, à `authenticated` : le compte est le
     compte personnel d'une personne qui n'est plus membre. `access_rules_insert_manager` et `access_rules_update_manager`,
     sur leur forme de `20261218100938` (partie 4), refusent sous une session une règle nouvelle ou changée sur un tel
     compte, comme `setAccountRule` (`owner_left`) ; `account_level_of` et le retrait ne changent pas. Aucune table,
     colonne ni index ; mêmes signatures, privilèges redits. Le paquet sans elle : le service refuse ces gestes, la base les
     admet sous une session. Rien à relancer avant. Rollback dans le fichier.
  2. `20261218132840_platform_secret_et_mise_a_jour_des_comptes.sql` (droits d'accès, § Partage d'un compte de connecteur,
     § Sécurité et confidentialité ; mise en cohérence entre le service et la base) : `uses_account(compte)`, nouvelle,
     `security definer`, à `authenticated` : l'appelant se sert du compte comme un appel le résout (`account_level_of` ≥ 1,
     jamais le compte personnel d'une personne partie pour un autre qu'elle, `account_owner_left`). `account_secret` et
     `account_token`, mêmes signatures, ne rendent le chiffré qu'à lui (avant : à tout membre de l'organisation du compte).
     `accounts_update_admin`, même nom : la mise à jour d'un compte (sous `platform_server` seul, `authenticated` n'ayant
     aucun droit `UPDATE` sur `accounts`) par qui s'en sert. Déclencheur `accounts_update_guard` (`before update`, fonction
     du même nom) : sous une session, le libellé, la description, les réglages, l'origine du secret, l'état et sa raison
     vers autre chose que `error` exigent la gestion du compte (`manages_account`) hors compte d'un membre parti, comme
     `managedAccount` ; les jetons, le secret, les droits accordés et le passage à `error` restent à qui se sert du compte,
     comme pendant un appel (`42501` sinon) ; une connexion privilégiée et les fonctions `security definer` ne sont pas
     jugées. Aucune table, colonne ni index ; privilèges redits. Le paquet sans elle : le service décide de même, la base
     admet plus large sous le rôle du serveur. Rien à relancer avant. Rollback dans le fichier.
  3. `20261218145420_platform_rangement_juge_en_base.sql` (droits d'accès, § Propriétaires, déplacements, personnel ;
     décision d'Alexis du 18/12/2026) : `nodes_gesture_guard`, sur le corps de `20261218125549` (partie 1), exige sous une
     session, pour toute ligne dont `position` change, l'écriture du parent (`node_level_for` ≥ 2), et rien d'autre ; un
     nœud sans parent ne se range pas (`42501`). L'écriture du parent vaut pour chaque frère renuméroté (`positionAfter`),
     Privé d'une autre personne compris ; une connexion privilégiée n'est pas jugée. Le reste à l'identique, bloc de la
     règle provisoire compris. Aucune table, colonne, policy ni index ; même signature, privilèges redits. Le paquet sans
     elle : le service refuse le rangement, la base l'admet sous une session. Rien à relancer avant. Rollback dans le
     fichier.
  4. `20261219002105_platform_etat_et_secret_d_un_compte.sql` (droits d'accès, § Partage d'un compte de connecteur ; suite
     de `20261218132840`, correctif d'état et de robustesse) : `accounts_update_guard`, sur le corps de `20261218132840`
     (partie 2), seule fonction recréée, exige en plus sous une session la gestion du compte (`manages_account`, hors compte
     d'un membre parti) pour tout changement de l'état ou de sa raison autre que le passage de `active` à `error`, pour
     l'effacement du secret (`secret_ciphertext` à null) et pour des champs du secret (`secret_fields`) qui ne contiennent
     plus tous les précédents. Un renouvellement refusé pendant un appel ne passe plus à reconnecter un compte désactivé,
     sa raison gardée ; un jeton de rafraîchissement qui tourne (secret remplacé, champs gardés ou étendus) reste à qui se
     sert du compte. Aucune table, colonne, policy ni index ; même signature, privilèges redits. Le paquet sans elle : le
     service ne passe à reconnecter qu'un compte actif, la base admet plus large sous le rôle du serveur. Rien à relancer
     avant. Rollback dans le fichier.
- `20261222080758_v3_4_0.sql` (version 3.4.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  deux migrations ajoutées depuis 3.3.0, écrites une par chantier pendant le développement puis réunies avant le tag,
  au contenu identique, dans l'ordre de leurs horodatages (`scripts/reunir-migrations.mjs`) ; une bannière nomme le
  fichier d'origine de chaque partie, et chaque partie garde son bloc `-- ROLLBACK:` à sa fin (aucune ligne changée) :
  pour défaire, les parties dans l'ordre inverse. Aucune version publiée ne portait les deux fichiers d'origine
  (§ « Hôtes qui avaient appliqué une migration de la 3.4.0 »). Elle s'applique avec le paquet, après
  `20261219033238_v3_3_0.sql` : sans elle, la base refuse sous une session ce que le service admet désormais (déplacer
  dans le Privé d'une autre personne en gérant les deux dossiers, déplacer un contenu Privé rangé hors de son Privé, ou
  le mettre à la corbeille avec son dossier), et une page créée n'a pas de position. Aucune table, colonne ni index. Elle
  réécrit les lignes de `nodes` sans position et rend `nodes.position` obligatoire : les écritures de `nodes` attendent
  du début de la partie 2 jusqu'à sa validation, les lectures pendant sa dernière instruction ; à lancer à un moment
  calme. La mention de retrait de la partie 2 est recopiée dans l'en-tête du fichier. Rien à relancer avant.
  1. `20261219133627_platform_prive_partage.sql` (droits d'accès, § Propriétaires, déplacements, personnel ; décidé par JB
     le 18/12/2026, qui remplace la règle provisoire publiée par la 3.3.0, partie 1 de `20261219033238`) :
     `nodes_gesture_guard`, sur le corps de `20261219033238` (partie 3), remplace le bloc de la règle provisoire. Sous une session, le changement de `parent_id` d'un nœud qui
     porte une autre personne n'est jugé de plus que s'il est rangé dans le Privé de cette personne (le haut de son espace,
     `node_owner`, est `private/<handle>`) : il n'en sort que sous sa session, et une autre personne ne l'y déplace que vers
     un nœud du même Privé, en gérant l'ancien et le nouveau parent (`42501` sinon). Rangé hors de ce Privé, le lieu décide :
     rien de plus que les autres gestes de la garde. La position reste à l'écriture du parent seule. En fin d'instruction,
     un contenu Privé d'une autre personne rangé hors de son Privé qui part à la corbeille avec son parent n'a plus à être
     lu (décidé par JB le 19/12/2026) : il part avec le dossier ; tout autre contenu caché refuse toujours (`42501`). Aucune table, colonne,
     policy ni index ; même signature, privilèges redits. Le paquet sans elle : la base refuse ce que le service admet
     désormais (déplacer dans le Privé d'une autre personne en gérant les deux dossiers, déplacer un contenu Privé rangé
     hors de son Privé). Rien à relancer avant. Rollback dans le fichier.
  2. `20261219173721_platform_ordre_des_pages.sql` (nœuds et arbre, § Ordre des frères ; E05-S10, AC-b9 ; refonte demandée
     par Alexis le 18/12/2026) : toute page a une position. Déclencheur `nodes_position_at_end` (`before insert or update
     of parent_id`, fonction du même nom, `security invoker`) : une page ajoutée sans position, ou dont le parent change
     sans que l'écriture pose sa position, prend 1 024 après la plus grande position des pages de son dossier, corbeille
     comprise (1 024 dans un dossier vide) ; une position écrite est gardée ; les descendants d'une page déplacée gardent
     la leur. Rattrapage, sous la connexion qui applique la migration : chaque page sans position en reçoit une, à la suite
     de la plus grande position de son dossier, par chemin (ordre binaire), soit l'ordre servi jusqu'ici ; les positions
     posées et `updated_at` ne bougent pas. Puis `nodes.position` obligatoire (`set not null`, retrait déclaré depuis
     v3.2.0 : ce paquet n'écrit jamais de position nulle que le déclencheur ne remplace). `nodes_gesture_guard` ne change
     pas (la position y reste jugée par l'écriture du parent, comme dans `20261219033238`, partie 3, et la partie 1)
     et passe avant le déclencheur : la position posée au changement de parent ne lui est pas soumise, ce changement
     exigeant déjà l'écriture du parent d'arrivée ; une position fournie par l'appelant n'est pas écrasée et reste jugée.
     `lock_timeout` de 5 s en tête : `set not null` prend un verrou exclusif sur `nodes` et parcourt la table. Le paquet
     avec elle : ranger n'écrit que la page rangée, sauf la renumérotation rare des frères du dossier sous un écart de 1e-6
     (une trentaine de rangements au même endroit), pour laquelle la base exige l'écriture du dossier. Le paquet sans elle
     : une page créée sans position se range après les autres par chemin. Rien à relancer avant. Rollback dans le fichier.
- `20261222165359_v3_5_0.sql` (version 3.5.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  trois migrations ajoutées depuis 3.4.0, écrites une par chantier pendant le développement puis réunies avant le tag,
  au contenu identique, dans l'ordre de leurs horodatages (`scripts/reunir-migrations.mjs`) ; une bannière nomme le
  fichier d'origine de chaque partie, et chaque partie garde son bloc `-- ROLLBACK:` à sa fin (aucune ligne changée ;
  une seule ajoutée, en tête du fichier : `SET LOCAL lock_timeout = '5s'`) :
  pour défaire, les parties dans l'ordre inverse. Aucune version publiée ne portait les trois fichiers d'origine
  (§ « Hôtes qui avaient appliqué une migration de la 3.5.0 »). **Elle s'applique avant que le
  nouveau code serve**, après `20261222080758_v3_4_0.sql` : sans elle, aucun consentement ne part ni n'aboutit, connecteurs partagés et API de
  l'hôte compris, `transit purge`, `org delete` et `accounts reseal` échouent sans rien supprimer ni écrire, et Profil
  refuse une taille de texte. Additive : deux tables, deux colonnes nulles, un déclencheur, aucune ligne réécrite. Elle
  tient un instant `files`, `orgs`, `private_connectors` (leurs écritures) et `connector_consents` (ses lectures aussi),
  jusqu'à sa validation. Si une autre transaction lui fait attendre un verrou 5 s, elle échoue sans rien écrire
  (« canceling statement due to lock timeout ») et se relance. Il y faut une transaction pour le fichier entier, celle de
  `migrations apply`, de `supabase db push` ou de `psql --single-transaction`. Par `psql` sans cette option, la ligne est
  sans effet (un avertissement le dit), l'attente n'est pas bornée, et un échec en cours de route laisse une base à moitié
  migrée, que le fichier relancé refuse. Rien à relancer avant.
  1. `20261222142041_platform_taille_du_texte.sql` (écrans et coque, § Taille du texte des pages) :
     `update_my_profile` re-versionnée avec sa signature et ses privilèges, son corps celui de `20261207120000` ; la fiche
     d'une personne admet `text_size` (`small`, `large`, `larger` ; une chaîne vide la retire). Additif, aucune table ni
     colonne, aucune ligne réécrite ; le paquet sans elle refuse `text_size` dans Profil (22023), un paquet plus ancien avec
     elle l'ignore. Rien à relancer avant. Rollback dans le fichier.
  2. `20261222144556_platform_file_de_suppressions.sql` (fichiers et stockage, § Durée de vie, duplication, purge) : la file
     des objets à retirer du stockage. Table `file_removals` (`file_id`, clé ; `org_id`, sans clé étrangère, pour qu'une
     entrée survive à l'organisation ; `queued_at`), index (`org_id`), lecture fermée (`file_removals_select_none`,
     `false`), aucune écriture accordée. Déclencheur `files_queue_removal` (`after delete` sur `files`, fonction du même nom,
     `security definer`, exécutable par aucun rôle) : toute ligne supprimée y inscrit son objet, quel que soit le chemin.
     `oto-platform transit purge` la vide. Aucune personne, rien pour `forget_user`. Additive : le paquet d'avant marche avec
     et laisse la file grandir ; ce paquet sans elle : `transit purge` et `org delete` échouent sans rien supprimer en base,
     le reste marche. Les objets orphelins d'avant n'y entrent pas. Rien à relancer avant. Rollback dans le fichier.
  3. `20261222150000_platform_application_oauth_d_un_connecteur_prive.sql` (connecteurs privés, § Consentement d'une
     personne) : table `private_connector_applications`, l'application OAuth qu'un administrateur de l'organisation saisit
     pour un connecteur privé `oauth2_user` : une ligne par connecteur (clé étrangère composée, cascade), `client_id`,
     `client_secret_ciphertext` (chiffré par le coffre), `secret_origin` (la liaison pour laquelle elle a été saisie),
     `updated_at`. Sous une session, un membre ne lit que l'état (`private_connector_id`, `org_id`, `secret_origin`,
     `updated_at`) ; client et chiffré se lisent et s'écrivent sous le rôle du serveur seul, pour un administrateur
     (`is_org_admin`) ; l'équipe plateforme la supprime avec le connecteur qu'elle retire (`is_staff`). Colonnes
     `secret_origin` et `client_id` de `connector_consents`, ce que le départ d'un consentement à un connecteur privé a
     retenu, exigées pour lui et nulles pour tout autre ; la lecture de cette table par `authenticated` passe de la table à ses
     colonnes, sans ces deux-là, que le rôle du serveur seul lit. Surcharge `connector_consent_origin(text, text)`, accordée à `anon` : l'origine
     d'une demande n'est rendue qu'à l'adresse de retour qui porte la clé de son connecteur privé ; l'ancienne signature
     l'appelle sans clé et ne rend rien pour un connecteur privé. Aucune ligne réécrite. Le paquet précédent ne lit rien
     d'elle ; le paquet sans elle échoue sur le départ de tout consentement, dont il écrit les deux colonnes. À appliquer avec
     le paquet. Rien à relancer avant. Rollback dans le fichier.
- `20261229101500_v3_6_0.sql` (version 3.6.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  neuf migrations ajoutées depuis 3.5.0, écrites une par chantier pendant le développement puis réunies avant le tag,
  au contenu identique, dans l'ordre de leurs horodatages (`scripts/reunir-migrations.mjs`) ; une bannière nomme le
  fichier d'origine de chaque partie, et chaque partie garde son retour arrière à sa fin (aucune ligne changée ;
  deux ajoutées, en tête du fichier : `SET LOCAL lock_timeout = '5s'`, puis `LOCK TABLE` sur `members` et
  `platform_grants`, pour ne pas croiser une lecture en cours) :
  pour défaire, les parties dans l'ordre inverse. Aucune version publiée ne portait les neuf fichiers d'origine
  (§ « Hôtes qui avaient appliqué une migration de la 3.6.0 »). **Elle s'applique avant que le nouveau code serve**, après
  `20261222165359_v3_5_0.sql` : sans elle, toute requête du nouveau code échoue. **Avant de l'appliquer, compter les équipes
  sans dossier** (§ « Avant la 3.6.0 : une équipe sans dossier ») : une seule arrête le fichier entier, sans rien écrire.
  Le paquet 3.5.0 marche sur la base migrée, sauf ce que la partie 7 refuse désormais à l'équipe plateforme. Lignes
  existantes changées : `teams.root_node_id` rempli (partie 9), et les entrées de `hosted_releases` qu'un compte en usage
  porte encore supprimées (partie 5) ; rien d'autre n'est réécrit ni supprimé. Elle tient un instant, jusqu'à sa validation,
  `files`, `file_removals`, `teams`, `members`, `platform_grants` et `admin_journal` (leurs lectures aussi), et les écritures
  de `nodes`, `blocks`, `orgs`, `platform_staff` et `invitations` : à lancer à un moment calme. Si une autre transaction lui fait attendre
  un verrou 5 s, elle échoue sans rien écrire (« canceling statement due to lock timeout ») et se relance. Il y faut une
  transaction pour le fichier entier, celle de `migrations apply`, de `supabase db push` ou de `psql --single-transaction` ;
  par `psql` sans cette option, l'attente n'est pas bornée, et un échec en cours de route laisse une base à moitié migrée.
  Aussitôt après : marquer les organisations de l'équipe (`oto-platform access own-org`, partie 7). D'ici là, quel que soit
  le paquet servi, un membre de l'équipe plateforme n'y emploie plus les comptes Google partagés, seulement les siens.
  1. `20261224113000_platform_adresse_des_fichiers_en_transit.sql` (fichiers et stockage, § Fichier en transit, « Adresse de
     l'objet ») : `files.transit_object` et `file_removals.transit_object` (`false` par défaut), contrainte
     `files_transit_object_check` (jamais sur un fichier joint) ; `files_queue_removal` et `keep_transit_file`
     re-versionnées (mêmes signatures, mêmes privilèges) ; `keep_copied_transit_file` et `purge_transit_objects`, neuves.
     **Elle s'applique avant que le nouveau code serve** : sans elle, aucun fichier en transit n'entre ni ne se lit, et
     `transit purge` échoue sans rien supprimer. Additive, aucune ligne réécrite : le paquet d'avant marche avec, tant
     qu'aucune ligne ne vaut `true`. Rien à relancer avant. Rollback dans le fichier.
  2. `20261225084500_platform_corbeille_d_equipe.sql` (droits d'accès, § suppression d'une équipe) : `erase_team_trash`
     re-versionnée, même signature, mêmes privilèges : une page Privée partie à la corbeille avec un dossier de l'équipe passe
     dans l'espace personnel de sa propriétaire, toujours à la corbeille et à la même date, au lieu d'être effacée. Ni table ni
     colonne, aucune ligne réécrite. Le paquet précédent marche avec ; sa confirmation compte encore ces pages. Rien à relancer
     avant. Rollback dans le fichier.
  3. `20261228043000_platform_origine_des_contenus.sql` (transfert d'arborescence, § Dates et auteur d'origine) : tables
     `node_origins` et `row_origins`, lues avec leur contenu, écrites par `take_over_node` et `take_over_rows` seules (rôle
     du serveur). Additive, aucune ligne réécrite : le paquet précédent marche avec. **Elle s'applique avant que le nouveau code
     serve.** Rien à relancer avant. Rollback dans le fichier.
  4. `20261228165000_platform_liaisons_simultanees.sql` (connecteurs et comptes § Compte de l'hôte et compte rattaché) : la
     surcharge `link_hosted_account(…, p_seats_max integer, p_named boolean)`, `security definer` accordée au rôle du
     serveur seul : `p_named` vrai (l'identifiant que porte l'adresse de retour), la demande ouverte d'une autre
     personne ne refuse plus la liaison ; la signature à cinq paramètres, re-versionnée, l'appelle avec `p_named` faux et
     garde son comportement. Additif, aucune ligne réécrite ; le paquet sans elle échoue au retour de tout branchement
     hébergé. Rien à relancer avant. Rollback dans le fichier.
  5. `20261228180000_platform_compte_reactive_hors_file.sql` (connecteurs et comptes § Sièges désignés) :
     `keep_hosted_account(compte)`, `security definer` accordée au rôle du serveur seul : le compte relié qu'une réactivation
     va écrire sort de `hosted_releases`, sous le verrou de son identifiant. Une reprise unique en sort les identifiants
     qu'un compte en usage porte déjà. Additif ; le paquet sans elle échoue à la réactivation d'un compte. Rien à relancer
     avant. Rollback dans le fichier.
  6. `20261228203000_platform_second_facteur_exige.sql` : une organisation peut exiger un second facteur
     (`second_factor_orgs`, `second_factor_since`, `set_second_factor`). Éteint partout. À appliquer avant le paquet, dont toute
     requête échoue sans elle ; le paquet précédent continue de servir, sans connaître l'exigence : n'en poser aucune avant que
     toutes les instances servent ce paquet. Rollback dans le fichier.
  7. `20261229100000_platform_acces_de_l_equipe.sql` (accès de l'équipe plateforme, décision d'Alexis du 2026-12-25) : `platform_grants.expires_at` (7 jours par défaut ; un accès déjà ouvert garde une échéance nulle et
     reste ouvert), jugée dans `is_org_admin`, `member_orgs`, `node_level_of`, `account_level_of` et `open_entry_gate` ;
     `platform_orgs` (les organisations de l'équipe) ; `staff_closed_connectors` (les sept connecteurs Google) ;
     `former_platform_staff` (qui a quitté l'équipe, pour qui ils restent fermés ; `forget_user` l'efface) ;
     `open_platform_access`, `create_org` avec un motif, `staff_seat_refused`, `staff_invite_refused` (chez un client, l'équipe
     n'invite et ne promeut que le premier administrateur, jugé aussi dans `invitations` et `members`), `staff_last_admin_refused` (ni ne retire le dernier),
     `my_closed_connectors` ; `claim_org_admin` refusé chez un client ; `set_second_factor`, ouvert à l'équipe dans ses propres organisations ; `admin_journal` lu de l'équipe plateforme seule. Le
     paquet précédent continue de servir, sauf employer un compte Google partagé (équipe plateforme, dans toute organisation qui n'est pas marquée la sienne), nommer l'appelant administrateur d'un client, et inviter ou promouvoir au-delà de son premier administrateur (refusés, sans
     rien écrire). Après
     elle : marquer les organisations de l'équipe (`oto-platform access own-org`), puis, sur décision, dater les accès d'avant
     (`oto-platform access date`). Rollback dans le fichier.
  8. `20261229100500_platform_equipe_dans_les_membres.sql` : `staff_among_members`, les membres d'une organisation
     qui sont de l'équipe plateforme, lue par la liste des membres. Une fonction neuve, aucun droit changé ; après
     `20261229100000`, dont elle lit `is_platform_org`. À appliquer avant le paquet, dont la liste des membres échoue sans
     elle ; le paquet précédent ne l'appelle pas. Rollback dans le fichier.
  9. `20261229101000_platform_dossier_d_equipe.sql` (nœuds et arbre, #445) : `teams.root_node_id`, le dossier de l'équipe par
     son identifiant, au lieu de l'adresse déduite de son slug ; remplie pour chaque équipe, puis écrite par la base seule
     (`teams_root_sync`). `is_context_path`, `nodes_guard`, `nodes_gesture_guard`, `teams_tree_cleanup` et
     `erase_team_trash` re-versionnées, mêmes signatures, mêmes privilèges ; `teams` s'insère désormais
     colonne par colonne. Aucune adresse ni aucun droit ne change. S'arrête sans rien écrire si une équipe n'a
     pas son dossier à l'adresse de son slug. Additive : le paquet précédent marche avec. **Elle s'applique avant que le nouveau
     code serve.** Rien à relancer avant. Rollback dans le fichier.
- `20261229133900_v3_7_0.sql` (version 3.7.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  trois migrations ajoutées depuis 3.6.0, écrites une par chantier pendant le développement puis réunies avant le tag,
  au contenu identique, dans l'ordre de leurs horodatages (`scripts/reunir-migrations.mjs`) ; une bannière nomme le
  fichier d'origine de chaque partie, et chaque partie garde son retour arrière à sa fin (aucune ligne changée ; une
  ajoutée, en tête du fichier : `SET LOCAL lock_timeout = '5s'`) : pour défaire, les parties dans l'ordre inverse. Aucune
  version publiée ne portait les trois fichiers d'origine (§ « Hôtes qui avaient appliqué une migration de la 3.7.0 »).
  **Elle s'applique avant que le nouveau code serve**, après `20261229101500_v3_6_0.sql` : sans elle, toute fonction sensible
  demandée par un assistant échoue, sans rien exécuter. Rien à compter ni à réparer avant. Le paquet 3.6.0 marche sur la
  base migrée, et aucune ligne existante n'est réécrite. Elle tient un instant, jusqu'à sa validation, `files` (ses lectures aussi). Si une
  autre transaction lui fait attendre ce verrou 5 s, elle échoue sans rien écrire et se relance ; par `psql`, toujours avec
  `--single-transaction`.
  1. `20261229130000_platform_equipe_sur_place.sql` (nœuds et arbre, #445) : un dossier de Tout le monde devient une équipe
     sur place, à tout niveau. `team_from_folder` (nouvelle, réservée à l'administrateur) crée l'équipe, son Contexte, et
     passe le dossier et ses descendants contigus à l'équipe, sans changer une adresse. `node_level_of` et `teams_tree_sync`
     re-versionnées, mêmes signatures, mêmes privilèges : les règles d'une équipe se comptent depuis son dossier. Aucun droit
     ne change pour les équipes existantes. Additive : le paquet précédent marche avec. **Elle s'applique avant que le
     nouveau code serve.** Rien à relancer avant. Rollback dans le fichier ; une équipe déjà née d'un dossier
     profond y compterait de nouveau les règles des dossiers du dessus.
  2. `20261229133000_platform_usage_unique_des_accords.sql` (connecteurs et comptes, § Usage unique d'une confirmation) : table
     `confirmation_uses`, une ligne par jeton de confirmation pris : deux empreintes, un état et des dates, sans personne ni
     organisation (rien pour `forget_user`), lecture fermée (`confirmation_uses_select_none`, `false`), aucune écriture
     accordée. Fonctions `read_confirmation`, `claim_confirmation` et `settle_confirmation` (`security definer`,
     `platform_server` seul). Additive : le paquet précédent marche avec, sans y écrire. À appliquer AVANT le paquet : sans
     elle, toute fonction sensible demandée par un assistant échoue, sans rien exécuter. Rollback dans le fichier.
  3. `20261229133500_platform_fichiers_droit_d_ecriture.sql` (fichiers et stockage) : `files_insert_member` demande l'écriture sur
     le nœud pour y joindre un fichier, comme `files_delete_member` pour l'en retirer ; un fichier en transit ne change pas.
     Additive : le paquet précédent marche avec. Rien à relancer avant ni après. Rollback dans le fichier.

- `20261229170900_v4_0_0.sql` (version 4.0.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  onze migrations ajoutées depuis la 3.7.0, réunies par `scripts/reunir-migrations.mjs`, au contenu identique, dans l'ordre de
  leurs horodatages, une bannière avant chacune ; une ligne est ajoutée en tête, `SET LOCAL lock_timeout = '5s'`. Aucune
  version publiée ne portait les onze fichiers d'origine (§ « Hôtes qui avaient appliqué une migration de la 4.0.0 »).
  **Elle s'applique avant que le nouveau code serve**, après `20261229133900_v3_7_0.sql` : sans elle, aucun
  consentement ne se range, aucun compte hébergé ne se branche ni n'envoie, et `journal purge` échoue. Rien à compter ni à réparer avant, aucune ligne existante réécrite. Le
  paquet 3.7.0 marche sur la base migrée, à quatre réserves près (§ « Revenir de la 4.0.0 au paquet 3.7.0 »). Elle tient un instant,
  jusqu'à sa validation, `accounts` et `hosted_link_requests` (leurs lectures aussi). Si une autre transaction lui fait
  attendre ce verrou 5 s, elle échoue sans rien écrire et se relance ; par `psql`, toujours avec `--single-transaction`.
  Entre la migration et la mise en service du nouveau code, `org export` du paquet 3.7.0 refuse la base : aucun export
  d'organisation dans cet intervalle.
  1. `20261229134000_platform_debranchement_d_un_compte.sql` (droits d'accès, § Compte jamais partagé) : la fonction
     `platform.disconnect_account(uuid)`, `security definer`, réservée au rôle du serveur : un administrateur de
     l'organisation du compte le passe à `disabled` sans le lire ni le gérer ; rend `false` à tout autre. Le service ne l'appelle que pour un connecteur `accountsNeverShared`. Additive : aucune table,
     colonne ni ligne changée ; le paquet d'avant ne l'appelle pas ; ce paquet sans elle : le débranchement par un
     administrateur échoue sans rien écrire, le reste marche. **À appliquer avant le code.** Rollback dans le fichier.
  2. `20261229134500_platform_texte_accepte.sql` (connecteurs et comptes, § Texte à accepter) : `terms_version` et
     `terms_accepted_at` sur `hosted_link_requests` et sur `accounts`, ensemble ou aucune (deux contraintes) ; écrites sous
     le rôle du serveur seul, celles du compte lues par `authenticated`. Additive : colonnes nulles, aucune ligne réécrite,
     `link_hosted_account` inchangée ; le paquet d'avant les ignore ; ce paquet sans elle : aucun branchement hébergé ne part
     ni n'aboutit, même sans texte déclaré, et aucun compte n'est lié. **À appliquer avant le code.** Rollback dans le fichier.
  3. `20261229135000_platform_journal_des_accords.sql` (connecteurs et comptes, § Journal des accords) : tables
     `terms_texts` (le texte exact d'une version, jamais modifié) et `terms_agreements` (une ligne par accord donné, sans clé
     vers la personne, l'organisation ni le connecteur : aucune cascade), lectures fermées (`false`) ;
     `accounts.terms_agreements` et `hosted_link_requests.terms_agreement_id`, au rôle du serveur seul. Les déclencheurs
     `accounts_settle_terms` et `accounts_reset_terms` datent le débranchement, quelle que soit la voie. Fonctions
     `archive_terms_text` et `record_terms_agreement` (`platform_server` seul), `purge_terms_agreements` (cinq ans, trente
     jours sans branchement ; `journal purge`) et `settle_terms_agreements` (interne). Additive : aucune ligne réécrite ; le paquet d'avant marche avec, sans y écrire ;
     ce paquet sans elle : aucun branchement hébergé, `journal purge` et la réactivation d'un compte hébergé en échec. **À appliquer
     avant le code.** Rollback dans le fichier ; il efface les preuves gardées.
  4. `20261229135500_platform_plafonds_d_envoi.sql` (connecteurs et comptes, § Plafonds d'envoi) : table `connector_sends`,
     une ligne par envoi depuis un compte hébergé, réservée avant l'appel au tiers ; `reserve_send`, `settle_send`,
     `purge_connector_sends` ; `forget_user` retire celles de la personne. Additive, à appliquer avant le code.
  5. `20261229143000_platform_liste_des_envois.sql` (connecteurs et comptes, § Liste des envois) : `target_ciphertext` et
     `message_ciphertext` sur `connector_sends`, lus par le rôle du serveur seul ; `note_send` ; `purge_connector_sends`
     passe de deux à quatre-vingt-dix jours. Additive, à appliquer avant le code.
  6. `20261229150000_platform_deconnexion_des_comptes.sql` (connecteurs et comptes, § Déconnecter et supprimer) : colonne
     `accounts.provider_grant`, l'empreinte de l'autorisation donnée chez le tiers, nulle pour tout compte existant, écrite
     sous `platform_server`, lue par aucun rôle client ; index partiel. Trois fonctions `security definer` réservées à
     `platform_server`, chacune jugeant l'appelant (`auth.uid()`) : `account_disconnection(compte)` (ce qu'il faut pour
     révoquer, et si un autre compte tient à la même autorisation), `delete_disconnected_account(compte)` et
     `forget_provider_grant(compte, raison)`. Additive, aucune ligne réécrite ; **elle s'applique avant que le nouveau code
     serve** : sans elle, aucun consentement ne se range. Un paquet plus ancien marche avec, mais n'écrit pas l'empreinte.
     5 s d'attente d'un verrou au plus. Rien pour `forget_user` : la colonne part avec sa ligne. Rollback dans le fichier.
  7. `20261229153000_platform_depart_et_connecteur_ferme.sql` (accès de l'équipe plateforme, § Les connecteurs fermés) :
     `may_clean_departed_account` et `delete_departed_account` remplacées, même signature et mêmes droits. Le droit sur le compte
     personnel d'un membre parti ne vaut pas, pour qui est ou a été de l'équipe plateforme, sur un connecteur qui lui est fermé
     (`closed_connectors_for`), son propre compte excepté ; l'administrateur de l'organisation le garde. Aucune table, colonne,
     policy ni ligne ; avant ou après le code. Rollback dans le fichier.
  8. `20261229161500_platform_retours_d_un_branchement.sql` (connecteurs et comptes § Compte de l'hôte et compte rattaché) :
     `hosted_link_requests.return_count`, `take_hosted_return(demande)` et `settle_hosted_return(demande, refusé)`,
     `security definer` accordées au rôle du serveur seul : une demande de branchement échoit à son cinquième retour refusé.
     Additif, aucune ligne réécrite ; le paquet sans elle échoue au retour de tout branchement hébergé, le précédent ne lit
     rien d'elle. Rien à relancer avant. Rollback dans le fichier.
  9. `20261229170000_platform_envois_d_un_compte_partage.sql` (connecteurs et comptes, § Plafonds d'envoi) : `holder_user_id`
     sur `connector_sends`, `user_id` peut se vider ; `reserve_send` à dix arguments (`p_shared`), qui compte par compte du
     tiers et par personne qui le tient, et relit le droit de l'appelant ; la forme à neuf arguments l'appelle et n'admet que
     la personne qui tient le compte ; `purge_connector_sends` et `forget_user` à jour. Additive : aucune ligne réécrite, le paquet d'avant
     marche avec. À appliquer avant le code.
  10. `20261229170300_platform_trace_des_partages.sql` (connecteurs et comptes, § Trace des partages) : `account_share_proofs`, les partages d'un compte personnel supprimé dont la personne a un accord, copiés par le déclencheur `accounts_keep_shares` ; `purge_terms_agreements` et `forget_user`, re-versionnées. Additive ; le code d'avant marche avec elle, sauf `org export`, qui refuse une table inconnue.
  11. `20261229170500_platform_envois_lus_par_le_titulaire.sql` (connecteurs et comptes, § Liste des envois) : la personne qui tient un compte hébergé lit les envois faits depuis lui par une autre (`connector_sends_select_holder`) ; `holder_user_id` lisible au rôle du serveur. Additive ; le code d'avant marche avec elle.
- `20261229193100_v5_0_0.sql` (version 5.0.0 ; un seul fichier de migration par version publiée, fiche D124) : les
  quatre migrations ajoutées depuis la 4.0.0, réunies par `scripts/reunir-migrations.mjs`, au contenu identique, dans l'ordre de
  leurs horodatages, une bannière avant chacune ; une ligne est ajoutée en tête, `SET LOCAL lock_timeout = '5s'`. Aucune
  version publiée ne portait les quatre fichiers d'origine (§ « Hôtes qui avaient appliqué une migration de la 5.0.0 »).
  **Elle s'applique avant que le nouveau code serve**, après `20261229170900_v4_0_0.sql` : sans elle, ni l'arbre du rail ni les
  commentaires ne se lisent, et `journal purge` et `comments notify` échouent. Rien à compter ni à réparer avant, aucune ligne
  existante réécrite. Le paquet 4.0.0 marche sur la base migrée, à trois réserves près (§ « Revenir de la 5.0.0 au paquet
  4.0.0 »). Elle fait attendre un instant, jusqu'à sa validation, les écritures sur `orgs`, `nodes`, `members` et
  `comment_threads`, pas leurs lectures. Si une autre transaction lui fait attendre un verrou 5 s, elle échoue sans rien
  écrire et se relance ; par `psql`, toujours avec `--single-transaction`. Entre la migration et la mise en service du nouveau
  code, `org export` du paquet 4.0.0 refuse la base : aucun export d'organisation dans cet intervalle.
  1. `20261229190000_platform_taches_sous_le_role_du_serveur.sql` (base et portabilité, § Port de base ; les tâches
     planifiées du paquet hors de l'URL du propriétaire) : neuf fonctions `security definer`, `search_path` vide, accordées
     au rôle du serveur seul, en session sans personne (une transaction qui porte une personne lève 42501), par lesquelles
     `oto-platform journal purge` et `oto-platform comments notify` tournent sous `platform_server` sur la connexion du
     serveur (`PLATFORM_DATABASE_URL`). `purge_retention(jours du journal, jours des retours, mois du grand livre)` appelle
     `purge_expired` et `purge_usage` ; `purge_at_term()`, dans sa propre transaction, `purge_terms_agreements` et
     `purge_connector_sends` (à chaque passage, sans durée) ; ces quatre fonctions restent exécutables par aucun rôle de
     session ; `purge_retention` refuse une durée inférieure
     à 12 mois (365 jours, 12 mois ; `22023`), la connexion du propriétaire gardant `purge_expired` et `purge_usage` sans
     plancher. `comment_digest_pending()`,
     `comment_digest_members(organisations, personnes)`, `comment_digest_readers(nœuds, personnes)` et
     `comment_digest_orgs(organisations)`, en lecture (`stable`), rendent ce que la commande lisait sous le propriétaire ;
     `comment_digest_claim`, `comment_digest_failed` et `comment_digest_mark` n'écrivent que `comment_mails`,
     `comment_mail_items` et la ligne `cli` · `comments` · `notify` d'un échec au journal de l'équipe plateforme ; une
     organisation, un membre ou un commentaire supprimé au même instant n'y écrit rien, sans arrêter le passage. Additif ;
     aucune table, colonne, policy ni index. Le paquet sans elle échoue sur ces deux commandes seules ; un paquet plus ancien
     avec elle ne les appelle pas. Rien à relancer avant. Rollback dans le fichier.
  2. `20261229191000_platform_favoris.sql` (écrans et coque, § Rail et menus) : table `node_favorites`, une ligne par personne
     et par contenu, lue, ajoutée et retirée par elle seule, sur un contenu qu'elle lit ; elle part avec la personne ou le
     contenu (cascades). Additive, aucune ligne réécrite : le paquet précédent marche avec, sauf `org export`, qui refuse une
     table inconnue. **Elle s'applique avant que le nouveau code serve** : sans elle, l'arbre du rail ne se lit pas. Rien à relancer avant. Rollback dans le fichier.
  3. `20261229191500_platform_commentaires_lus_par_l_assistant.sql` (commentaires, § Ce que l'assistant a lu) : `comment_assistant_reads`, ce que l'assistant de chacun a reçu d'un fil, lu et écrit par la personne seule. Additive, à appliquer avant le code qui la lit ; le code d'avant marche avec elle, sauf `org export`, qui refuse une table inconnue.
  4. `20261229193000_platform_email_sans_ce_que_l_assistant_a_lu.sql` (commentaires, § L'email groupé) : fonction `comment_digest_assistant_reads(commentaires)`, les personnes dont l'assistant a lu chaque commentaire tel qu'il est écrit, au rôle du serveur seul, en session sans personne. Additive, à appliquer avant le code qui l'appelle ; le code d'avant marche avec elle. Rollback dans le fichier.

- `20261230233100_v6_0_0.sql` (version 6.0.0 ; un seul fichier de migration par version publiée, fiche D124) : les trois migrations
  ajoutées depuis la 5.0.0, réunies par `scripts/reunir-migrations.mjs`, au contenu identique, dans l'ordre de leurs
  horodatages, une bannière avant chacune ; une ligne est ajoutée en tête, `SET LOCAL lock_timeout = '5s'`. Aucune version
  publiée ne portait les trois fichiers d'origine (§ « Hôtes qui avaient appliqué une migration de la 6.0.0 »). **Elle
  s'applique avant que le nouveau code serve**, après `20261229193100_v5_0_0.sql`. Rien à compter ni à réparer avant, aucune
  ligne existante réécrite. Le paquet 5.0.0 marche sur la base migrée, à cinq réserves près (§ « Revenir de la 6.0.0 au
  paquet 5.0.0 »). Elle fait attendre un instant, jusqu'à sa validation, les lectures et les écritures sur `accounts`,
  `connector_consents`, `hosted_link_requests` et `terms_texts`, et les seules écritures sur `orgs`. Si une autre transaction lui fait attendre un verrou 5 s, elle
  échoue sans rien écrire et se relance ; par `psql`, toujours avec `--single-transaction`. Entre la migration et la mise en
  service du nouveau code, `org export` du paquet 5.0.0 refuse la base : aucun export d'organisation dans cet intervalle.
  1. `20261230200500_platform_accord_avant_tout_branchement.sql` (connecteurs et comptes, § Texte à accepter et § Journal des
     accords) : `connector_consents.terms_agreement_id`, `accounts.shares_unconfirmed_at` et `terms_texts.wording`, nulles ; les
     versions gardées passent de 40 à 120 caractères ; `account_is_connected` dit seule ce qu'est un compte branché (clé, jeton ou
     identifiant), et `settle_terms_agreements`, `accounts_settle_terms` et `purge_terms_agreements` la suivent. Fonctions
     `account_connected`, `own_terms_agreement`, `attach_terms_agreement`, `terms_text_matches` et `archive_terms_text` à quatre
     paramètres, à `platform_server` seul ; celle à trois reste pour le paquet d'avant. Additive : aucune ligne réécrite ; le paquet
     d'avant marche avec, sauf `org export`, qui refuse une colonne qu'il ne connaît pas ; ce paquet sans elle : aucun
     branchement ni réactivation sous un texte, aucun départ de consentement, `agreements count` en échec. **À appliquer avant le code.** Rollback dans le fichier.
  2. `20261230220000_platform_google_ferme_a_l_equipe.sql` (accès de l'équipe plateforme, § Les connecteurs fermés) : `gemini` et
     `google_drive_files` dans `staff_closed_connectors`. Additive : deux lignes ; le paquet d'avant marche avec, et ce paquet
     sans elle. Rollback dans le fichier.
  3. `20261230233000_platform_trace_des_prestataires.sql` (connecteurs et comptes, § Prestataire montré à l'adoption) : table
     `provider_authorizations`, une ligne par ouverture d'un connecteur dont l'hôte nomme le prestataire (organisation, connecteur,
     date, texte montré et son empreinte), ajoutée sous `platform_server` par qui peut ouvrir, jamais modifiée, partie avec
     l'organisation ; fonction `may_open_provider` (membre au rôle administrateur, hors de l'équipe plateforme sauf dans ses propres
     organisations), que le service interroge aussi. Elle garde la date et le texte montré, et ne nomme personne ; le nom de la personne est au journal d'activité, douze mois. Additive : une table et une fonction neuves ;
     le paquet d'avant marche avec, sauf `org export`, qui refuse une table qu'il ne connaît pas ; ce paquet sans elle : un
     connecteur à prestataire ne s'ouvre pas. **À appliquer avant le code.** Rollback dans le fichier.
- `20261231090000_platform_application_oauth_d_une_organisation.sql` (application OAuth d'une organisation) : trois
  tables, `org_oauth_applications` (l'application qu'une organisation a créée chez un tiers, son secret chiffré, lu sous
  `platform_server` seul), `connector_openings` (l'ouverture d'un connecteur à une organisation, écrite par l'équipe
  plateforme seule, ce que la policy exige) et `pending_revocations` (une autorisation chez le tiers à révoquer plus tard) ;
  deux colonnes nullables, `accounts.application_id` et `connector_consents.application_id`, dont la contrainte
  `connector_consents_private_check` est élargie. `account_disconnection` rend une colonne de plus et compte les
  autorisations à révoquer ; `forget_provider_grant` et `forget_user` les effacent ; sept fonctions neuves, dont six
  réservées à `platform_server`, chacune jugeant l'appelant. S'applique après `20261230233100_v6_0_0.sql`, dont elle emploie
  `may_open_provider`. Additive, aucune ligne réécrite : sans ligne neuve, rien ne change. **Elle s'applique avant que le
  nouveau code serve** : sans elle, aucun compte de connecteur ne se lit. Un paquet plus ancien marche avec, sauf
  `org export`, qui refuse une table qu'il ne connaît pas, et tant qu'aucune organisation n'a d'application : il
  renouvellerait ses comptes par celle de l'hôte. 5 s d'attente d'un verrou au plus. Rollback dans le fichier.
- `20261231100000_platform_commentaires_marques_lus.sql` (commentaires, § Marquer comme lu) : table `comment_reads`, les fils que chacun a marqués lus ou non lus,
  lue et écrite par la personne seule, sur un fil qu'elle lit ; elle part avec la personne ou le fil (cascades). Fonction
  `comment_digest_person_reads(commentaires)`, qui a marqué lu chaque commentaire tel qu'il est écrit, au rôle du serveur seul, en session sans
  personne. Additive, aucune ligne réécrite. **Elle s'applique avant que le nouveau code serve** : sans elle, l'accueil et les
  commentaires d'une page ne se lisent pas. Le paquet précédent marche avec, sauf `org export`, qui refuse une table inconnue. Rollback dans le fichier.
- `20261231110000_platform_retrait_anciennes_liaisons.sql` (retrait déclaré, plus lu depuis v3.6.0) : retire les signatures à
  quatre et à cinq paramètres de `link_hosted_account`, gardées pour les paquets d'avant ; celle à six reste, inchangée.
  Aucune ligne lue ni écrite. Un paquet d'avant la 3.6.0 ne lie plus de compte sur cette base. 5 s d'attente d'un verrou
  au plus. Rollback dans le fichier.
- `20261231120000_platform_texte_de_l_espace_prive.sql` (non publiée) : le résumé d'un espace privé et celui de son Contexte ne
  disent plus « vous seul ». `ensure_private_space` re-versionnée (même signature, mêmes privilèges), et les résumés restés mot
  pour mot l'ancien texte, brouillons compris ; aucune date ne bouge. Indépendante du paquet, avant comme après. Rollback dans
  le fichier.
- `20261231125000_platform_adresse_d_une_application_oauth.sql` (application OAuth d'une organisation, § L'adresse de
  connexion) : trois colonnes nullables, `org_oauth_applications.address` (l'adresse de connexion saisie avec le client et le
  secret, ses hôtes admis tenus par une contrainte) et `provider_org_id` (l'organisation du tiers, retenue au premier compte),
  `connector_consents.address` (l'adresse retenue au départ d'un consentement) ; fonction neuve
  `keep_provider_organization`, réservée à `platform_server`, qui juge l'appelant ; `open_revocation` rend une colonne de plus.
  S'applique après `20261231090000`. Additive, aucune ligne réécrite. **Elle s'applique avant que le nouveau code serve** :
  sans elle, aucune connexion par consentement n'aboutit. Le paquet précédent marche avec. 5 s d'attente d'un verrou au plus.
  Rollback dans le fichier.

## Installer sur un hôte neuf

1. Sur un Postgres sans Supabase (Postgres managé de Scaleway, Postgres nu), une fois, par un rôle
   d'administration (`CREATEROLE`, droit de créer un schéma dans la base) :

   ```bash
   # PLATFORM_ADMIN_DATABASE_URL='<url>?sslmode=require' dans l'environnement, chargée d'un fichier non commité
   PLATFORM_APP_PASSWORD='<mot de passe du rôle platform_app>' pnpm exec oto-platform db prepare
   ```

   L'URL se lit dans `PLATFORM_ADMIN_DATABASE_URL` ; `--db-url` n'admet qu'une URL sans mot de passe,
   celui-ci dans `PGPASSWORD`. Une `--db-url` à mot de passe, les deux à la fois ou aucune : refusé (code 2).

   Elle pose ce que les migrations supposent sans le créer (elles ne touchent que `platform`) : les
   rôles `anon` et `authenticated`, le schéma `auth` avec `uid()`, `jwt()` et `role()` (ils lisent
   `request.jwt.claims`), le schéma `extensions` avec `pg_trgm`, `unaccent` et `ltree`, et le rôle
   `platform_app` (`login`, `noinherit`, membre d'`anon`, d'`authenticated` et de `platform_server`, ni
   `bypassrls` ni `createrole`), la connexion du serveur, et `platform_server` (`nologin`, `inherit`, membre
   d'`authenticated`), le rôle sous lequel le serveur écrit ce qu'il affirme seul. Un second passage ne change rien ; une extension que
   l'hôte refuse arrête la commande en la nommant (code 1), comme une des trois déjà installée
   hors du schéma `extensions`. Sur Supabase, qui porte tout le reste, la commande ne crée que
   `platform_app` et `platform_server`. La connexion passe en TLS, sauf `sslmode` écrit dans l'URL
   (`?sslmode=disable` pour un Postgres local sans TLS).
2. `pnpm exec oto-platform migrations sync --to supabase/migrations`, puis le workflow de
   migrations de l'hôte, ou `supabase db push --db-url '<url>?sslmode=require'`.

   La connexion est directe ou en mode session, jamais un pooler en mode transaction : la première
   migration (`20260928090000`) charge la bibliothèque de `pg_trgm` pour les fichiers suivants, ce qui
   ne vaut que sur une même session.

## Hôtes déjà installés : la migration préalable de la 1.3.0

`20260928090000_platform_pg_trgm.sql` est datée avant la ligne de base. Sur un hôte qui porte déjà des
migrations du paquet, `supabase db push` la refuse (« Found local migration files to be inserted before
the last migration on remote database ») : la pousser une fois avec `--include-all`.

```bash
npx supabase db push --db-url "$DB_URL" --include-all --dry-run   # la migration préalable, et celles de la version
npx supabase db push --db-url "$DB_URL" --include-all
```

Elle n'y change rien (l'extension existe déjà). Les migrations écrites après elle qui posent un paramètre
de `pg_trgm` chargent la bibliothèque elles-mêmes (`pnpm check:migrations` le contrôle) : un hôte déjà
installé n'en dépend pas.

## Hôtes déjà installés : marquer la ligne de base V1 appliquée

Un hôte qui a appliqué la chaîne jusqu'à `20260927200000_platform_retraits_v1.sql` porte déjà le schéma
de la ligne de base V1 : elle ne se rejoue pas (son `create schema platform` échouerait), elle se
**marque appliquée**, et les versions repliées sortent de son historique. Rien ne s'exécute sur le
schéma : seul l'historique change. Concerne notre projet Supabase et l'ERP du premier client ; une
installation neuve n'a rien à faire. La procédure se lance à la main par qui exploite l'hôte, jamais
par la CI : **avant** la poussée qui apporte la ligne de base dans `supabase/migrations/`, sinon
`supabase db push` (workflow oto-saas : `supabase-migrations.yml` pour notre projet) refuse, l'historique nommant
des versions que le dossier n'a plus (`Remote migration versions not found in local migrations
directory`), sans rien appliquer.

Préalable : la dernière migration de la chaîne est appliquée (`supabase migration list` la montre
côté base). Depuis un terminal Git Bash, à la racine d'un dépôt dont `supabase/migrations/` ne porte
que la ligne de base V1, `DB_URL` posée à la connexion directe de l'hôte, rôle propriétaire du schéma
(`postgres` sur Supabase ; `?sslmode=require` sauf réseau local) :

```bash
# 1. Sauvegarde de l'historique, hors du dépôt
npx supabase db query --db-url "$DB_URL" -o json "select version, name from supabase_migrations.schema_migrations order by version" > ../historique-migrations-avant-v1.json

# 2. Vérification du schéma : le schéma platform de l'hôte, contre celui d'un Postgres jetable de la
#    même version majeure (PG_MAJOR, lue sur l'hôte) où la ligne de base V1 est seule appliquée. Le
#    même client lit les deux bases, deux fois : pg_dump sans les privilèges (il les écrit dans l'ordre
#    de l'ACL de chaque objet, qui diffère d'une base à l'autre), puis la liste triée des privilèges,
#    où une ACL absente se lit à son défaut (acldefault). Sur Supabase, le Postgres jetable reçoit aussi
#    le rôle supabase_auth_admin, qui porte le hook d'inscription.
PG_MAJOR="$(docker run --rm postgres:16 psql "$DB_URL" -Atc "select current_setting('server_version_num')::int / 10000")"
docker run -d --name v1-ref -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55499:5432 "postgres:$PG_MAJOR"
until docker exec v1-ref pg_isready -q -h 127.0.0.1 -U postgres; do sleep 1; done   # le serveur a fini de démarrer
REF_URL='postgresql://postgres@localhost:55499/postgres?sslmode=disable'
docker exec v1-ref psql -U postgres -c 'create role supabase_auth_admin nologin noinherit'   # Supabase seulement
PLATFORM_APP_PASSWORD="$(openssl rand -hex 16)" pnpm exec oto-platform db prepare --db-url "$REF_URL"
docker exec -i v1-ref psql -U postgres -v ON_ERROR_STOP=1 -1 < supabase/migrations/20260928100000_platform_base_v1.sql
cat > ../privileges-platform.sql <<'SQL'
select kind, object, grantee, privilege from (
  select 'schema' as kind, n.nspname::text as object, coalesce(r.rolname, 'PUBLIC') as grantee, a.privilege_type as privilege
    from pg_namespace n cross join lateral aclexplode(n.nspacl) a left join pg_roles r on r.oid = a.grantee
   where n.nspname = 'platform'
  union all
  select case c.relkind when 'S' then 'sequence' else 'table' end, c.relname::text, coalesce(r.rolname, 'PUBLIC'), a.privilege_type
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl, acldefault((case c.relkind when 'S' then 's' else 'r' end)::"char", c.relowner))) a
    left join pg_roles r on r.oid = a.grantee
   where n.nspname = 'platform' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
  union all
  select 'column', c.relname || '.' || t.attname, coalesce(r.rolname, 'PUBLIC'), a.privilege_type
    from pg_attribute t join pg_class c on c.oid = t.attrelid join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(t.attacl) a left join pg_roles r on r.oid = a.grantee
   where n.nspname = 'platform'
  union all
  select 'function', p.oid::regprocedure::text, coalesce(r.rolname, 'PUBLIC'), a.privilege_type
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    left join pg_roles r on r.oid = a.grantee
   where n.nspname = 'platform'
) x
order by 1, 2, 3, 4;
SQL
docker exec v1-ref pg_dump --schema-only --schema=platform --no-owner --no-privileges "$DB_URL" | grep -v -e '^--' -e '^[\]' -e '^$' > ../platform-hote.sql
docker exec v1-ref pg_dump -U postgres --schema-only --schema=platform --no-owner --no-privileges postgres | grep -v -e '^--' -e '^[\]' -e '^$' > ../platform-v1.sql
docker exec -i v1-ref psql -At -v ON_ERROR_STOP=1 -f - "$DB_URL" < ../privileges-platform.sql > ../privileges-hote.txt
docker exec -i v1-ref psql -U postgres -At -v ON_ERROR_STOP=1 -f - postgres < ../privileges-platform.sql > ../privileges-v1.txt
diff ../platform-hote.sql ../platform-v1.sql && echo 'schéma : identique'
diff ../privileges-hote.txt ../privileges-v1.txt && echo "privilèges : identiques ($(wc -l < ../privileges-v1.txt))"
docker rm -f v1-ref

# 3. Les versions repliées marquées annulées (celles que l'historique nomme : la ligne de base
#    d'E01-S09 et les six d'après ; aussi les vingt d'avant E01-S09, si l'historique les nomme encore)
npx supabase migration repair --db-url "$DB_URL" --status reverted 20260925230100 20260926084500 20260926110000 20260927090000 20260927150000 20260927190000 20260927200000

# 4. La ligne de base V1 marquée appliquée
npx supabase migration repair --db-url "$DB_URL" --status applied 20260928100000

# 5. Vérification de l'historique : une seule ligne, 20260928100000, en local comme côté base ;
#    puis db push ne trouve rien à appliquer (« Remote database is up to date »)
npx supabase migration list --db-url "$DB_URL"
npx supabase db push --db-url "$DB_URL" --dry-run
```

Les deux `diff` de l'étape 2 ne rendent rien : même schéma, mêmes privilèges. Un écart arrête la procédure avant l'étape 3 : l'hôte n'a pas toute la chaîne, ou son schéma a dérivé.
`supabase migration repair --db-url` vaut pour tout Postgres dont l'historique est tenu par la CLI
Supabase (un hôte installé par `supabase db push --db-url`, ci-dessus). Un hôte qui tient son
historique autrement fait l'équivalent dans son outil ; avec la table de la CLI, en SQL, dans une
transaction :

```sql
begin;
delete from supabase_migrations.schema_migrations
 where version in ('20260925230100', '20260926084500', '20260926110000', '20260927090000',
                   '20260927150000', '20260927190000', '20260927200000');
insert into supabase_migrations.schema_migrations (version, name) values ('20260928100000', 'platform_base_v1');
commit;
```

Revenir en arrière avant la poussée : `repair --status reverted 20260928100000`, puis
`repair --status applied` des versions repliées, depuis un arbre dont `supabase/migrations/` porte
encore leurs fichiers (le commit d'avant la ligne de base V1) ; la sauvegarde de l'étape 1 dit
lesquelles.

## Hôtes qui avaient appliqué une migration de la 1.1.0

Les six fichiers d'origine de `20260930100000_v1_1_0.sql` (`20260929140000`, `20260929160000`,
`20260929170000`, `20260929180000`, `20260929190000`, `20260929200000`) n'ont été publiés par aucune
version : seule une base de développement, ou le projet de test de ce dépôt, a pu en appliquer. Le
fichier de version ne se rejoue pas sur une telle base (ses `create` échoueraient) et `supabase db push`
refuse un historique qui nomme des versions absentes du dossier. Par qui exploite la base, jamais par la
CI, avant la poussée qui apporte le fichier de version, à la racine d'un dépôt dont `supabase/migrations/`
porte `20260930100000_v1_1_0.sql` et plus aucun des six fichiers, `DB_URL` posée comme au § précédent :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les six appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20260929140000 20260929160000 20260929170000 20260929180000 20260929190000 20260929200000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20260930100000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de
  version qui suivent la dernière appliquée (chaque bannière nomme son fichier d'origine), puis le cas
  précédent ; une base qui en a sauté une se recrée.

Les copies des six dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il
ne retire rien.

## Hôtes qui avaient appliqué une migration de la 1.6.0

Les sept fichiers d'origine de `20261023120000_v1_6_0.sql` (`20261021160000`, `20261021170000`, `20261021180000`,
`20261021190000`, `20261021230000`, `20261021233000`, `20261022230000`) n'ont été publiés par aucune version : seule
une base de développement, ou le projet de test de ce dépôt, a pu en appliquer. Comme pour la 1.1.0 (§ précédent), par
qui exploite la base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte
`20261023120000_v1_6_0.sql` et plus aucun des sept fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1
appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les sept appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261021160000 20261021170000 20261021180000 20261021190000 20261021230000 20261021233000 20261022230000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261023120000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version qui
  suivent la dernière appliquée (chaque bannière nomme son fichier d'origine), puis le cas précédent ; une base qui en a
  sauté une se recrée.

Les copies des sept dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 1.7.0

Les deux fichiers d'origine de `20261113180000_v1_7_0.sql` (`20261112090000`, `20261113090000`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte, ou le projet de test de ce dépôt, a pu en
appliquer. Comme pour la 1.6.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un dépôt dont
`supabase/migrations/` porte `20261113180000_v1_7_0.sql` et plus aucun des deux fichiers, `DB_URL` posée comme au
§ « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les deux appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261112090000 20261113090000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261113180000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **La première seulement** : appliquer d'abord, à la main, la partie 2 du fichier de version (sa bannière nomme son
  fichier d'origine), puis le cas précédent.

Les copies des deux dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 1.8.0

Les deux fichiers d'origine de `20261117220000_v1_8_0.sql` (`20261114120000`, `20261116161500`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte, ou le projet de test de ce dépôt, a pu en
appliquer. Comme pour la 1.7.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un dépôt dont
`supabase/migrations/` porte `20261117220000_v1_8_0.sql` et plus aucun des deux fichiers, `DB_URL` posée comme au
§ « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les deux appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261114120000 20261116161500
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261117220000
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **La première seulement** : appliquer d'abord, à la main, la partie 2 du fichier de version (sa bannière nomme son
  fichier d'origine), puis le cas précédent.

Les copies des deux dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 1.9.0

Les deux fichiers d'origine de `20261119210949_v1_9_0.sql` (`20261119083000`, `20261119104631`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte, ou le projet de test de ce dépôt, a pu en
appliquer. Comme pour la 1.8.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un dépôt dont
`supabase/migrations/` porte `20261119210949_v1_9_0.sql` et plus aucun des deux fichiers, `DB_URL` posée comme au
§ « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les deux appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261119083000 20261119104631
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261119210949
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **La première seulement** : appliquer d'abord, à la main, la partie 2 du fichier de version (sa bannière nomme son
  fichier d'origine), puis le cas précédent.

Les copies des deux dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 2.3.0

Les quatre fichiers d'origine de `20261202185231_v2_3_0.sql` (`20261130150000`, `20261201100000`, `20261201120000`,
`20261201150000`) n'ont été publiés par aucune version : seule une base de développement, une base d'essai d'un hôte,
ou le projet de test de ce dépôt, a pu en appliquer. Comme pour la 1.9.0 (§ précédent), par qui exploite la base,
jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261202185231_v2_3_0.sql` et plus aucun
des quatre fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les quatre appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261130150000 20261201100000 20261201120000 20261201150000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261202185231
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des quatre dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.0.0

Les douze fichiers d'origine de `20261217105132_v3_0_0.sql` (`20261211141649`, `20261215004835`, `20261215154439`, `20261215171049`, `20261215171246`, `20261215171311`, `20261215230016`, `20261216090923`, `20261216091000`, `20261216151041`, `20261217062640`, `20261217065217`) n'ont été publiés par aucune version : seule une base de
développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a pu en appliquer.
Comme pour la 2.3.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un dépôt dont
`supabase/migrations/` porte `20261217105132_v3_0_0.sql` et plus aucun des douze fichiers, `DB_URL` posée comme au
§ « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les douze appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261211141649 20261215004835 20261215154439 20261215171049 20261215171246 20261215171311 20261215230016 20261216090923 20261216091000 20261216151041 20261217062640 20261217065217
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261217105132
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des douze dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.2.0

Les quatre fichiers d'origine de `20261218100938_v3_2_0.sql` (`20261218010758`, `20261218013706`, `20261218091116`,
`20261218094438`) n'ont été publiés par aucune version : seule une base de développement, une base d'essai d'un hôte
qui épinglait un commit de `main`, ou une base de test, a pu en appliquer. Comme pour la 3.0.0 (§ précédent), par qui
exploite la base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261218100938_v3_2_0.sql`
et plus aucun des quatre fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les quatre appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261218010758 20261218013706 20261218091116 20261218094438
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261218100938
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des quatre dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.3.0

Les quatre fichiers d'origine de `20261219033238_v3_3_0.sql` (`20261218125549`, `20261218132840`, `20261218145420`,
`20261219002105`) n'ont été publiés par aucune version : seule une base de développement, une base d'essai d'un hôte
qui épinglait un commit de `main`, ou une base de test, a pu en appliquer. Comme pour la 3.2.0 (§ précédent), par qui
exploite la base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261219033238_v3_3_0.sql`
et plus aucun des quatre fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les quatre appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261218125549 20261218132840 20261218145420 20261219002105
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261219033238
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des quatre dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.4.0

Les deux fichiers d'origine de `20261222080758_v3_4_0.sql` (`20261219133627`, `20261219173721`) n'ont été publiés par aucune
version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de
test, a pu en appliquer. Comme pour la 3.3.0 (§ précédent), par qui exploite la base, jamais par la CI, à la racine d'un
dépôt dont `supabase/migrations/` porte `20261222080758_v3_4_0.sql` et plus aucun des deux fichiers, `DB_URL` posée comme
au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les deux appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261219133627 20261219173721
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261222080758
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des deux dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.5.0

Les trois fichiers d'origine de `20261222165359_v3_5_0.sql` (`20261222142041`, `20261222144556`, `20261222150000`) n'ont été
publiés par aucune version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de
`main`, ou une base de test, a pu en appliquer. Comme pour la 3.4.0 (§ précédent), par qui exploite la base, jamais par la
CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261222165359_v3_5_0.sql` et plus aucun des trois fichiers, `DB_URL`
posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les trois appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261222142041 20261222144556 20261222150000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261222165359
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des trois dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Avant la 3.6.0 : une équipe sans dossier

La partie 9 de `20261229101500_v3_6_0.sql` s'arrête, et le fichier entier avec elle, si une équipe n'a pas son propre dossier à l'adresse
de son slug (« team(s) without their own folder at the path of their slug »). Rien n'est alors écrit, mais la version ne se
monte pas. À compter avant, en lecture seule, sur la connexion d'administration (la RLS cacherait des lignes à une autre) :

```sql
select count(*) from platform.teams t
 where not exists (select 1 from platform.nodes n
                    where n.org_id = t.org_id and n.path = t.slug and n.owner_kind = 'team' and n.owner_team_id = t.id);
```

Zéro : la migration passe. Sinon, réparer chaque équipe d'abord (un dossier à elle à cette adresse, et son Contexte).

## Hôtes qui avaient appliqué une migration de la 3.6.0

Les neuf fichiers d'origine de `20261229101500_v3_6_0.sql` (`20261224113000`, `20261225084500`, `20261228043000`, `20261228165000`, `20261228180000`,
`20261228203000`, `20261229100000`, `20261229100500`, `20261229101000`) n'ont été publiés par aucune version : seule une
base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a pu en
appliquer. Comme pour la 3.5.0 (§ « Hôtes qui avaient appliqué une migration de la 3.5.0 »), par qui exploite la base,
jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261229101500_v3_6_0.sql` et plus aucun des neuf
fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les neuf appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261224113000 20261225084500 20261228043000 20261228165000 20261228180000 20261228203000 20261229100000 20261229100500 20261229101000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261229101500
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des neuf dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 3.7.0

Les trois fichiers d'origine de `20261229133900_v3_7_0.sql` (`20261229130000`, `20261229133000`, `20261229133500`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base
de test, a pu en appliquer. Comme pour la 3.6.0 (§ « Hôtes qui avaient appliqué une migration de la 3.6.0 »), par qui exploite la
base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261229133900_v3_7_0.sql` et plus aucun des
trois fichiers, `DB_URL` posée comme au § « marquer la ligne de base V1 appliquée » :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les trois appliquées** (`supabase migration list` les montre côté base) : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261229130000 20261229133000 20261229133500
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261229133900
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des trois dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 4.0.0

Les onze fichiers d'origine de `20261229170900_v4_0_0.sql` (`20261229134000`, `20261229134500`, `20261229135000`, `20261229135500`, `20261229143000`, `20261229150000`, `20261229153000`, `20261229161500`, `20261229170000`, `20261229170300` et `20261229170500`) n'ont été publiés par aucune version : seule une base de
développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a pu en appliquer. Comme
pour la 3.7.0 (§ « Hôtes qui avaient appliqué une migration de la 3.7.0 »), par qui exploite la base, jamais par la CI, à la
racine d'un dépôt dont `supabase/migrations/` porte `20261229170900_v4_0_0.sql` et plus aucun des onze fichiers :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les onze appliquées** : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261229134000 20261229134500 20261229135000 20261229135500 20261229143000 20261229150000 20261229153000 20261229161500 20261229170000 20261229170300 20261229170500
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261229170900
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des onze dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 5.0.0

Les quatre fichiers d'origine de `20261229193100_v5_0_0.sql` (`20261229190000`, `20261229191000`, `20261229191500` et `20261229193000`) n'ont été publiés par
aucune version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de
test, a pu en appliquer. Comme pour la 4.0.0 (§ « Hôtes qui avaient appliqué une migration de la 4.0.0 »), par qui exploite la
base, jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261229193100_v5_0_0.sql` et plus aucun des
quatre fichiers :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les quatre appliquées** : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261229190000 20261229191000 20261229191500 20261229193000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261229193100
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des quatre dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Hôtes qui avaient appliqué une migration de la 6.0.0

Les trois fichiers d'origine de `20261230233100_v6_0_0.sql` (`20261230200500`, `20261230220000` et `20261230233000`) n'ont été publiés par aucune
version : seule une base de développement, une base d'essai d'un hôte qui épinglait un commit de `main`, ou une base de test, a
pu en appliquer. Comme pour la 5.0.0 (§ « Hôtes qui avaient appliqué une migration de la 5.0.0 »), par qui exploite la base,
jamais par la CI, à la racine d'un dépôt dont `supabase/migrations/` porte `20261230233100_v6_0_0.sql` et plus aucun des trois
fichiers :

- **Base locale de test** : `pnpm db:local --reset` la recrée, rien d'autre.
- **Les trois appliquées** : seul l'historique change.

  ```bash
  npx supabase migration repair --db-url "$DB_URL" --status reverted 20261230200500 20261230220000 20261230233000
  npx supabase migration repair --db-url "$DB_URL" --status applied 20261230233100
  npx supabase migration list --db-url "$DB_URL"
  npx supabase db push --db-url "$DB_URL" --dry-run   # « Remote database is up to date »
  ```

- **La première forme de `20261230233000`** : ce fichier a changé avant d'être publié ; sa première forme donnait à
  `provider_authorizations` les colonnes `user_id` et `user_email`. **Avant la mise en service**, constater qu'aucune base qui
  dure ne l'a jouée, par cette lecture seule, qui ne rend aucune ligne sur une base saine :

  ```sql
  select a.attname from pg_catalog.pg_attribute a
    join pg_catalog.pg_class c on c.oid = a.attrelid join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'platform' and c.relname = 'provider_authorizations' and a.attname in ('user_id', 'user_email');
  ```

  Lue au catalogue, elle dit vrai sous tout rôle (`information_schema` cache les colonnes sans droit).

  Elle en rend une ou deux : ne rien réparer dans l'historique et ne pas mettre en service. Une base de test se recrée ; pour
  toute autre, qui l'exploite décide du sort des lignes, puis remplace la table par celle de la partie 3 du fichier de version.
- **Une partie seulement** : appliquer d'abord, à la main et dans l'ordre, les parties du fichier de version dont le
  fichier d'origine manque (sa bannière le nomme), puis le cas précédent.

Les copies des trois dans `supabase/migrations/` de l'hôte se suppriment : `migrations sync` ajoute, il ne retire rien.

## Revenir de la 6.0.0 au paquet 5.0.0

La base reste migrée, rien n'est à défaire, et aucun compte n'est débranché. *Geste, dans la même livraison que le retour* :
remettre `hostedTerms` et `consentNotices` dans `registerConnectors`, à la place d'`agreement`, en retirer `providers`, et la
version des connecteurs que l'application épinglait avant la 6.0.0. Le paquet 5.0.0 marche alors, à cinq réserves près, chacune avec son geste :

- **Les accords.** Celui donné avant la 6.0.0, à la même version, reste valable. Celui donné sous la 6.0.0 porte une empreinte
  que la 5.0.0 ne reconnaît pas. Pour un compte rattaché : il sert toujours à sa personne, et ses partages restent ; elle voit de
  nouveau le rappel du texte ; un partage neuf et une réactivation sont refusés (`terms_required`) ; qui l'emprunte n'a que les
  fonctions de `sharesKeep`, si l'hôte en nomme. *Geste* : elle accepte de nouveau, sur la page de connexion, sans rien
  rebrancher ; les deux accords restent au journal. Pour une clé ou un consentement, la 5.0.0 ne demande plus rien : l'accord donné
  reste sur le compte, même si une autre personne change la clé, et un consentement parti sous la 6.0.0 et revenu sous la
  5.0.0 se branche sans que le sien y soit rangé. *Geste, une fois revenu à la 6.0.0* : faire accepter le texte aux personnes que l'écran
  Connecteurs signale, et faire reposer les clés changées pendant le retour par qui les a changées.
- **Le prestataire d'un connecteur payé par la clé de l'hôte.** La 5.0.0 ne connaît pas `providers` : elle ne montre aucun texte,
  laisse ouvrir le connecteur à tout administrateur, à l'équipe plateforme sous accès en cours et à l'assistant de l'un d'eux, et
  ne garde pas le texte en vigueur ; le geste et son auteur sont au journal d'activité, douze mois. Les traces déjà gardées (`provider_authorizations`) restent. Un connecteur ouvert pendant le retour l'est
  encore sous la 6.0.0, qui ne redemande rien. *Geste, le temps du retour* : `hostCredentials` de ce connecteur rend `null` pour
  toute organisation qui ne l'avait pas ouvert ; l'appel y est refusé (`not_enabled`, `host_closed`). *Une fois revenu à la
  6.0.0* : bloquer puis débloquer ceux ouverts entre-temps, le texte se montre et la trace s'écrit.
- **Les connecteurs personnalisés.** Ceux enregistrés avec leurs conditions (`connector.terms`) restent servis ; la 5.0.0 refuse
  d'en enregistrer une version qui porte cette clé, et ses écrans n'ont ni la création ni les versions de la 6.0.0. Celui dont la clé
  part dans un en-tête dont le nom porte un tiret bas n'est plus servi : ses fonctions disparaissent, ses comptes et sa définition
  restent. *Geste* : attendre le retour à la 6.0.0, qui le sert de nouveau.
- **`org export` y refuse la base**, sans rien lire (« la base n'est pas celle que ce paquet connaît »), et `grants check` sort en
  code 3, base plus récente. *Geste* : exporter depuis une installation du paquet 6.0.0 ; retirer `grants check` des étapes qui
  bloquent une livraison le temps du retour, et ne jouer aucun SQL qu'il propose.
- **`transit purge` n'y efface plus les envois jamais confirmés**, et ceux déjà effacés ne reviennent pas. *Geste* : aucun ; ils
  partent de nouveau au premier passage de la 6.0.0.

## Revenir de la 5.0.0 au paquet 4.0.0

La base reste migrée, rien n'est à défaire. Le paquet 4.0.0 y marche, à trois réserves près, chacune avec son geste :

- **`journal purge` et `comments notify` y exigent la connexion d'administration.** *Geste, dans la même livraison que le
  retour* : remettre `PLATFORM_ADMIN_DATABASE_URL` dans l'environnement des deux tâches si elle en a été retirée, et ne l'en
  retirer qu'une fois le retour exclu.
- **`org export` y refuse la base**, sans rien lire (« la base n'est pas celle que ce paquet connaît »), `org import` y refuse
  une archive écrite par la 5.0.0, et `grants check` sort en code 3, base plus récente. *Geste* : exporter et importer depuis une
  installation du paquet 5.0.0 ; retirer `grants check` des étapes qui bloquent une livraison le temps du retour, et ne jouer
  aucun SQL qu'il propose.
- **Il ne montre ni les favoris, ni ce que l'assistant a lu**, que son email groupé cite de nouveau, et les descriptions de connecteurs qui portent
  `request.inlineFiles` ou `output.file.within` y sont refusées au démarrage. *Geste* : remettre la version des connecteurs que l'application
  épinglait avant la 5.0.0, et retirer `filePickers` de `registerConnectors`. Les favoris gardés reviennent avec la 5.0.0.

## Revenir de la 4.0.0 au paquet 3.7.0

La base reste migrée, rien n'est à défaire. Le paquet 3.7.0 y marche, à quatre réserves près, chacune avec son geste :

- **Il ignore ce que la 4.0.0 ajoute aux comptes hébergés** : ni texte à accepter, ni plafond d'envoi, ni liste des envois, ni
  texte avant un partage, ni compte jamais partagé, ni siège exigé à chaque appel. *Geste, dans la même livraison que le retour* : remettre la version
  des connecteurs que l'application épinglait avant la 4.0.0 (une description qui porte une clé neuve est refusée au
  démarrage, ou la clé ignorée), et fermer chaque connecteur hébergé qui envoie : son `hostCredentials` rend `null` pour toute
  organisation, l'appel est alors refusé (`not_enabled`, `host_closed`).
- **Il n'écrit pas l'empreinte des autorisations données chez un tiers**, et supprimer un compte n'y révoque rien. *Geste, une
  fois revenu à la 4.0.0* : faire reconnecter les comptes à consentement connectés pendant le retour (`provider_grant` nul,
  compte plus récent que le retour).
- **`journal purge` n'y efface plus** les accords ni les envois à leur terme. *Geste* : la passer une fois revenu à la 4.0.0,
  `oto-platform journal purge` avec les options de la tâche planifiée ; elle rattrape tout ce qui est échu.
- **`org export` y refuse la base**, sans rien lire (« la base n'est pas celle que ce paquet connaît »), et `grants check` sort
  en code 3, base plus récente. *Geste* : lancer `org export` depuis une installation du paquet 4.0.0 ; retirer `grants check`
  des étapes qui bloquent une livraison le temps du retour, et ne jouer aucun SQL qu'il propose.

## Hôtes dont la base porte une migration plus récente que celles d'une version

Une migration du paquet est datée du jour où elle est écrite, ou réunie dans le fichier de sa version, et non de sa
publication. Une base qui porte déjà une migration de l'hôte plus récente la voit refusée par `supabase db push`
(« Found local migration files to be inserted before the last migration on remote database ») : la pousser avec
`--include-all`, qui applique toute migration absente de l'historique, quelle que soit sa date. Avant, `--dry-run`
liste ce qui partira : rien d'autre que les migrations de la version, aucune migration de l'hôte laissée de côté exprès.

```bash
npx supabase db push --db-url "$DB_URL" --include-all --dry-run   # vérifier la liste à appliquer
npx supabase db push --db-url "$DB_URL" --include-all
```

Le SQL du paquet ne touche que `platform` : appliqué après les migrations de l'hôte, il ne change rien aux siennes.
`oto-platform migrations apply` ne bute pas sur la date : il applique déjà toute migration du paquet absente de
l'historique.

## Supprimer une personne

Aucune clé ne lie plus `platform` aux comptes de Supabase Auth : supprimer un compte depuis le
tableau de bord de Supabase laisse ses lignes. L'hôte l'oublie d'abord par `forgetPerson` (`/operator`, README du
paquet), sur la connexion d'administration de la base, puis supprime le compte. `forgetPerson` appelle
`platform.forget_user`, **jamais lancée à la main** : elle effacerait les comptes personnels sans révoquer leurs
autorisations chez les tiers, ni laisser de trace. Elle supprime ce que les clés supprimaient en cascade
(appartenances, équipes, règles nominatives, comptes personnels, `ctx`, accès et équipe plateforme),
met à nul ce qu'elles mettaient à nul (auteurs, responsable, journal), et supprime tout nœud dont la
personne est propriétaire, avec ce qui est dessous (fiche D19, option A). Un nœud d'un autre
propriétaire, une équipe ou une autre personne, rangé sous l'un des siens arrête tout (`23503`, les
chemins nommés) : la personne, ou un administrateur, le déplace d'abord. Rangé pendant l'oubli, il
l'arrête aussi : la suppression l'épargne et la clé `nodes_parent_id_fkey` refuse (`23503`) ; les
nœuds que la personne possède sont verrouillés le temps de l'oubli. Les tests (`createFixtures`) et
`pnpm test:cleanup` l'appellent directement, sur des personnes d'essai.

Ce qui reste après l'oubli : ses accords donnés avant de brancher un compte (`terms_agreements`), avec
son identifiant et son adresse, jusqu'à cinq ans après le débranchement, que l'oubli date ; trente jours
pour un accord qui n'a rien branché. `journal purge` les efface à leur terme ; `oto-platform agreements
read --by <email> --person <id>` les liste. Reste aussi l'adresse de la personne là où elle est une donnée et non une
référence : dans `invitations.email` (ses invitations, acceptées ou non), dans les cibles du
journal (`journal.target` : une invitation, un changement de membre, d'équipe ou de profil nomme la
personne par son email) et dans le journal admin. Un effacement complet au titre du droit à
l'effacement les traite à la main, ou par une story à venir. Le lexique (`lexicon`, depuis
`20260926110000`) ne garde pas les mots de ce que l'oubli supprime : `forget_user` reconstruit celui
de chaque organisation où partent des nœuds de la personne (fiche D19 A). Une suppression ordinaire
laisse ses mots, jamais affichés ; `select platform.lexicon_rebuild('<org>');`, par le rôle
d'administration, les retire.

## Commandes

- `pnpm migrations:sync` : copie chaque `.sql` d'ici vers `supabase/migrations/`. Le paquet fait
  foi : une copie qui diffère n'est pas écrasée, le script s'arrête en nommant le fichier et
  n'écrit rien.
- `pnpm check:migrations` : refuse tout objet créé ou modifié hors de `platform` et tout retrait
  (`drop`, `alter … drop column`, `rename`, `set not null`, `alter … type`), avec `fichier:ligne
  règle`. Seuls `drop policy|trigger|function if exists` juste avant la recréation du même objet
  passent, et une contrainte CHECK remplacée par une autre du même nom dans la même instruction
  (`alter table … drop constraint x, add constraint x check (…)`, sans `if exists`) : la revue
  vérifie que la nouvelle admet tout ce qu'admettait l'ancienne, sauf quand la migration contrôle
  d'abord, dans le même fichier, qu'aucune ligne ne contrevient à la nouvelle et s'arrête sinon
  (`20260928120000`, fiche D107 : `teams_slug_reserved` refuse désormais `private`) ; de même une clé étrangère
  remplacée par une clé du même nom (`add constraint x foreign key …`, M26) : la revue vérifie la
  décision qui change son action ; et un `drop index` d'un index unique connu des fichiers lus, quand le même fichier
  crée un index unique de la même table dont les clés couvrent toutes les siennes et en ajoutent (plus large, il admet
  toute ligne qu'admettait l'ancien : `20261114120000`, le libellé d'un compte unique par propriétaire). Refuse aussi une fonction de
  `platform` sans `revoke execute … from public` dans le même
  fichier (`function-execute-not-revoked`, fonctions de déclencheur exceptées), et ce qui
  attacherait de nouveau le schéma à Supabase ou à une extension que l'hôte refuse (E01-S09) : une
  clé vers `auth.users` (`auth-users-foreign-key`), une lecture de `auth.users` hors des trois
  fonctions propres à Supabase, `hook_before_user_created`, `oauth_pending_resource` et
  `oauth_clients_activity` (`auth-users-read`), une extension hors de `pg_trgm`, `unaccent` et
  `ltree` (`extension-not-allowed`). Tourne dans la CI avant le build ; `--file <chemin>` contrôle un
  fichier seul.
- Dans une application hôte, les mêmes commandes passent par la CLI du paquet :
  `pnpm exec oto-platform migrations sync --to supabase/migrations`, puis
  `pnpm exec oto-platform migrations check`. Les deux scripts ci-dessus l'appellent aussi.
- `pnpm exec oto-platform db prepare` (URL dans `PLATFORM_ADMIN_DATABASE_URL`, ou `--db-url <url>` sans mot de
  passe) : la préparation d'un hôte neuf (ci-dessus).

## Règles

Les règles datées d'une migration de la chaîne (« depuis `2026…` ») citent le fichier que l'archive
garde ; la ligne de base V1 les porte toutes.

- **`accounts` : grants de colonnes.** `secret_ciphertext` n'est jamais accordée en lecture à
  `authenticated` ; `select *` est refusé, les services listent leurs colonnes. Toute colonne
  ajoutée à `accounts` doit être ajoutée au `grant select (…)` dans sa migration, et, depuis
  `20261017090000` (insertion colonne par colonne, `linked_id` et `linked_at` exclus), au
  `grant insert (…)` ; vérifié sur base par `tests/integration/droits-colonnes-comptes.test.ts`, qui nomme
  la colonne fautive. Depuis `20261017150000`, `health` ne s'insère ni ne se met à jour par `authenticated` : la
  marque d'un compte s'écrit par `mark_account` seule.
- **Une migration régénère `droits/platform.json`.** La table des droits du paquet
  (`packages/plateforme/droits/platform.json`, publiée) liste ce que les migrations accordent sur `platform` à
  `anon`, `authenticated`, `platform_server` et `PUBLIC`, chaque objet du schéma, et la dernière migration
  qu'elle couvre. Une migration qui change un droit, crée ou retire un objet, ou s'ajoute simplement, la régénère
  dans sa pull request : `pnpm droits:generer` (une base neuve sur le Postgres du poste), diff relu. Vérifié par
  `tests/integration/droits-du-paquet.test.ts` (la base de test contre le fichier, chaque droit manquant ou en trop
  nommé) et `tests/unit/droits-du-paquet.test.ts` (`derniere_migration`) ; `scripts/reunir-migrations.mjs` met
  `derniere_migration` à jour à la réunion d'une version. Un droit de `supabase_auth_admin` se régénère sur une base
  où ce rôle existe (en-tête de `scripts/droits-generer.mjs`).
- **Rollback en commentaire** en fin de fichier (`-- ROLLBACK:`), dans l'ordre inverse de
  création ; il ne s'exécute jamais depuis le paquet.
- **`anon` a l'usage du schéma** (depuis E02-S01, pour atteindre `org_by_host`) : toute fonction
  créée révoque `EXECUTE` à `public` (et à `anon`) puis l'accorde au rôle voulu. Une fonction qui
  garderait le défaut de Postgres (`EXECUTE` à `public`) deviendrait appelable sans session.
  Appliquée par `pnpm check:migrations` (`function-execute-not-revoked`) ; une fonction de
  déclencheur, inappelable seule, en est exemptée.
- **Une redéfinition n'élargit pas le droit d'exécuter** : `check:migrations` suit, de fichier en
  fichier, qui a `EXECUTE` sur chaque fonction (par sa signature), comme Postgres l'applique
  (`create or replace` garde le droit ; recréée après `drop`, elle s'exécute par `public`), et refuse
  le fichier qui redéfinit une fonction existante et la laisse exécutable par un rôle de plus
  (`function-execute-widened`). Un élargissement voulu : un `grant` seul, dans une migration qui ne
  redéfinit pas la fonction.
- **La garde de l'arbre ne contrôle que la structure** (`nodes_guard`, depuis `20260927200000` ;
  ADR-012 § 3) : chemin, cycle, dossier `private` (`perso` jusqu'à `20260928120000`) et nœud Contexte immobiles, espace personnel et son
  propriétaire, pour tout écrivain ; les droits sont décidés par le service avant sa requête. Une
  fonction `security definer` qui écrit dans `nodes` porte donc elle-même l'isolation de son appelant.
- **La garde de l'arbre contrôle le chemin avant tout** (depuis `20260924120300`) : `lpath` est
  une colonne générée (`text2ltree`), calculée après les déclencheurs `BEFORE` et avant les
  contraintes `CHECK`. Une règle nouvelle sur le chemin s'écrit dans `nodes_guard`, en tête, pas
  seulement dans la contrainte de `path` (`database-patterns.md § Migrations`).
- **RLS d'isolation : l'appartenance à l'organisation et les invariants ; les droits sont décidés
  par les services (E01-S07)** (depuis `20260924150000`). Une policy n'appelle ni `node_level`,
  `node_level_for`, `account_level`, `account_level_for`, ni `is_org_admin`, ne lit pas le responsable
  d'une équipe (`team_members.role` depuis `20260929090000`), et n'appelle `is_staff()` que pour une portée plateforme
  (`platform_staff`, lecture de `platform_grants` et d'`admin_journal`, écriture du journal admin) ;
  elle garde l'attribution à `auth.uid()`, l'état d'une ligne, la cohérence d'organisation entre
  colonnes et la structure de l'arbre. Depuis `20261019150000` (suppressions), `20261020190000` (ajouts et
  modifications) et `20261021090000` (nœuds), sauf les policies qui reprennent le rôle ou le niveau exigé par leur
  service (liste fermée `ROLE_REQUIRED`) ; la mise à jour d'un nœud, dont une policy ne distingue pas les gestes, est
  jugée par le déclencheur `nodes_gesture_guard`. Les fonctions `security definer` qu'une session exécute et qui écrivent
  un nœud, ses blocs ou son brouillon exigent de même le niveau de leur service (`20261021100000`, liste fermée
  `LEVEL_REQUIRED_FUNCTIONS`). Vérifié sans base par `tests/unit/rls-policies.test.ts`.
- **Une sous-requête de policy ne revient jamais sur une table dont Postgres développe déjà les
  policies**, directement ou par une autre table (depuis `20260924150100`) : sous l'isolation, les
  policies de lecture portent une sous-requête (`(select platform.member_orgs())`), et Postgres
  refuse alors la commande entière (`42P17`). Vérifié sans base par
  `tests/unit/rls-policies.test.ts` (`supabase-patterns.md § RLS Patterns`).
- **Une policy de lecture, et le `with check` d'une mise à jour, portent sur les colonnes de la
  ligne, pas sur son id** (`nodes_select_level`, `accounts_select_member`,
  `accounts_update_admin`) : un `insert … returning` évalue la policy de lecture sur la ligne à
  écrire, avant qu'elle n'existe, et le `with check` d'une mise à jour, relu par l'id, verrait la
  ligne d'avant (`supabase-patterns.md § RLS Patterns`).
- **`nodes` : insertion et mise à jour colonne par colonne** (depuis `20261021110000`). L'ajout n'accorde que les
  colonnes d'`insertNode`, la mise à jour que celles des services qui écrivent sous une session (déplacement,
  restauration, propriétaire, position, corbeille) ; une colonne ajoutée qu'un service doit écrire s'ajoute au
  `grant insert (…)` ou au `grant update (…)` dans sa migration ; vérifié sur base par
  `tests/integration/role-dans-la-creation.test.ts` et `tests/integration/role-du-serveur.test.ts`.
- **`accounts` : mise à jour colonne par colonne** (depuis `20260924120200`). `id`, `org_id`,
  `created_at` et `updated_at` ne sont pas accordées ; une colonne ajoutée qu'un service doit
  modifier s'ajoute au `grant update (…)` dans sa migration.
- **`teams` : mise à jour de `name` et `lead_user_id` seulement** (depuis `20260924120400`). Le
  slug est le chemin du dossier de l'équipe (P39) et ne change pas, l'organisation non plus ; une
  colonne ajoutée qu'un service doit modifier s'ajoute au `grant update (…)` dans sa migration. Depuis
  `20260929090000`, le service n'écrit plus `lead_user_id` : une écriture héritée devient un rôle `lead`
  (`teams_lead_sync`), la colonne revient à `null` (retrait en 1.1).
- **Un niveau calculé dans un espace personnel ne compte que les règles de l'espace**
  (`node_level_for`, depuis `20260924120400`) : une fonction qui calcule un droit en remontant
  l'arbre s'arrête au nœud qui porte le propriétaire personnel (D5, H61).
- **Blocs** (depuis `20260924130000`, ADR-011) : par l'API, l'état publié d'un document ne s'écrit
  que par `publish_node` ; l'outillage à la clé de service (import, E09-S04) écrit en confiance,
  ADR-006 § 3 ; une ligne de tableau s'écrit publiée (pas de brouillon de lignes) ;
  `blocks.org_id` est posé par `blocks_guard` depuis le nœud, `blocks.id` n'est jamais fourni par
  l'API (privilèges de colonnes).
- **Un numéro de ticket se lit dans `feedback.number`**, posé par organisation sous verrou (classe
  7201), jamais dans `id`.
- **Index GIN en `fastupdate = off`** : sans liste d'attente, le planificateur garde l'index après
  une insertion en masse (`database-patterns.md § Indexes`).
- **Une recherche sur une table sous RLS passe par une fonction `security definer` qui applique la
  visibilité** (`search_content`, par `node_level_for`) : sous une policy, `@@` et `%>` s'évaluent
  sans index (`supabase-patterns.md § RLS Patterns`). `route_candidates` aussi, depuis
  `20260926110000`.
- **Le lexique ne s'écrit que par le paquet** (depuis `20260926110000`) : les mots d'un nœud ou d'un
  bloc publié y entrent par ses déclencheurs pour tout écrivain, outillage et import compris, dans
  l'ordre des mots ; `lexicon_rebuild(org)` le reconstruit, appelée par la migration et par
  `forget_user` ; aucune écriture accordée, une lecture qui ne rend aucune ligne à `authenticated` ;
  seule `lexicon_fix` le lit (depuis `20260930100000`, partie E11-S04), pour `search_content` et `route_candidates`.
  Jamais exporté (`NEVER_EXPORTED`), il se reconstruit à l'import.
- **Aucune fonction ne lève `40001`** (depuis `20260924130100`) : PostgREST rejoue sans fin une
  transaction en échec de sérialisation ; un conflit de révision lève `PT409`.
- **Un bloc `draft` ne s'écrit sous un jeton qu'avec son brouillon** (depuis `20260924140000`) :
  `blocks_lock_draft` exige la ligne `node_drafts`, verrouillée, et avance `node_drafts.updated_at`,
  le tampon que `publish_node` compare ; une écriture pendant une publication, ou après, rend `PT409`.
  L'outillage à la clé de service écrit en confiance.
- **`platform_grants`, `admin_journal` : insertion colonne par colonne** (depuis `20260924140000`).
  Les dates (`granted_at`, `revoked_at`, `ts`), l'id et l'issue d'un accès ne sont pas accordés, ni
  `user_email` et `user_name`, copies que la base pose (`platform_grants_identity_copy`, E01-S09) ;
  une colonne ajoutée qu'un service doit écrire s'ajoute au `grant insert (…)` dans sa migration.
- **`platform_grants` : lecture colonne par colonne** (E01-S09, `20260926023000`). `user_email` et
  `user_name` ne sont pas accordées en lecture à `authenticated` : seule `platform_access_directory`
  les sert, aux administrateurs et à l'équipe plateforme (fiche D2) ; `select *` est refusé, les
  services listent leurs colonnes. Une colonne ajoutée qu'un service doit lire s'ajoute au
  `grant select (…)` dans sa migration.
- **`members` : insertion et mise à jour colonne par colonne** (depuis `20260925100000`). `email`,
  `name` et `last_sign_in_at` sont des copies, écrites par la base seule (`accept_invitations` depuis
  la session, `members_identity_copy` pour une personne qui s'inscrit elle-même) et par l'outillage à
  la clé de service, qui les passe (E01-S09) ; une colonne ajoutée qu'un service doit écrire s'ajoute
  aux `grant insert (…)` et `grant update (…)` dans sa migration.
- **Une fonction appelée par PostgREST qui gagne un paramètre garde l'ancienne signature** (depuis
  `20260924140000`, `publish_node`) : la nouvelle surcharge prend le paramètre sans défaut, pour
  qu'aucun jeu de noms d'arguments ne désigne les deux, et l'ancienne l'appelle.
- **Portable, sur Supabase comme sur un Postgres nu** (E01-S09) : aucune clé ni lecture vers
  `auth.users` (une personne est un `uuid` ; son email et son nom sont des copies), aucune extension
  hors de `pg_trgm`, `unaccent` et `ltree` (appliqué par `pnpm check:migrations`) ; `updated_at`
  avance par `platform.set_updated_at()`, jamais par `moddatetime` ; un privilège accordé à
  `service_role` ou à `supabase_auth_admin`, rôles que seul Supabase porte, s'accorde dans un bloc
  `do` qui vérifie d'abord que le rôle existe (comme à la fin de la ligne de base) : ailleurs, le job
  `bare-postgres`, qui applique toutes les migrations sur un Postgres nu, échoue.
- **Une table qui porte une colonne de personne** (`user_id`, `created_by`…) **entre dans
  `forget_user`** dans la migration qui la crée : suppression de la ligne, mise à nul de la colonne ou
  retrait avec l'espace personnel, selon ce qu'aurait fait une clé vers le compte. Les 31 colonnes
  d'E01-S09 sont contrôlées par le test d'AC6 (`tests/integration/portabilite-schema.test.ts`), une
  colonne nouvelle par la revue du diff de sa migration.
