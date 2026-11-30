# Connecteurs privés

- **Statut** : validé avec JB le 27/11/2026
- **Dernière révision** : 2026-11-30 (relecture de l'exposition)

## Résumé

Une organisation a des connecteurs privés : les opérations de l'API interne d'un de ses outils (un ERP, typiquement),
décrites en données, sans code ni déploiement, hors du catalogue de l'instance. Une définition **est** un
`connector.yaml` du format, restreint par le profil Custom API de la lib de connecteurs. L'équipe plateforme l'écrit,
les membres la lisent, l'organisation pose ses clés à l'écran Connecteurs. Chaque enregistrement est contrôlé en entier
et ajoute une version ; une définition refusée laisse servie la précédente.

## Contexte

- Le profil Custom API (`@otomata_tech/connectors/custom-api`, conception `custom-api.md` du dépôt de la lib) porte le
  format et sa validation : `validate(document, compile)` rend tous les problèmes, codés `custom_api_*` ; `toDefinition`
  projette la définition dans la forme que la fabrique génère. Il nomme lui-même ce qui manque à l'hôte : le stockage par
  organisation, l'application OAuth d'une organisation et l'écran.
- Le moteur des connecteurs décrits et le contrôle de déclaration existent ([connecteurs et
  comptes](connecteurs-et-comptes.md) § Moteur des connecteurs décrits) ; une source par organisation aussi, l'API d'un
  hôte ([fonctions d'un hôte](fonctions-d-un-hote.md) § Source par organisation), qui prouve qu'une définition peut
  s'exécuter hors du registre du processus.
- Oto 1 a appris, avec sa carte « API », que la définition appartient à l'organisation et que la garde de sortie doit
  exister dès le départ : elle y a été ajoutée après coup.

## Objectifs et non-objectifs

Objectifs : une définition par espace servi et par organisation, en données ; tous ses problèmes nommés d'un coup à
l'écriture ; un historique en ajout seul, avec retour à une version précédente ; aucune écriture hors de l'équipe
plateforme. Le découpage du chantier : stockage et validation, puis exposition aux assistants (la vue par organisation,
`call` sous un compte, la garde de sortie sur toute requête, l'origine d'un secret gardée sur son compte), puis la
rédaction par l'assistant (fonctions natives derrière `call`), puis l'écran.

Non-objectifs : un format à part (le profil est repris tel quel) ; un outil MCP de plus (ADR-002) ; un éditeur à l'écran ;
une entrée au catalogue de l'instance.

## Conception

**Stockage** (`20261127170000`, `docs/reference/schema-platform.md`). `platform.private_connectors` : un connecteur
privé par espace servi (`namespace`, en `custom_…`, unique dans l'organisation), sa clé interne (`name`, `custom_<8
hex>`, unique dans l'instance), sa version servie (`version`, montée par oto à chaque enregistrement) et son retrait
(`removed_at`). `platform.private_connector_versions` : chaque version enregistrée, en ajout seul, avec le document validé,
la version qu'un retour reprend (`restored_from`) et sa date ; une clé composée la garde dans l'organisation de son
connecteur. Le document servi est celui de la version de `private_connectors.version` : il n'est écrit qu'une fois.
La version servie existe toujours : une clé étrangère de `private_connectors (id, version)` vers les versions, contrôlée
en fin de transaction. Lecture : les membres de l'organisation. Écriture : le rôle du serveur seul (`platform_server`),
une fois que le service a décidé, pour l'équipe plateforme sur une organisation qu'elle atteint ; aucune suppression ni
modification d'une version sous une session. Seule la purge (§ Purge) réécrit le document d'une version.

**Espace servi et clé.** L'espace servi est le nom de la définition (`connector.name`) : oto sert les fonctions sous lui
(`custom_erp.search_produits`, `custom_erp_act.create_commande`), et `connector.namespace` doit lui être égal. Deux
organisations peuvent servir le même espace sans que l'une apprenne l'existence de l'autre ; la clé interne est celle
que nomment les comptes de l'organisation, ses activations et le connecteur d'une fonction servie (§ Exposition), montrée
telle quelle aux assistants (`find`, `read`, les refus). Un enregistrement sous un espace déjà connu de l'organisation est
une version de son connecteur.

**Validation** (`server/private-connectors/validation.ts`). Trois contrôles, dont tous les problèmes se rendent ensemble :

1. le profil de la lib (`validate`), qui borne aussi la définition à 100 fonctions et 256 Ko (`custom_api_too_large`) ;
2. sur une définition que le profil accepte : `toDefinition` (`private_connector_not_generated` si la fabrique ne la
   générerait pas), puis le contrôle de déclaration d'oto-core sur elle seule, `declarationProblem`, extrait de
   `registerConnectors` (`private_connector_declaration`, son message) ;
3. ce qu'oto exige en plus, sur ce qui se lit de la définition, sauf une place que le profil a déjà nommée : l'espace
   est le nom (`private_connector_namespace_mismatch`) ; il n'est pas déjà servi par l'instance, seul ou en `_act`
   (`private_connector_namespace_taken`, les espaces réservés de `reservedNamespaces`), ni par l'API de l'hôte de
   l'organisation (même code) ; l'authentification est de la V1
   (`private_connector_auth_not_supported` : `none`, `api_key`, `bearer`, `basic`, `oauth2_client_credentials`).

   Adresses et secrets, qu'oto juge **lui-même**, sans s'en remettre au profil, même là où le profil a déjà nommé un
   problème. Chaque adresse fixe (`base_url`, `token_url`, `authorize_url`, l'adresse d'identité, et
   `https://<logo_domain>/`, que le serveur lit pour le logo) est lisible (`private_connector_address_unreadable`), en
   `https` (`_not_https`), sans identifiants `user:pass@` (`_userinfo`), sans query ni fragment (`_query`), sur le port
   443 (`_port`) ; puis elle passe la garde **par sa résolution** (`resolutionFault`, `address-guard.ts`) : une adresse
   résolue interne (`_internal`, IPv4 décimale, `169.254.…`, ULA, site-local, IPv6 mappées ou traduites, et NAT64 jugé
   par ses 32 derniers bits, compris) ou un nom qui ne se résout pas en 5 s (`_unresolved`) sont refusés ; la résolution
   elle-même lève sur une adresse illisible ou autre que `https`. `logo_domain` est un nom d'hôte nu
   (`private_connector_logo_domain`), et aucune autre valeur du connecteur ou de son `auth` n'est une adresse absolue
   (`private_connector_address_not_admitted`), même là où le profil refuse déjà la clé. Aucune valeur fixe ne ressemble à un secret
   (`private_connector_literal_secret`, `literals.ts`) : en-têtes du connecteur, constantes d'en-tête, de query et de
   corps de chaque fonction, sous un nom dont le dernier mot porte un secret (`Authorization`, `X-Erp-Key`, `token`,
   `apiKey`, `password`…) ou en forme de schéma d'authentification (`Bearer …`) ; le message ne cite jamais la valeur.
   Une valeur qui vient d'un argument ou d'un champ du compte reste permise : la définition n'en porte que le nom.

   Le profil n'admet pas d'autre adresse : le chemin d'une fonction est relatif (`/…`, sans query ni fragment) et se
   colle à `base_url`, la pagination lit un curseur ou un numéro dans la réponse, jamais une adresse, et `base_urls`,
   `settings` et le fichier rendu par adresse (`output.file`) sont refusés.

**Service** (`server/private-connectors/service.ts`). `checkPrivateConnector` : le contrôle à blanc, réservé lui aussi à
l'équipe plateforme, tous les problèmes et ce qui est servi sous l'espace, rien d'écrit. `savePrivateConnector` : contrôlée de même ; refusée, rien n'est écrit et la
version précédente reste servie ; acceptée, une version s'ajoute et devient celle servie (le même document déjà servi ne
change rien). `restorePrivateConnector` : le document d'une version passée, contrôlé à nouveau (l'instance a pu changer),
devient une version neuve qui la nomme ; sa source est relue à l'écriture, sous le verrou du connecteur et non purgée
(`conflict` sinon). Deux premiers enregistrements simultanés d'un même espace donnent un connecteur et deux versions :
l'insertion du connecteur est sans effet sur conflit, et le second prend la branche d'une version suivante, sous verrou.
`removePrivateConnector` : le connecteur cesse d'être servi, sa clé et ses versions restent ; un enregistrement ou un
retour sous le même espace le rouvre ; sa ligne se lit d'abord sous verrou (`not_found` si absente ou déjà retirée). Les
trois écritures, leur aperçu et le contrôle à blanc sont réservés à l'équipe plateforme (`forbidden` sinon, avant toute
requête) ; `listPrivateConnectors` et `readPrivateConnector` lisent sous la session de qui
appelle.

**Administration** (`mcp/admin/tools/private-connector.ts`). `admin_connector` gagne `private_connectors`,
`private_connector` (ses versions, et le document servi ou d'une version donnée, en JSON compact : entier s'il tient sous
le plafond de 45 000 caractères, ses données le gardant s'il tient sous le leur ; sinon par parties, le connecteur puis
chaque fonction, la suite par `next_cursor`, qui nomme la version lue), `save_private_connector` (la définition
en texte JSON, un schéma d'outil plat n'ayant ni objet ni liste ; son premier temps est le contrôle à blanc),
`restore_private_connector` et `remove_private_connector`, les trois écritures en deux temps. Chaque appel a sa ligne au
journal d'administration (auteur, organisation, arguments bornés) ; la cible d'une écriture nomme l'espace et la
version servie après elle (`private_connector:custom_erp v3`).

**Journal.** Le journal d'administration ne garde jamais une définition : l'argument `definition` d'un appel y est
remplacé par son empreinte SHA-256 et sa taille (`adminJournalEntry`), qui suffisent à dire quelle version un appel a
écrite. Une purge n'a donc rien à y effacer.

**Purge.** Un secret écrit par erreur dans une définition se retire de l'historique par la commande de l'hôte
`oto-platform private-connector purge-version --org <slug> --namespace <custom_…> --version <n>`, sous le rôle
propriétaire : sans `--yes`, elle dit ce qu'elle ferait ; avec `--yes --by <email>` (un membre de l'équipe plateforme),
elle remplace le document de la version par un tombeau `{}` daté (`purged_at`) et écrit la ligne `cli
private_connector purge_version` au journal d'administration, en une transaction. La purge couvre les versions au contenu
identique (un retour copie le document qu'il reprend ; un enregistrement peut reprendre un document passé) : toutes sont
purgées ensemble et nommées au compte rendu. La version garde son numéro, sa date et sa place ; elle ne peut plus être
servie à nouveau (un retour est refusé, `conflict`). Une version servie, ou dont une copie est servie, est refusée :
l'équipe plateforme en sert d'abord une autre (un retour, ou une définition corrigée), ou retire le connecteur, dont la
dernière version devient alors purgeable.

**Exposition** (`server/private-connectors/served.ts`). Une organisation voit ses connecteurs privés servis dans une
**vue** (`ConnectorScope` : `declared`, `catalog`, `secretOrigin`), construite par requête : ceux de l'instance, puis les
siens sous leur clé. Aucune organisation ne modifie le registre du processus ; seule la déclaration d'une version servie
se garde en mémoire, par organisation et sous (id, version), relue quand la version monte, dans la même transaction que
la liste, et oubliée quand le connecteur est retiré. La version servie se déclare comme un connecteur de l'hôte
(`declared`, sans application OAuth, champ de l'hôte ni branchement hébergé), son transport gardé. Une version servie qui
ne se déclare plus (un paquet monté depuis son enregistrement la refuse) est écartée, avec une ligne au log une fois par
version, comme une fonction dont le nom est déjà servi : le reste du catalogue de l'organisation reste servi. Ses
fonctions sont servies sous l'espace de l'organisation (`custom_erp.search_produits`, `custom_erp_act.create_commande`)
et nomment la clé interne pour connecteur : `find`, `read` et `call` les rendent comme celles d'un connecteur décrit
(lecture, action, sensible avec son récapitulatif), ouvertes dès qu'elles sont servies, sauf blocage par un
administrateur. `call` et `read` d'un nom hors du préfixe `custom_` ne lisent pas les connecteurs privés. Les comptes
sont ceux de tout connecteur (`byo_user`, `byo_org`), ouverts sous la clé : création, saisie de la clé, sonde, lien de
connexion et écran Connecteurs passent par la vue de l'organisation (`connectorScopeFor`, qui ne lit rien hors d'une clé
`custom_<8 hex>`). La ligne de `platform.connectors`, lisible de toute organisation, porte la clé pour libellé, jamais
celui de la définition. Le logo d'un connecteur privé n'est jamais lu. Une autre organisation ne voit ni ses fonctions,
ni son formulaire, ni son connecteur, et peut servir le même espace. Chaque lecture filtre par l'organisation de la session
dans le service, pas par la RLS seule : le personnel de la plateforme, qui atteint plusieurs organisations, ne voit dans
chacune que ses connecteurs.

**Garde de sortie.** Toute requête d'un connecteur privé part par le transport gardé (`guardedFetch`), quel que soit le
transport qu'un appelant passe : la fonction et ses pages suivantes, le jeton d'un échange (`token_url`), l'identité, la
sonde. L'adresse se juge à la connexion, sur la résolution qui sert à se connecter, et une redirection n'est jamais
suivie : un nom qui résolvait public à l'écriture et résout interne à l'appel est refusé à l'appel, rien n'est envoyé.

**Origine d'un secret.** Le secret d'un compte d'un connecteur privé est lié aux origines vers lesquelles il part
(`secretOrigin` : les origines des adresses que la validation contrôle, `addressesOf`, hors du logo, lu sans secret, et
de l'adresse d'autorisation, ouverte par le navigateur ; soit `base_url`, `token_url` et l'adresse d'identité, triées),
gardées à la saisie sur
le compte (`platform.accounts.secret_origin`, migration `20261129180000`). Si la version servie part ailleurs, l'appel
est refusé avant tout envoi (« l'adresse a changé, reposez la clé », raison `reconnect`) jusqu'à une nouvelle saisie,
qui ne reprend pas les champs gardés pour l'ancienne origine. Le premier temps de `save_private_connector` dit combien de
comptes un changement d'origine touche.

**Suppression et transfert.** Les deux tables partent avec l'organisation (`oto-platform org delete`) et ne sont jamais
exportées, comme l'API de l'hôte : sur un hôte cible, l'équipe plateforme relit la définition et la réenregistre. Les
comptes et les activations d'un connecteur privé, et les lignes qui nomment un de ces comptes, restent aussi hors de
l'export (`notPrivate` de `scripts/lib/org-transfer.mjs`) : sur l'hôte cible, la définition réenregistrée tire une autre
clé, que ces lignes ne retrouveraient jamais, et une clé absente de `platform.connectors` y est refusée.

## Décisions et alternatives écartées

- **Vue par organisation** (JB, 27/11/2026) : une vue construite par requête, passée en paramètre aux services qui
  déclarent ou listent un connecteur. Écartés : un état global par organisation, et un contexte implicite par requête
  (`AsyncLocalStorage`), qui cacherait quelle vue sert.
- **Origine par compte** (exposition, 29/11/2026) : une colonne du compte, en clair (une origine n'est pas un secret),
  écrite à la saisie. Écarté : l'origine dans le chiffré du secret, qui demanderait de déchiffrer pour compter les
  comptes touchés.
- **Clé montrée aux assistants** (décidé par JB, relecture de #232) : le connecteur d'une fonction privée est sa clé
  interne (`custom_0a1b2c3d`), que `find`, `read` et les refus montrent telle quelle ; elle ne dit rien d'une autre
  organisation. Écarté : l'espace à la place, qui demandait une traduction dans chaque rendu.
- **Version qui ne se déclare plus** (relecture de #232) : écartée, une ligne au log par version. Écarté : une panne
  (`internal`), qui faisait tomber `find`, l'écran Connecteurs et tout appel d'un connecteur privé de l'organisation.
- **Qui écrit la définition** (décidé par JB le 27/11/2026) : l'équipe plateforme seule, comme l'API d'un hôte. Écarté :
  l'administrateur de l'organisation sous une capacité que l'hôte lui ouvrirait (`private_connectors`), qui portait le
  besoin « à chaud, sans nous » ; la capacité n'est pas créée.
- **Clé et registre** (JB, 27/11/2026) : une clé interne `custom_<8 hex>` et un espace servi propre à l'organisation.
  Écarté : le nom choisi par l'organisation comme clé de `platform.connectors` et du registre du processus, qui
  révélait l'existence d'un homonyme et faisait modifier un état global par une organisation.
- **`oauth2_user`** (JB, 27/11/2026) : pas en V1 ; il attend l'application OAuth d'une organisation, rangée au coffre.
- **Exceptions de sortie** (JB, 27/11/2026) : aucune ; une API joignable seulement en réseau privé passe par un pont
  exposé en `https` public. Des exceptions déclarées par l'hôte, liées à une organisation, pourront s'ajouter sans rien
  casser.
- **Écran** (JB, 27/11/2026) : la définition en lecture à l'écran Connecteurs ; écarté, un éditeur dans le paquet.
- **Historique** (JB, 27/11/2026) : une table de versions en ajout seul, avec retour à une version. Écarté : le numéro
  de version seul et le journal d'administration, sans retour possible ni trace des textes servis.
- **Le document dans la table du connecteur** : écarté ; il n'est que dans sa version, une seule copie.
- **`created_by` et `updated_by`** : écartés ; `forget_user` aurait dû les oublier, et le journal d'administration nomme
  déjà l'auteur de chaque version.
- **Un retrait qui supprime** : écarté ; l'historique en ajout seul garde les versions, et la clé reste celle de
  l'espace.
- **Purge** (relecture de sécurité, 27/11/2026) : une commande de l'hôte sous le rôle propriétaire, journalisée, qui
  remplace le document par un tombeau ; la version servie est refusée plutôt que purgée en place, qui laisserait servi
  un connecteur sans définition. Écartés : une opération du MCP admin, qui ouvrirait la réécriture d'une version au rôle
  du serveur, et la suppression de la ligne, qui trouerait l'historique.
- **Journal par empreinte** (relecture de sécurité, 27/11/2026) : la définition n'est jamais copiée au journal
  d'administration ; écarté, la purger aussi du journal, qui réécrirait une table de traces.

## Sécurité et confidentialité

- Aucun secret dans une définition, qui est lisible par les membres de l'organisation : le profil refuse tout en-tête
  qui authentifie ou route la requête, oto refuse en plus identifiants et query dans une adresse et toute valeur fixe qui
  ressemble à un secret ; les champs du coffre sont nommés, jamais remplis. Un secret passé malgré tout se purge (§ Purge).
- Une adresse se juge à l'écriture par sa résolution, sur toutes les adresses rendues. Ce contrôle ne remplace pas la
  garde de chaque requête : une résolution qui change ensuite est refusée à l'appel, par le transport gardé.
- Aucune écriture sous la session d'une personne, membre de l'équipe plateforme comprise : le rôle du serveur seul, et la
  RLS refuse toujours une organisation que l'appelant n'atteint pas.

## Écart avec le code

- Écrit : le stockage, la validation, le service et l'administration ; l'exposition (vue par organisation, `find`,
  `read`, `call`, comptes, formulaire de l'écran Connecteurs), la garde de sortie sur toute requête et l'origine d'un
  secret gardée sur son compte.
- Pas encore écrit : les fonctions natives de rédaction derrière `call` ; la définition en lecture à l'écran.
- Un retour à une version (`restore_private_connector`) ne dit pas dans son aperçu combien de comptes un changement
  d'origine touche ; l'appel les refuse de même (#242).

## Questions ouvertes

- Le transfert d'une organisation qui a des connecteurs privés (#243) : la définition est refaite à la main sur l'hôte
  cible, et ses comptes et activations restent hors de l'export tant que le rattachement à la clé tirée sur l'hôte cible
  n'est pas conçu.

## Historique

- 2026-11-30 : relecture de l'exposition : une version qui ne se déclare plus est écartée, l'origine d'un secret part des
  adresses de la validation, lectures en une transaction et filtrées par l'organisation sous la session du personnel,
  comptes et activations d'un connecteur privé hors de l'export (revue de JB de #232).
- 2026-11-29 : exposition aux assistants : vue par organisation, fonctions servies sous l'espace et appelées sous un
  compte ordinaire, garde de sortie sur toute requête, origine d'un secret gardée sur son compte, espace confronté à
  l'API de l'hôte ; clé interne montrée aux assistants telle quelle — décidé par JB (relecture de #232).
- 2026-11-29 : reprise de la relecture : enregistrements simultanés, retrait sous verrou, retour qui relit sa source sous
  verrou, purge des copies au même contenu, lecture d'une définition par parties, `logo_domain` nu, aucune autre adresse
  absolue, garde IPv6 étendue (revue de JB et seconde relecture de sécurité, 27-29/11/2026).
- 2026-11-27 : relecture de sécurité : adresses jugées par oto lui-même (identifiants, query, port, `logo_domain`),
  valeurs fixes secrètes refusées, définition réduite à son empreinte au journal, purge d'une version par la commande de
  l'hôte, clé étrangère de la version servie.
- 2026-11-27 : première version ; qui écrit (l'équipe plateforme), clé interne et espace par organisation, sans
  `oauth2_user` ni exception de sortie, définition en lecture à l'écran, versions en ajout seul avec retour — décidé par
  JB (source : décisions sur la proposition de conception du chantier, 27/11/2026).
