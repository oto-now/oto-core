# Connecteurs privés

- **Statut** : validé avec JB le 27/11/2026
- **Dernière révision** : 2026-12-30 (création à l'écran Connecteurs, par l'équipe plateforme, depuis un document OpenAPI)

## Résumé

Une organisation a des connecteurs privés : les opérations de l'API interne d'un de ses outils (un ERP, typiquement),
décrites en données, sans code ni déploiement, hors du catalogue de l'instance. Une définition **est** un
`connector.yaml` du format, restreint par le profil Custom API de la lib de connecteurs. L'équipe plateforme l'écrit,
par l'assistant ou à l'écran Connecteurs, où elle part d'un document OpenAPI ;
les membres la lisent, l'organisation pose ses clés à l'écran Connecteurs, ou y enregistre l'application OAuth sous
laquelle chacun connecte son compte. Chaque enregistrement est contrôlé en entier et ajoute une version ; une définition
refusée laisse servie la précédente.

## Contexte

- Le profil Custom API (`@otomata_tech/connectors/custom-api`, conception `custom-api.md` du dépôt de la lib) porte le
  format et sa validation : `validate(document, compile)` rend tous les problèmes, codés `custom_api_*` ; `toDefinition`
  projette la définition dans la forme que la fabrique génère. Il nomme lui-même ce qui manque à l'hôte : le stockage par
  organisation, l'application OAuth d'une organisation et l'écran.
- Un outil qui n'admet que la connexion de chaque personne ne se joint pas avec une clé d'organisation, et l'hôte n'a pas
  d'application OAuth chez lui : seule l'organisation peut l'y créer.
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

Non-objectifs : un format à part (le profil est repris tel quel) ; un outil MCP de plus (ADR-002) ; un éditeur
libre à l'écran, qui écrirait une définition sans document de départ ; une création par l'administrateur d'une organisation ;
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
que nomment les comptes de l'organisation, ses activations et le connecteur d'une fonction servie ([exposition](connecteurs-prives-exposition.md)), montrée
telle quelle aux assistants (`find`, `read`, les refus, le lien de connexion). Un enregistrement sous un espace déjà connu de l'organisation est
une version de son connecteur.

Une session nomme aussi le connecteur par son espace déclaré, là où elle le nomme par son nom : `connector.connect`, la
section de `read {path: "functions"}`, et les opérations d'`admin_connector` qui prennent un connecteur (`activate`,
`deactivate`, `accounts`, `create_account`). Une procédure cite ainsi `custom_erp` partout, sans clé propre à l'instance.
Une seule fonction résout le nom (`namedConnector`, `privateConnectorKey`, `server/private-connectors/served.ts`), parmi
les connecteurs privés servis à l'organisation de la session, lus sous sa session et filtrés par son organisation, et
rend la clé, que la suite seule voit ; dans l'ordre : une clé d'un de ces connecteurs reste elle-même (la clé exacte
garde la priorité) ; un nom qu'une autre source sert, un connecteur de l'instance ou, dans la liste des fonctions,
l'API de l'hôte, reste le sien ; l'espace d'un de ces connecteurs devient sa clé ; tout autre nom reste lui-même, refusé
ensuite comme avant (« Unknown connector custom_erp »). Un nom hors du préfixe `custom_` ne lit rien. Une autre
organisation qui sert le même espace n'est jamais lue : l'espace ne mène qu'au connecteur de l'organisation de la session.

**Validation** (`server/private-connectors/validation.ts`). Trois contrôles, dont tous les problèmes se rendent ensemble :

1. le profil de la lib (`validate`), qui borne aussi la définition à 100 fonctions et 256 Ko (`custom_api_too_large`) ;
2. sur une définition que le profil accepte : `toDefinition` (`private_connector_not_generated` si la fabrique ne la
   générerait pas), puis le contrôle de déclaration d'oto-core sur elle seule, `declarationProblem`, extrait de
   `registerConnectors` (`private_connector_declaration`, son message) ;
3. ce qu'oto exige en plus, sur ce qui se lit de la définition, sauf une place que le profil a déjà nommée : l'espace
   est le nom (`private_connector_namespace_mismatch`) ; il n'est pas déjà servi par l'instance, seul ou en `_act`
   (`private_connector_namespace_taken`, les espaces réservés de `reservedNamespaces`), ni par l'API de l'hôte de
   l'organisation (même code) ; l'authentification est admise (`private_connector_auth_not_supported` sinon : `none`,
   `api_key`, `bearer`, `basic`, `oauth2_client_credentials`, `oauth2_user`) ; avec `oauth2_user`, `modes` est exactement
   `["byo_user"]` (`private_connector_modes`) : un compte d'équipe ou d'organisation n'aurait personne pour consentir.

   Adresses et secrets, qu'oto juge **lui-même**, sans s'en remettre au profil, même là où le profil a déjà nommé un
   problème. Chaque adresse fixe (`base_url`, `token_url`, `authorize_url`, l'adresse d'identité, et
   `https://<logo_domain>/`, que le serveur lit pour le logo) est lisible (`private_connector_address_unreadable`), en
   `https` (`_not_https`), sans identifiants `user:pass@` (`_userinfo`), sans query ni fragment (`_query`), sur le port
   443 (`_port`) ; puis elle passe la garde **par sa résolution** (`resolutionFault`, `address-guard.ts`) : une adresse
   résolue interne (`_internal`, IPv4 décimale, `169.254.…`, ULA, site-local, IPv6 mappées ou traduites, tout
   `64:ff9b::/32` hors du NAT64 bien connu `64:ff9b::/96`, jugé par ses 32 derniers bits, compris) ou un nom qui ne se
   résout pas en 5 s (`_unresolved`) sont refusés ; la résolution elle-même lève sur une adresse illisible ou autre que
   `https`. `logo_domain` est un nom d'hôte nu (`private_connector_logo_domain`). Aucune autre valeur n'est une adresse
   (`private_connector_address_not_admitted`), même là où le profil refuse déjà la clé ou la forme : une valeur se juge
   par son origine, comme le parseur d'adresses la lit (tabulations et sauts de ligne effacés, `\` pour `/`), sous deux
   bases, `https` et `http`, sans quoi `https:hôte` et `https:/hôte` se liraient relatifs. Le chemin d'une fonction,
   collé à `base_url`, commence par `/` et reste sous sa base (ni `//hôte`, ni `/\hôte`, que le profil admet) ; une
   autre valeur du connecteur, de son `auth` ou de l'appel d'une fonction (correspondances, constantes), sans espace
   (une phrase qui cite une adresse reste permise), ne mène à aucune autre origine web ni n'a la forme `schéma://`. Seules
   exceptions, pour `oauth2_user` : `resource` et les scopes, identité comprise, des identifiants en forme d'adresse qui
   partent en paramètres et ne sont jamais appelés ; ni résolus, ni liés au secret. Une `audience` en forme d'adresse dans
   `authorize_params` reste refusée. Aucune valeur fixe ne ressemble à un secret
   (`private_connector_literal_secret`, `literals.ts`) : en-têtes du connecteur, paramètres fixes de l'adresse
   d'autorisation (`authorize_params`), constantes d'en-tête, de query et de corps de chaque fonction, tableaux compris, et
   segments de chemin des adresses fixes et de `resource` : sous un nom dont le dernier
   mot porte un secret (`Authorization`, `X-Erp-Key`, `token`, `apiKey`, `password`…), ou par sa forme, quel que soit son
   nom (schéma d'authentification `Bearer …`, préfixe de clé connu, JWT, jeton de 32 caractères et plus à forte
   entropie) ; un UUID avec ses tirets passe, comme identifiant ; le message ne cite jamais la valeur.
   Une valeur qui vient d'un argument ou d'un champ du compte reste permise : la définition n'en porte que le nom.

   Le profil n'admet pas d'autre adresse : le chemin d'une fonction est relatif (`/…`, sans query ni fragment) et se
   colle à `base_url`, la pagination lit un curseur ou un numéro dans la réponse, jamais une adresse, et `base_urls`,
   `settings` et le fichier rendu par adresse (`output.file`) sont refusés.

**La classe suit la méthode** (`function-classes.ts`), à l'écriture d'une version, quelle que soit la porte : `DELETE` est
`sensitive` avec `effect: destroy` (`private_connector_class_destroy`) ; `PUT` et `PATCH` ne sont jamais `read`
(`private_connector_class_write`) ; un `POST` peut l'être, comme une recherche. Une version déjà enregistrée qui ne la suit
pas reste servie telle quelle : la règle n'est pas lue au service (`served.ts`). Y revenir, ou la reprendre dans une nouvelle
version, est refusé avec ce qu'il faut changer ; importée dans une autre instance (`org import`), elle arrive retirée, comme
toute définition refusée, et l'import continue.

**Service** (`server/private-connectors/service.ts`). `checkPrivateConnector` : le contrôle à blanc, réservé lui aussi à
l'équipe plateforme, tous les problèmes et ce qui est servi sous l'espace, rien d'écrit. `savePrivateConnector` : contrôlée de même ; refusée, rien n'est écrit et la
version précédente reste servie ; acceptée, une version s'ajoute et devient celle servie (le même document déjà servi ne
change rien). `restorePrivateConnector` : le document d'une version passée, contrôlé à nouveau (l'instance a pu changer),
devient une version neuve qui la nomme ; sa source est relue à l'écriture, sous le verrou du connecteur et non purgée
(`conflict` sinon). Deux premiers enregistrements simultanés d'un même espace donnent un connecteur et deux versions :
l'insertion du connecteur est sans effet sur conflit, et le second prend la branche d'une version suivante, sous verrou.
Chaque écriture (enregistrement, retour, retrait) rend la vue lue dans sa propre transaction, sous ce verrou : relue
ensuite, elle montrerait la version qu'une écriture concurrente aurait validée entre-temps.
Un retour qui trouve le verrou tenu par une purge l'attend, puis relit sa source dans l'état validé : `db.tx` doit rester
en READ COMMITTED, car en REPEATABLE READ cette relecture lirait l'instantané d'avant la purge, une source périmée.
`removePrivateConnector` : le connecteur cesse d'être servi, sa clé et ses versions restent, son application OAuth est
supprimée dans la même transaction, ce que dit le récapitulatif avant l'accord ; un enregistrement ou un
retour sous le même espace le rouvre, sans application : un administrateur l'enregistre de nouveau ; sa ligne se lit d'abord sous verrou (`not_found` si absente ou déjà retirée). Les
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

**Rédaction par l'assistant** (`server/private-connectors/functions.ts`). Deux fonctions natives derrière `call`, dans le
MCP de l'organisation, réservées à l'équipe plateforme ; aucun outil de plus. L'organisation est celle de l'adresse
appelée, jamais un argument : une session ouverte sur une organisation n'en atteint aucune autre.

- `private_api.read` (classe `read`, que `read` exécute aussi) : sans argument, les connecteurs privés de
  l'organisation ; avec `namespace`, ses versions et sa définition, servie ou d'une `version`, par parties quand elle est
  longue. Les textes sont ceux de l'administration (`server/private-connectors/texts.ts`).
- `private_api.save` (classe `sensitive`) : la définition entière, en objet, telle que `private_api.read` la montre. Son
  récapitulatif est le contrôle à blanc : refusée, elle nomme tous ses problèmes sans jeton d'accord (`settled`, rien à
  confirmer) ; acceptée, il dit les fonctions ajoutées, retirées et changées et les champs changés du connecteur, car une
  définition remplace la précédente en entier et une fonction oubliée cesserait d'être servie. Le jeton lie cette
  définition exacte : une autre rend un nouveau récapitulatif. Un `confirm: true` sans jeton n'enregistre rien sur la
  porte MCP. À la création, le récapitulatif dit l'adresse où partiront les clés et les fonctions servies.
- `base_version` : la dernière version du connecteur, dont part la définition ; absente à la création seule. Une autre
  version est refusée (`conflict`, `requireBase`), au récapitulatif puis sous le verrou de l'écriture : un accord donné sur
  la version 1 n'écrase pas la version 2 d'un autre, et un jeton déjà employé n'enregistre rien une seconde fois.

Visibilité : `staffOnly` (`catalog/define.ts`). Le catalogue d'une personne (`org-catalog.ts`) ne porte ces fonctions que
pour l'équipe plateforme ; pour tout autre, administrateur compris, `find` et `read` ne les montrent pas et `call` les dit
inconnues. Ce champ ne décide aucun droit : le service refuse (`requirePlatformTeam`), par `callFunction` aussi. Un jeton de
pseudonymisation dans une définition est refusé, comme vers un connecteur : relue sous la porte puis réenregistrée, elle le
servirait à tous.

**Journal.** Le journal d'administration ne garde jamais une définition : l'argument `definition` d'un appel y est
remplacé par son empreinte SHA-256 et sa taille (`adminJournalEntry`), qui suffisent à dire quelle version un appel a
écrite. Une purge n'a donc rien à y effacer. Le journal de l'organisation suit la même règle : dès l'ouverture de la ligne
(`openedEntry`), un appel de `private_api.*` n'y laisse que des empreintes, qu'il soit servi, refusé ou mal écrit ; sous un
autre nom, une définition se reconnaît à sa forme, sous la clé `definition` ou à la place des arguments. Un enregistrement par `private_api.save` inscrit en plus sa ligne
au journal d'administration (`journalStaffWrite` : outil `private_api`, opération `save`, l'auteur, l'organisation,
`private_connector:custom_erp v3`) : l'auteur d'une version se lit au même endroit, quelle que soit la porte.

**Purge.** Un secret écrit par erreur dans une définition se retire de l'historique par la commande de l'hôte
`oto-platform private-connector purge-version --org <slug> --namespace <custom_…> --version <n>` (`--version` se
répète : un secret repris par plusieurs versions, un libellé changé depuis, se purge en une fois), sous le rôle
propriétaire : sans `--yes`, elle dit ce qu'elle ferait ; avec `--yes --by <email>` (un membre de l'équipe plateforme),
elle remplace le document de la version par un tombeau `{}` daté (`purged_at`) et écrit la ligne `cli
private_connector purge_version` au journal d'administration, en une transaction. La purge couvre les versions au contenu
identique (un retour copie le document qu'il reprend ; un enregistrement peut reprendre un document passé) : toutes sont
purgées ensemble et nommées au compte rendu. La version garde son numéro, sa date et sa place ; elle ne peut plus être
servie à nouveau (un retour est refusé, `conflict`). Une version servie, ou dont une copie est servie, est refusée :
l'équipe plateforme en sert d'abord une autre (un retour, ou une définition corrigée), ou retire le connecteur, dont la
dernière version devient alors purgeable. `--place <place>` (en notation pointée, `connector.headers.X-Token`) dit en
plus les versions non purgées, servie comprise, qui portent la même valeur à cette place, sans la citer : la purge ne
les prend pas sans qu'on les nomme par `--version`. Une purge ne dispense jamais de faire tourner le secret chez le
fournisseur : il a été lu par les membres, et reste quelques jours dans les sauvegardes de la base managée.

**Exposition, garde de sortie et origine d'un secret** : [connecteurs-prives-exposition.md](connecteurs-prives-exposition.md).

### Création à l'écran

« Connecteur personnalisé », le nom d'un connecteur privé à l'écran : une entrée de la fenêtre « Ajouter un connecteur », et
un îlot « Connecteurs personnalisés » de l'écran Connecteurs, montrés à l'équipe plateforme seule
(`platformPrivateConnectors`, `null` pour tout autre, administrateur compris). Cette visibilité ne décide rien : chaque
porte refuse d'abord, dans le service (`server/private-connectors/screen.ts`, `requirePlatformTeam`), avant même de juger la
forme de la demande.

Le parcours, chaque temps par sa porte sous `admin/private-connectors` :

1. **Décrire** (`POST …/proposal`) : l'adresse du document OpenAPI, son fichier ou son texte. Sans document, l'écran donne
   la demande à faire à l'assistant. Une adresse se lit par le transport gardé (`https`, adresse résolue contrôlée à la
   connexion), sans redirection, sans rien de l'appelant, 5 Mo et une durée bornés ; tout échec du réseau rend le même refus.
   JSON seul : lire du YAML demanderait une dépendance de plus. Une adresse d'API relative se complète par celle du document
   (`openapi-reading.ts`) ; un nom de serveur à compléter (`{société}.exemple.fr`) est laissé à la personne. Revenir à cette
   étape garde ce qui y a été donné ; relire demande d'abord, si le brouillon a été retouché.
2. **Choisir** : `fromOpenApi` de la lib convertit, oto propose (`proposal.ts`). Les lectures sont cochées, les écritures
   jamais ; une lecture qui a un problème ne l'est pas. Chaque fonction se relit et se modifie (nom, description, classe,
   exemple), et les opérations écartées sont listées avec leur raison. Un exemple absent du document est composé d'après le
   schéma, et le dit. Chaque carte montre les paramètres, et ceux qu'un nouveau document ajoute, retire ou réécrit. Un `POST`
   classé « Lit » porte un avertissement ; la classe d'une suppression ne se change pas. L'effet d'une écriture sensible est
   posé par le serveur, et l'accord demandé nomme toujours la méthode et le chemin (`draft.ts`). 300 fonctions sont proposées au
   plus, 100 cochées d'office au plus : ce que porte un connecteur. Une `$ref` externe n'est jamais suivie, une description
   qui se renvoie à elle-même est coupée. Chaque opération est développée dans une borne de valeurs, tout le document dans
   une autre, références répétées comprises (`openapi-bounds.ts`), et le travail est borné en temps (`work-budget.ts`) : au-delà, ce qui reste est écarté, et les motifs de texte coûteux sont retirés des schémas.
3. **Vérifier** (`POST …/check`) : le contrôle à blanc du service. Tous les problèmes reviennent à leur place, en français ;
   sans problème, le récapitulatif dit les fonctions ajoutées, changées et retirées, où partira la clé, et les comptes qu'un
   changement d'origine met de côté. « Enregistrer » (`POST …/save`) renvoie le brouillon entier, que le service rejuge : rien
   d'un contrôle passé n'est cru. Il nomme les fonctions qui écrivent, et dit que tous les membres lisent la définition.
4. **Se connecter** : la version servie, la façon de s'y connecter et les hôtes joints, puis la fiche de l'outil, celle de
   tout connecteur : sa clé, ou d'abord son application OAuth (l'îlot de l'écran quand la fenêtre n'offre pas encore l'outil). Pour une application à enregistrer, les trois gestes dans
   l'ordre (chez l'outil avec l'adresse de retour, sur l'écran Connecteurs, puis chacun son compte), les mêmes ici et sur
   l'îlot (`etapes-de-l-application.tsx`). Aucun secret ne passe par ces portes.

Tant qu'un brouillon est en cours, fermer la fenêtre demande d'abord (`abandon.tsx`).

Depuis l'îlot, la fiche d'un connecteur (`GET …/<espace>`) montre ses fonctions et ses versions, revient à une version
(`POST …/<espace>/restore-check`, puis `…/restore`) et importe une nouvelle version. Celle-ci garde l'adresse, le nom et la
façon de se connecter servis ; ses fonctions se rapprochent de celles du document par leur opération (méthode et chemin) :
le texte relu reste, l'appel et les arguments viennent du document. Une fonction servie qui n'y est plus reste cochée, et se dit.

`base` porte la dernière version que la personne a lue, `null` à la création : une version enregistrée entre-temps rend
`conflict`, au contrôle puis sous le verrou de l'écriture. Un enregistrement ou un retour inscrit sa ligne au journal
d'administration (outil `private_connector_screen`), la définition réduite à son empreinte ; le journal de la porte ne garde
ni l'adresse du document ni son texte. Le retrait ne se fait pas à l'écran : il reste à `admin_connector`.

### Texte à accepter

Quand l'hôte déclare un `agreement` ([connecteurs et comptes](connecteurs-et-comptes.md) § Texte à accepter), il vaut pour un
connecteur privé comme pour un autre : la personne l'accepte avant une clé ou un consentement, depuis sa session web.

- **Composition** : à la déclaration de la version servie (`withPrivateAgreement`), avec le libellé et les conditions de la
  définition. L'accord et sa preuve se rangent sous la clé interne, jamais sous l'espace, que deux organisations peuvent porter.
  Un texte que l'hôte change fait refaire les versions gardées en mémoire.
- **Conditions du service** : `connector.terms`, `{ url, checked_on }` ou `{ none: "open_data" | "no_terms" | "not_found" }`,
  la forme des connecteurs partagés. L'adresse n'est jamais appelée : elle se juge à part (`termsProblems`), hors de la résolution
  et de la liaison d'un secret.
- **À l'enregistrement** (écran et `private_api.save`), sous un `agreement` : `terms` exigé
  (`private_connector_terms_missing`), et un libellé sans accolade. Rien pour un outil ouvert, où rien ne se branche. À l'écran,
  l'adresse que donne le document (`info.termsOfService`) est proposée, et le serveur pose le jour de la saisie.
- **Déjà enregistrés sans conditions** : ils restent servis, et aucun compte n'est coupé. Leurs conditions sont dites
  introuvables (`not_found`) : le texte se montre sans lien, et l'écran le rappelle aux personnes déjà branchées. La version
  suivante les demande ; un retour à une version passée, non.

### Consentement d'une personne

Un connecteur privé `oauth2_user` court sur le compte de chaque personne, connecté par le parcours commun ([connecteurs et
comptes](connecteurs-et-comptes.md) § Consentement d'une personne). Ce qui lui est propre :

- **L'application OAuth est celle de l'organisation.** Un administrateur la crée chez l'outil, y déclare l'adresse de
  retour, puis enregistre son identifiant et son secret à l'écran Connecteurs : jamais dans une définition, que lisent tous
  les membres, ni par un outil MCP, qui la ferait passer par la conversation. Une ligne par connecteur
  (`platform.private_connector_applications`, `20261222165359`), le secret chiffré par le coffre et lié au connecteur.
  `POST admin/connector-applications/<clé>` (`{ client_id, client_secret, bound_to }`, `setConnectorApplication`) la pose
  ou la remplace, `DELETE` la retire (`removeConnectorApplication`), pour un administrateur et un connecteur servi ; le
  retrait vaut aussi pour un connecteur repassé à la clé, dont le secret resterait sinon en base. Un connecteur retiré
  pendant la saisie : `conflict`, rien n'est gardé. `bound_to`
  est la liaison que l'écran montrait : une version enregistrée entre-temps rend `conflict`, `definition_changed`, et rien
  n'est écrit. Le secret n'est jamais rendu, ni journalisé ; l'identifiant ne l'est qu'à un administrateur, jamais au
  journal.
- **Ou celle que l'hôte fournit** : `registerConnectors(definitions, { privateOauthApplications: { <clé interne>:
  { clientId, clientSecret, boundTo } } })`, lue par l'hôte (son environnement, son coffre), jamais par le paquet. Elle passe
  avant celle de la base, sous sa seule liaison (`boundTo`) : une version servie sous d'autres adresses ne la reçoit pas,
  et l'état redevient celui de la base. Personne ne la saisit : l'écran ne la propose pas, `POST` la refuse, et chacun
  clique « Connecter mon compte ». Le connecteur reste servi à sa seule organisation, comme tout connecteur privé.
- **Ses états.** `missing`, jamais enregistrée ; `stale`, enregistrée pour d'autres adresses que celles de la version
  servie ([exposition](connecteurs-prives-exposition.md) § Origine d'un secret) ; `ready`. Tout membre lit l'état
  (`ConnectorAccountForm.application`) ; un administrateur lit en plus l'identifiant, la date, l'hôte qui reçoit le secret,
  ceux qui reçoivent autre chose, et l'adresse de retour (`orgConnectorApplications`), et voit encore celle d'un connecteur
  repassé à la clé (`unused`), seulement pour la retirer. Hors de `ready`, nul ne se connecte
  et aucun appel ne part, jeton d'accès encore valide compris : appel, `connector.connect` et page de connexion refusent
  (`application_missing`, `application_stale`), nomment les administrateurs et donnent l'adresse de l'écran.
- **Relue à chaque usage**, jamais gardée avec la version : au départ, au retour, à l'appel, et sous le verrou du compte
  juste avant un renouvellement. Une application remplacée ou retirée cesse de servir tout de suite, sur tous les processus.
- **Une adresse de retour par connecteur** : `…/api/platform/connector-consent/private-return/<clé>` avec un retour commun, sinon
  `…/connector-consent/private-callback/<clé>` à l'adresse de l'organisation (`connectorConsentRedirectUri(origin, clé)`). Le
  serveur d'autorisation est choisi par une organisation : sur une adresse partagée, il pourrait y renvoyer le code d'un
  autre connecteur, que l'échange lui enverrait ensuite (RFC 9700 § 4.4). Elle n'est jamais sous celle des connecteurs de
  l'instance : des tiers (Slack, GitHub selon le réglage) admettent tout sous-chemin d'une adresse déclarée, donc y
  enverraient un code de l'application de l'instance. Aux deux portes, la clé du chemin est
  exactement celle de la demande ; sinon refus, avant toute lecture de l'application et tout envoi.
- **Du départ au retour**, la demande retient la liaison servie et l'identifiant envoyé. L'un ou l'autre changé
  (`definition_changed`, `application_changed`), le code n'est pas échangé et la personne recommence. La base exige les deux
  pour un connecteur privé, le retour refuse une demande qui ne les a pas, et aucune session ne les lit.
- **Où il s'enregistre** : la clé interne partout en base ; l'espace déclaré ne sert qu'aux textes et au libellé du compte
  (« ada@acme.test (custom_erp) »).

### Passage d'une clé à un consentement

Une version peut faire passer le connecteur d'une clé au compte de chacun, ou l'inverse. Rien n'est écrit ni détruit : l'état
d'un compte se calcule à chaque lecture, depuis la liaison de son secret et celle de la version servie (`outdatedOf`,
`effectiveStatus`, `account-outdated.ts`), en un seul endroit que lisent la résolution, `find`, `context`,
l'administration et l'écran.

- **Motif `mode`** : le compte se connectait autrement (sous un consentement, un compte sans secret l'est aussi). Il n'est
  jamais choisi, ni ambigu avec le nouveau, ni compté dans `accounts_per_owner_max` ; nommé dans un appel, le refus dit
  pourquoi et porte l'adresse de connexion. Une version précédente reprise, il ressert sans geste, sauf s'il a été repris
  entre-temps : un ancien compte à clé reconnecté sous le même nom (« ada@acme.test (custom_erp) ») garde les jetons à la
  place de sa clé, à ressaisir au retour.
- **Repris, il compte de nouveau** : une clé posée sur un ancien consentement, ou un consentement rangé sur un ancien
  compte à clé, passent par les capacités de l'hôte comme un compte de plus (`requireAccountCapacity`).
- **Motif `origin`** : même mode, une adresse a changé. Un consentement est à refaire ; une clé, à saisir de nouveau.
- **D'un consentement à une clé** : la clé posée sur l'ancien compte en efface l'état d'erreur et les droits accordés, qui
  le laisseraient sinon à reconnecter pour toujours.
- **Avant l'accord**, le récapitulatif d'un enregistrement ou d'un retour à une version dit le changement de mode, combien
  de comptes ne serviront plus ou sont à reconnecter, et si l'application reste à enregistrer, d'après son état : un
  connecteur retiré a perdu la sienne sans qu'une adresse change, et celle d'un connecteur repassé à la clé sert encore
  au retour. Il dit aussi une adresse du jeton qui change sous le même hôte (`token_address`) : la liaison compare des
  origines, rien ne serait redemandé et rien d'autre ne le montrerait. `admin_connector accounts` montre `outdated`.

### Suppression et transfert

Les trois tables partent avec l'organisation (`oto-platform org delete`). Son export (`org export`) porte les connecteurs,
leurs versions et l'identifiant de leur application OAuth, jamais son secret. L'import (`org import`) reprend les
définitions sous une clé interne neuve, leurs activations fermées et leurs comptes désactivés, sans clé ; l'application
OAuth s'enregistre de nouveau. La définition servie est contrôlée à l'import comme à son enregistrement ; refusée, le connecteur arrive retiré.

## Décisions et alternatives écartées

- **Vue par organisation** (JB, 27/11/2026) : une vue construite par requête, passée en paramètre aux services qui
  déclarent ou listent un connecteur. Écartés : un état global par organisation, et un contexte implicite par requête
  (`AsyncLocalStorage`), qui cacherait quelle vue sert.
- **Origine par compte** (exposition, 29/11/2026) : une colonne du compte, en clair (une origine n'est pas un secret),
  écrite à la saisie. Écarté : l'origine dans le chiffré du secret, qui demanderait de déchiffrer pour compter les
  comptes touchés.
- **Clé montrée aux assistants** (décidé par JB, relecture du 30/11/2026) : le connecteur d'une fonction privée est sa clé
  interne (`custom_0a1b2c3d`), que `find`, `read` et les refus montrent telle quelle ; elle ne dit rien d'une autre
  organisation. Écarté : l'espace à la place, qui demandait une traduction dans chaque rendu.
- **Espace accepté à l'entrée** (demandé par Alexis, 17/12/2026) : la clé reste le nom que montrent `find`, `read`, les
  refus et le lien ; l'espace déclaré est accepté en plus partout où une session nomme le connecteur, résolu dans son
  organisation. Le refus du compte que sert le contrat d'une fonction (`read`) nomme la clé, comme le refus d'un appel et
  le lien, et non plus l'espace. Collision : un nom servi par un connecteur de l'instance ou par l'API de l'hôte reste à
  cette source, comme une fonction dont le nom est déjà servi ([exposition](connecteurs-prives-exposition.md) § Exposition) ; le connecteur privé reste joignable par sa
  clé, et l'ajout d'un connecteur privé ne fait jamais changer de connecteur un nom qui en désignait un. Écartés :
  l'espace à la place de la clé dans les rendus (décision du 30/11/2026, ci-dessous) ; un refus sur collision, qui
  priverait l'organisation du connecteur de l'instance qu'elle appelait déjà ; la résolution dans chaque service de
  comptes (activation, compte, sonde, lien), où les écrans, qui nomment déjà la clé, n'en ont pas besoin.
- **Version qui ne se déclare plus** (relecture du 30/11/2026) : écartée, une ligne au log par version. Écarté : une panne
  (`internal`), qui faisait tomber `find`, l'écran Connecteurs et tout appel d'un connecteur privé de l'organisation.
- **Qui écrit la définition** (décidé par JB le 27/11/2026) : l'équipe plateforme seule, comme l'API d'un hôte. Écarté :
  l'administrateur de l'organisation sous une capacité que l'hôte lui ouvrirait (`private_connectors`), qui portait le
  besoin « à chaud, sans nous » ; la capacité n'est pas créée.
- **Clé et registre** (JB, 27/11/2026) : une clé interne `custom_<8 hex>` et un espace servi propre à l'organisation.
  Écarté : le nom choisi par l'organisation comme clé de `platform.connectors` et du registre du processus, qui
  révélait l'existence d'un homonyme et faisait modifier un état global par une organisation.
- **Rédaction dans le MCP de l'organisation** (demandé par Alexis, 22/12/2026) : deux fonctions derrière `call`. Écarté : un
  client du MCP d'administration branché par OAuth, dont le jeton renouvelable ouvrirait toutes les organisations à un
  assistant qu'un texte piégé aurait détourné ; ici, un tel texte n'atteint que l'organisation de la session, et chaque
  écriture attend l'accord sur son récapitulatif.
- **Deux fonctions, pas cinq** : le contrôle à blanc est le premier temps de `private_api.save`, comme en administration.
  Écartés : `private_api.check`, qui le doublerait ; `from_openapi`, `restore` et `remove`, sans besoin aujourd'hui, les
  deux dernières restant à l'administration.
- **La définition en objet, entière** : écartés, le texte JSON (un `arguments` de `call` porte déjà un objet, et le JSON
  échappé deux fois se recopie mal) et l'ajout d'une seule fonction, qui demanderait une fusion côté serveur ; le
  récapitulatif dit ce qui disparaît.
- **Une version de départ en argument** : écarté, lier le jeton d'accord à l'état du connecteur, qui changerait la
  confirmation de toutes les fonctions ; l'argument entre déjà dans ce que le jeton signe.
- **`oauth2_user` admis** (décidé par Alexis, 22/12/2026 ; remplace la décision de JB du 27/11/2026, qui l'écartait tant
  que l'application OAuth d'une organisation n'avait pas de place au coffre) : chacun connecte son compte, sous une
  application qu'un administrateur enregistre à l'écran seul. Écartés : le secret reçu par `private_api.save` ou
  `admin_connector`, qui passerait par la conversation et le modèle ; l'application dans la définition, lue de tous et
  versionnée en ajout seul, ou dans un compte d'organisation, que la résolution pourrait choisir.
- **Adresse de retour par connecteur privé** (décidé par Alexis, 22/12/2026) : écarté, l'adresse commune aux connecteurs de
  l'instance, qui laisserait un serveur choisi par une organisation recevoir le code d'un autre ; la même suivie de la clé,
  qu'un tiers qui admet les sous-chemins confondrait encore.
- **Anciens comptes mis de côté** (décidé par Alexis, 22/12/2026) : écartés, les désactiver ou les supprimer à la bascule,
  une écriture sur le compte d'autrui qu'un retour de version ne rendrait pas ; une colonne de mode sur `accounts`, que le
  premier mot de la liaison dit déjà.
- **Application lue à chaque usage** : écarté, la garder en mémoire avec la version ; retirée, elle servirait encore sur les
  autres processus.
- **Exceptions de sortie** (JB, 27/11/2026) : aucune ; une API joignable seulement en réseau privé passe par un pont
  exposé en `https` public. Des exceptions déclarées par l'hôte, liées à une organisation, pourront s'ajouter sans rien
  casser.
- **Écran** (décidé par Alexis le 30/12/2026) : l'équipe plateforme crée et versionne un connecteur à l'écran Connecteurs,
  depuis un document OpenAPI. Écarté : la définition en seule lecture, sans éditeur dans le paquet (JB, 27/11/2026) ; créer un
  connecteur demandait alors de passer par l'assistant même quand l'outil publie sa description. Écartés aussi : l'ouvrir à
  l'administrateur d'une organisation (« Qui écrit la définition », inchangé) ; un second écran, quand la fenêtre d'ajout mène
  déjà à la clé ; y retirer un connecteur, geste rare qui coupe des comptes, laissé à l'administration.
- **Écritures décochées d'office** : écarté, tout cocher ; un document écrit par un tiers donnerait à l'assistant le droit de
  modifier l'outil sans que personne l'ait choisi.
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
- **UUID avec ses tirets** (décidé par Alexis, relecture du 01/12/2026) : il passe, parce qu'il sert surtout
  d'identifiant (un tenant, un espace de travail) ; une clé en forme d'UUID passe donc aussi, et la même valeur sans
  tirets, 32 caractères hexadécimaux, est refusée. Écarté : refuser tout UUID, qui refuserait l'identifiant d'un tenant
  écrit dans une adresse ou une constante.
- **Aucune dérogation à un faux positif** (décidé par Alexis, relecture du 01/12/2026) : une valeur fixe refusée à tort
  passe en argument ou en champ du compte, dont la définition ne porte que le nom. Écarté : une dérogation déclarée
  dans la définition, sous laquelle un vrai secret passerait aussi.

## Sécurité et confidentialité

- Aucun secret dans une définition, qui est lisible par les membres de l'organisation : le profil refuse tout en-tête
  qui authentifie ou route la requête, oto refuse en plus identifiants et query dans une adresse et toute valeur fixe qui
  ressemble à un secret, par son nom ou par sa forme quel que soit son nom (clé à préfixe connu, JWT, jeton aléatoire de
  32 caractères et plus, `literals.ts`), tableaux du corps et segments de chemin des adresses fixes compris ; les champs
  du coffre sont nommés, jamais remplis. Une détection par la forme n'est pas exhaustive (un jeton court ou en forme
  d'UUID passe, de même qu'environ un jeton aléatoire base62 de 32 caractères sur 110, écarté par sa part de mots ou une
  classe de caractères manquante : 18 sur 2 000 dans le test des seuils, à graine fixe ; le chemin relatif d'une
  fonction, `call.path`, et le nom d'hôte d'une adresse fixe ne sont pas jugés par leur forme) : un secret passé malgré
  tout se purge (§ Purge).
- Une adresse se juge à l'écriture par sa résolution, sur toutes les adresses rendues. Ce contrôle ne remplace pas la
  garde de chaque requête : une résolution qui change ensuite est refusée à l'appel, par le transport gardé.
- Le secret d'une application OAuth ne part qu'à l'hôte du jeton pour lequel il a été saisi, que l'écran nomme avant la
  saisie ; la base n'accorde à une session ni l'identifiant ni le chiffré.
- Deux chemins d'une même origine (deux locataires d'un fournisseur d'identité partagé) ont la même liaison : une version
  qui passe de l'un à l'autre ne redemande rien, pour une clé comme pour une application. Seule l'équipe plateforme écrit
  une définition.
- Aucune écriture d'une définition sous la session d'une personne, membre de l'équipe plateforme comprise : le rôle du serveur seul, et la
  RLS refuse toujours une organisation que l'appelant n'atteint pas.

## Écart avec le code

- Écrit : le stockage, la validation, le service et l'administration ; l'exposition (vue par organisation, `find`,
  `read`, `call`, comptes, formulaire de l'écran Connecteurs), la garde de sortie sur toute requête et l'origine d'un
  secret gardée sur son compte.
- Écrit aussi : la lecture et l'enregistrement par l'assistant (`private_api.*`) ; `oauth2_user`, son application OAuth et
  l'îlot de l'écran Connecteurs où elle s'enregistre.
- Hors de cette version : un client OAuth public, sans secret ; un connecteur privé à plusieurs accès.
- Une version qui périme une application ne prévient pas les administrateurs : le récapitulatif avant l'accord, l'écran et
  les refus le disent.
- Revenir à une version peut laisser une personne au-dessus d'`accounts_per_owner_max` : les comptes mis de côté y comptent
  de nouveau, et seuls la création ou la reprise suivante d'un compte sont refusées.
- Écrit aussi : la création à l'écran (§ Création à l'écran).
- Pas encore écrit : la conversion d'un document OpenAPI par l'assistant ; un document YAML ; la définition en lecture à
  l'écran pour les membres hors de l'équipe plateforme.

## Questions ouvertes

- Le transfert d'une organisation qui a des connecteurs privés : la définition est refaite à la main sur l'hôte
  cible, et ses comptes et activations restent hors de l'export tant que le rattachement à la clé tirée sur l'hôte cible
  n'est pas conçu.

## Historique

- 2026-12-30 : l'accord au texte de l'hôte vaut aussi pour un connecteur privé, qui porte les conditions de son service ; ceux
  déjà enregistrés continuent, sous le texte sans lien — décidé par Alexis (source : sa décision du 29/12/2026, un même texte
  pour chaque connecteur).
- 2026-12-30 : la classe d'une fonction suit sa méthode à l'écriture d'une version ; celles déjà enregistrées restent servies.
- 2026-12-30 : création, nouvelle version et retour à une version à l'écran Connecteurs, par l'équipe plateforme, depuis un
  document OpenAPI ; remplace la définition en seule lecture à l'écran — décidé par Alexis (source : sa décision du
  30/12/2026).
- 2026-12-23 : l'hôte peut fournir l'application OAuth d'un connecteur privé (`privateOauthApplications`), sous sa seule
  liaison : personne ne saisit d'identifiant ni de secret — décidé par Alexis (source : sa décision du 23/12/2026).
- 2026-12-22 : l'application gardée d'un connecteur repassé à la clé se retire à l'écran ; le récapitulatif dit une adresse
  du jeton qui change sous le même hôte ; le nom que rend le tiers s'écrit sur une ligne, sans caractère de contrôle.
- 2026-12-22 : `oauth2_user` admis pour un connecteur privé : application OAuth enregistrée par un administrateur à l'écran
  Connecteurs, adresse de retour propre à chaque connecteur, anciens comptes mis de côté sans être touchés au passage d'un
  mode à l'autre, application supprimée au retrait du connecteur — décidé par Alexis (source : sa décision du 22/12/2026).
- 2026-12-22 : la rédaction par l'assistant, `private_api.read` et `private_api.save`, réservées à l'équipe plateforme et
  invisibles des autres ; la définition réduite à son empreinte au journal de l'organisation aussi — demandé par Alexis
  (source : sa demande du 22/12/2026), le principe décidé par JB le 27/11/2026.
- 2026-12-17 : l'espace déclaré est accepté là où une session nomme le connecteur (`connector.connect`, section
  `functions`, opérations sur les comptes d'`admin_connector`), résolu dans son organisation, la clé exacte d'abord et un
  nom servi par l'instance ou l'API de l'hôte gardé à sa source ; le refus du compte d'un contrat nomme la clé —
  demandé par Alexis (source : sa demande du 17/12/2026).
- 2026-12-02 : une valeur fixe se juge aussi par sa forme, quel que soit son nom (schéma d'authentification, clé à
  préfixe connu, JWT, jeton aléatoire de 32 caractères et plus), tableaux du corps et segments de chemin des adresses
  fixes compris ; un UUID avec ses tirets passe, un faux positif n'a pas de dérogation, et les seuils gardent le taux
  mesuré de jetons aléatoires qui passent — décidé par Alexis (source : relecture du 01/12/2026).
- 2026-12-01 : suite de la relecture de sécurité : valeurs jugées par leur origine, sous deux bases, chemins des
  fonctions et appels compris ; tout `64:ff9b::/32` refusé hors du NAT64 bien connu ; purge de plusieurs versions et
  versions qui portent la même valeur à une place nommée ; une purge ne dispense pas de faire tourner le secret, qui
  reste dans les sauvegardes de la base ; `db.tx` en READ COMMITTED (source : relecture de sécurité des connecteurs
  privés, 30/11/2026).
- 2026-11-30 : relecture de l'exposition : une version qui ne se déclare plus est écartée, l'origine d'un secret part des
  adresses de la validation, lectures en une transaction et filtrées par l'organisation sous la session du personnel,
  comptes et activations d'un connecteur privé hors de l'export, exposition et garde de sortie tirées dans un document
  à part — décidé par JB (source : revue de la PR du chantier, 30/11/2026).
- 2026-11-29 : exposition aux assistants : vue par organisation, fonctions servies sous l'espace et appelées sous un
  compte ordinaire, garde de sortie sur toute requête, origine d'un secret gardée sur son compte, espace confronté à
  l'API de l'hôte ; clé interne montrée aux assistants telle quelle — décidé par JB (source : relecture de l'exposition,
  29-30/11/2026).
- 2026-11-29 : reprise de la relecture : enregistrements simultanés, retrait sous verrou, retour qui relit sa source sous
  verrou, purge des copies au même contenu, lecture d'une définition par parties, `logo_domain` nu, aucune autre adresse
  absolue, garde IPv6 étendue (revue de JB et seconde relecture de sécurité, 27-29/11/2026).
- 2026-11-27 : relecture de sécurité : adresses jugées par oto lui-même (identifiants, query, port, `logo_domain`),
  valeurs fixes secrètes refusées, définition réduite à son empreinte au journal, purge d'une version par la commande de
  l'hôte, clé étrangère de la version servie.
- 2026-11-27 : première version ; qui écrit (l'équipe plateforme), clé interne et espace par organisation, sans
  `oauth2_user` ni exception de sortie, définition en lecture à l'écran, versions en ajout seul avec retour — décidé par
  JB (source : décisions sur la proposition de conception du chantier, 27/11/2026).
