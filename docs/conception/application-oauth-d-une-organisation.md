# L'application OAuth d'une organisation, sur un connecteur partagé

- **Statut** : proposé
- **Dernière révision** : 2026-12-31

## Résumé

Certains connecteurs partagés demandent des droits que le tiers n'accorde à l'application OAuth de l'hôte qu'après une longue validation. Une organisation peut avoir, chez ce tiers, sa propre application, réservée à ses comptes. Elle se connecte alors par elle, avec la description partagée : mêmes adresses, mêmes fichiers, mêmes confirmations, même révocation. L'équipe plateforme ouvre un connecteur à une organisation ; un administrateur de l'organisation saisit l'application ; chaque compte garde celle qui l'a connecté.

## Contexte

[Connecteurs et comptes](connecteurs-et-comptes.md) décrit le consentement d'une personne, l'application que fournit l'hôte, et la révocation d'une autorisation avec le dernier compte qui y tient. Un [connecteur privé](connecteurs-prives.md) court déjà sous l'application de son organisation, mais ne convient pas ici : il ne révoque jamais, et refuse les fichiers et les messages construits.

## Objectifs et non-objectifs

**Objectifs** : ouvrir un connecteur organisation par organisation ; faire vivre côte à côte des comptes de l'application de l'hôte et de celle de l'organisation ; ne jamais envoyer un jeton ou un secret à la mauvaise application ; passer de l'une à l'autre sans perdre ses comptes.

**Non-objectifs** : une application par connecteur ; contourner le contrôle du tiers (la validation de l'application de l'hôte reste la voie normale) ; deviner un groupe de révocation.

## Conception

### Ce que l'hôte déclare

`registerConnectors(definitions, { onOpening, orgApplications })`, contrôlé au démarrage (`server/connectors/opening-declaration.ts`) :

- `onOpening` : les connecteurs « sur ouverture ». Sans ouverture, ils n'existent pas pour une organisation.
- `orgApplications` : une famille par tiers (`{ google: { label, connectors, domainClaim, revocationGroup } }`). `revocationGroup(clientId)` calcule, depuis l'identifiant du client, ce que le tiers révoque d'un coup (chez Google, le projet), ou rend `null` si l'identifiant n'a pas la forme attendue. `domainClaim` nomme le champ du jeton d'identité qui porte le domaine (`hd` chez Google).

Chaque connecteur d'une famille a un seul accès `oauth2_user`, déclare `revoke`, et partage avec les autres ses adresses de jeton, de consentement et de révocation. Le calcul du groupe doit rendre, pour le client de l'hôte, le groupe que l'hôte déclare. Un hôte qui ne déclare rien ne lit rien de plus : ses requêtes sont celles d'avant.

### L'ouverture

- Une ligne de `connector_openings` par organisation et par connecteur : l'application par laquelle on s'y connecte (`host` ou `org`), et les domaines des personnes de l'organisation (exigés avec `org`, vingt au plus).
- **Sans ligne**, un connecteur « sur ouverture » n'existe par aucune porte : ni `context`, `find`, `read`, `call`, ni l'écran, ni l'API, ni la page de connexion, ni son logo, ni une tâche de fond. Son refus est celui d'un nom inconnu. La règle est à un seul endroit (`openings.ts` : `openedScope`, `openedFunctions`, `hiddenAmong`).
- Une ligne peut aussi viser un connecteur ouvert à tous : elle dit alors seulement par quelle application l'organisation s'y connecte. Sans ligne, celle de l'hôte.
- **Écrite par l'équipe plateforme seule** (`admin_connector` : `openings`, `open_connector`, `close_connector`, en deux temps, inscrits au journal d'administration). La base le garantit : la policy d'écriture exige `is_staff()` et un accès en cours. Un administrateur d'organisation peut bloquer ce qui est ouvert, jamais ouvrir.
- **Refermer** arrête les appels et les connexions dès la requête suivante. Les comptes et leurs jetons restent, une réouverture les rend. Déconnecter reste possible. Le premier temps donne le nombre de comptes et d'autorisations vivantes, et propose de les retirer chez le tiers (`revoke`) : une fois refermé, chaque compte est révoqué comme à une déconnexion, vidé si le tiers confirme ou si un autre compte garde l'autorisation, laissé avec ses jetons sinon ; le geste se relance. D'un connecteur ouvert à tous, seuls les comptes de l'application de l'organisation sont concernés.
- **Un connecteur dont les comptes sont fermés à l'équipe plateforme** ([accès de l'équipe](acces-de-l-equipe-plateforme.md) § Les connecteurs fermés) se referme sans `revoke`, refusé par le service et par la base (`forbidden`, `closed_to_platform_team`), sauf dans une organisation de l'équipe. Le nombre de comptes reste dit. Une fois refermé, chaque personne déconnecte encore son compte ou retire son autorisation, et un administrateur de l'organisation supprime encore ceux des membres partis.
- **Ce que refermer ne fait pas**, à dire au client : refermer un connecteur ne retire pas les autorisations chez Google ; les jetons restent chiffrés chez oto jusqu'à ce que chacun déconnecte son compte. En urgence, l'administrateur Google du client peut bloquer l'application depuis sa propre console d'administration ([aide de Google](https://knowledge.workspace.google.com/admin/apps/control-which-third-party-and-internal-apps-access-google-workspace-data)).
- **Les noms** : la notice d'un export ne nomme, parmi les connecteurs à compte hébergé, que ceux qui sont ouverts à l'organisation ; le journal d'un appel refusé écrit `[unknown]` pour la fonction d'un connecteur qui ne l'est pas. La liste des envois déjà faits reste due à leur personne.

### L'application

- **Une par organisation et par tiers** (`org_oauth_applications`), pour tous les connecteurs de la famille.
- Un administrateur de l'organisation, hors de l'équipe plateforme sauf dans une organisation à elle, la saisit et la retire (`setOrgOauthApplication`, `removeOrgOauthApplication` ; `may_open_provider`, la règle de l'ouverture d'un connecteur à prestataire, que les policies exigent aussi) : identifiant et secret ensemble, avec les adresses qu'il a lues (`bound_to`). Si une version de la description change ces adresses, l'application est « à ressaisir » : le secret ne suit jamais une adresse que personne n'a relue.
- Le groupe de révocation n'est jamais saisi. Un identifiant qui n'a pas la forme du tiers est refusé, un identifiant du projet de l'hôte aussi : l'identifiant d'un client est public, et les deux groupes se confondraient.
- Le secret seul se remplace à tout moment. Un autre client, ou le retrait, est refusé tant qu'un compte ou une autorisation à révoquer en dépend ; le refus donne leur nombre, sans les nommer. Un verrou partagé avec le rangement des comptes tient ce nombre juste.

### L'écran

L'écran Connecteurs porte, pour un administrateur, un îlot par tiers : l'état (à enregistrer, à ressaisir, enregistrée), les connecteurs concernés, les hôtes où part le secret, l'adresse de retour à copier, puis la saisie (`POST` et `DELETE admin/oauth-applications/<tiers>`). Chez un tiers où chaque organisation a son hôte, l'adresse de connexion se saisit avec l'identifiant et le secret. Un refus parce que des comptes en dépendent dit leur nombre et quoi faire. Un membre ne lit ni l'îlot ni l'adresse de retour ; au refus de sa connexion, il lit les administrateurs à qui demander. La forme de l'îlot et de la saisie est celle de l'application d'un connecteur privé (`ilot-d-application.tsx`). La même saisie se fait dans la fiche d'« Ajouter un connecteur » d'un de ces outils quand l'application manque ou est à ressaisir (`application-dans-la-fiche.tsx`) ; un membre n'y voit que « Connecter mon compte », refusé au départ comme ci-dessus. Un connecteur ouvert par cette application est proposé dans « Ajouter un connecteur » même si l'hôte n'en fournit pas la sienne.

### L'adresse de connexion

Chez certains tiers, chaque organisation a son propre hôte (Salesforce : son My Domain). L'adresse de connexion appartient alors à l'application, pas au compte : un administrateur la saisit avec l'identifiant et le secret (`address`). Une seule par organisation : sa production ou un bac à sable, pas les deux. L'agent ne la donne ni ne la voit.

- **Ce que dit la description** : un seul réglage, `url`, dont `host` est le motif de l'hôte entier ; les adresses d'autorisation, de jeton, d'identité et de révocation commencent toutes par lui, et `baseUrl` par lui ou par le champ de `fromToken`. L'identité dit `subject` et `organization`. Toute autre forme est refusée à la déclaration (`consent-address.ts`).
- **Ce que l'hôte déclare** : le connecteur est « sur ouverture » et dans une famille, sans application de l'hôte pour lui, sans `domainClaim` ni `revocationGroup`, que le paquet calcule (le client et l'adresse). Il s'ouvre avec `org` seulement, ses domaines exigés : la règle de prêt est la même.
- **Les adresses admises** : `https://` et un hôte en ASCII minuscule que le motif satisfait en entier ; ni identifiants, ni port, ni chemin, ni query, ni fragment (`setting-host.ts`). Pour Salesforce, `<nom>.my.salesforce.com` ou `<nom>.<partition>.my.salesforce.com`, la partition parmi `sandbox`, `develop`, `scratch`, `demo`, `patch`, `free` et `trailblaze` ; ni `login.salesforce.com` ni `test.salesforce.com`. La base tient la même règle par une contrainte : un autre tiers demande une migration. Un refus nomme la règle, jamais la valeur reçue.
- **Un seul hôte** : l'autorisation, le code, le secret, les jetons, l'identité, la révocation et les appels vont à l'adresse de l'application, relue avec son secret, par le transport gardé, sans suivre de redirection.
- **L'adresse rendue avec un jeton** (`instance_url`) doit être le même hôte entier, une barre oblique finale près, à l'échange du code et à chaque renouvellement. Elle se compare, elle ne se suit pas. Une autre, ou aucune : à la connexion, rien n'est rangé (`forbidden`, `provider_host`) ; au renouvellement, l'appel s'arrête sans envoyer le jeton, et le compte passe « à reconnecter ».
- **L'organisation du tiers** (`organization_id`) est retenue sur l'application au premier compte rangé (`provider-organization.ts`). Ensuite, un compte d'une autre, ou qui n'en dit aucune, est refusé (`forbidden`, `provider_organization`). Elle s'efface avec l'application, ou quand son adresse change.
- **Le secret ne suit pas l'adresse** : `bound_to` la porte. La changer demande de ressaisir l'identifiant et le secret, et se refuse tant qu'un compte ou une autorisation à révoquer en dépend (`application_in_use`), comme un changement de client. Le départ d'une connexion la retient ; changée au retour, rien ne part (`application_changed`). La liaison gardée se compare à un seul endroit (`org-application-binding.ts`).
- **Une connexion refusée** laisse une autorisation chez le tiers : le refus et l'écran disent qu'elle peut y rester active, et que la personne la retire dans les réglages de son compte. Salesforce ne documente pas d'adresse fixe de cette page : la description n'en donne pas.

### Un tiers à régions

Chez d'autres tiers (Zoho), l'hôte dépend de la région du compte, et l'API n'est pas à l'hôte de connexion. L'administrateur choisit alors une région avec l'identifiant et le secret ; elle se garde dans `address`, et suit les mêmes règles que l'adresse de connexion, sauf ce qui suit (`login-region.ts`).

- **Une liste fermée** : le seul réglage est un `choice` sans défaut. La description donne une adresse par région à l'autorisation, au jeton, à la révocation, à l'identité et à l'API (`authorizeUrls`, `tokenUrls`, `revoke.urls`, `identity.urls`, `baseUrls`). Aucun hôte ne se saisit, aucun ne vient d'une réponse : `fromToken` est refusé, une adresse rendue avec un jeton n'est ni lue ni suivie.
- **Le secret, le code et le jeton de rafraîchissement** vont à un seul hôte par région : les trois premières adresses le partagent, sinon la déclaration est refusée. Le jeton d'accès va aussi à l'identité et à l'API. `bound_to` porte toutes ces adresses : si l'une change dans la description, l'application est à ressaisir.
- **La base** tient la liste exacte des régions de chaque tiers ; une de plus demande une migration. Le code refuse en plus, à l'écriture et à chaque lecture, la valeur d'un autre tiers.
- **L'organisation du tiers** se lit dans l'identité, ou à sa propre adresse (`identity.organization` : `urls`, `path`, `more`), un `GET` de plus avec le jeton neuf. Le chemin traverse les listes. Un identifiant est un texte, ou un entier que JSON rend sans perte ; un seul illisible, ou une page de plus annoncée, et aucune organisation n'est lue.
- **Une seule organisation par compte**, la même pour tous. Un compte de plusieurs est refusé (`provider_organizations`), sauf si chaque appel porte celle déjà retenue (`organizationHeader`).
- **`organizationHeader`** : l'en-tête où chaque appel porte l'organisation retenue, lue avec l'application. L'assistant ne la donne ni ne la choisit ; aucune fonction ne pose un en-tête de ce nom ; sans organisation retenue, rien ne part.
- **Les droits** se joignent par `scopeSeparator`. Si le tiers dit en avoir accordé moins que demandé, rien n'est rangé (`granted_scopes`).
- **Oublier l'organisation retenue** : un administrateur la lit sur l'îlot et peut l'effacer sans ressaisir le secret. Les comptes déjà rangés passent à reconnecter dans la même transaction (`forget_provider_organization`).
- **L'organisation du compte** : un compte garde celle sous laquelle il a été rangé (`accounts.provider_org_id`). Chaque appel et chaque renouvellement exigent que l'application tienne la même, relue sous le verrou ; sinon rien ne part, et le compte se reconnecte. Cela vaut pour toute application à adresse de connexion.
- **Droits** : si le tiers ne dit pas lesquels il accorde, ceux que garde le compte sont ceux demandés, pas ceux constatés.
- **Après la restauration d'une sauvegarde**, un administrateur revérifie l'organisation retenue : l'oubli n'est pas dans la liste des effacements à refaire.

### Connecter, appeler, déconnecter

- **Départ** : l'ouverture dit quelle application sert. `org` sans application prête : `not_enabled` (`application_missing`, `application_stale`), les administrateurs nommés. **Jamais de repli sur celle de l'hôte.**
- **Retour** : la demande a retenu l'application et le client du départ. Une différence arrête tout avant l'envoi du code (`application_changed`) ; elle se relit dans la transaction qui range le compte.
- **Domaine** : le champ `domainClaim` du jeton d'identité rendu par le point de jeton, émis pour ce client, comparé entier aux domaines de l'ouverture, jamais à une valeur de l'adresse de retour. Absent ou étranger : `forbidden` (`domain`), rien n'est rangé. Le jeton reçu n'est ni gardé ni révoqué : le révoquer pourrait couper une autorisation que la personne tient ailleurs dans le même projet. Le refus dit donc que l'autorisation peut rester active chez le tiers, et la page où la retirer (`manageUrl`).
- **Appel et renouvellement** : par l'application du compte (`accounts.application_id`), relue sous le verrou des échanges, quoi que dise l'ouverture. Un jeton ne se renouvelle qu'avec le client qui l'a obtenu.
- **Choix des fichiers** : le sélecteur de l'hôte est configuré pour son application. Un compte connecté par celle de l'organisation n'en a pas (`not_enabled`, `organisation_application`), jamais celui de l'hôte à sa place.
- **Déconnexion** : inchangée, par la même application. L'empreinte comprend le groupe de révocation : deux projets donnent deux empreintes.

### Passer d'une application à l'autre

L'équipe plateforme change l'ouverture ; rien ne bouge pour les comptes. Chacun se reconnecte quand il veut, sur le même compte : partages, procédures et historique restent. À cette reconnexion (`server/connectors/pending-revocations.ts`), sous les verrous des deux autorisations, pris dans un ordre fixe :

- **Même empreinte : aucune révocation, jamais.** Le tiers couperait la nouvelle autorisation avec l'ancienne.
- **Empreinte différente, et ce compte était le dernier à tenir l'ancienne** : elle s'inscrit dans `pending_revocations` avec son jeton chiffré et son application, dans la transaction qui range les nouveaux jetons, puis elle est demandée au tiers aussitôt. Confirmée, l'inscription disparaît.
- **Sans réponse favorable**, l'exécutant des travaux la redemande (`runJobs`, deux par passage) : cinq minutes d'attente, doublées à chaque essai, douze heures au plus. Un compte revenu entre-temps à cette autorisation la retire de la file sans rien demander.
- **Après sept jours**, le jeton s'efface, l'échec s'inscrit au journal de la personne, et `unrevokedAuthorizations` lui dit chez qui et où la retirer elle-même, pendant 90 jours.
- **Tant qu'elle attend, elle compte comme un compte** : pour changer ou retirer l'application, pour savoir si un autre compte est le dernier, et pour la suppression d'une organisation ou d'une personne, qui la révoque avant d'effacer et s'arrête si le tiers ne confirme pas.

Une reconnexion où ni l'ancienne ni la nouvelle application n'est celle d'une organisation se passe comme avant.

### À qui sert un compte

Le tiers réserve ces applications à l'usage de l'organisation, et un compte se prête. Un compte connecté par l'application de l'organisation ne sert qu'à son titulaire et aux personnes dont l'adresse vérifiée est dans les domaines de l'ouverture.

- **À chaque usage**, à l'endroit unique où un compte s'ouvre pour un appel (`liveCredential`), sur l'adresse de la session de la personne au nom de qui l'appel part : outil, écran, API, procédure, tâche de fond (`forbidden`, `outside_domains`).
- **Au moment du prêt** à une personne (`requireLoanDomain`), sur l'adresse copiée à sa dernière connexion (`members.email`). Un prêt à une équipe ou à toute l'organisation s'enregistre : chaque usage le juge.
- Adresse absente, ou connecteur sans ouverture : hors domaine. Un compte connecté par l'application de l'hôte garde les règles de prêt ordinaires.

### Ce que dure une connexion Google

Lu le 28/12/2026 dans la documentation de Google (OAuth 2.0 ; aide de Google Cloud).

- Une application « externe » en mode test perd ses connexions au bout de sept jours. Google dit que le mode test ne s'applique pas à une application « interne » ; il n'écrit pas en toutes lettres que les sept jours non plus.
- Une connexion tombe aussi après six mois sans usage, ou au-delà de 100 jetons par compte Google et par client.
- Avec des droits Gmail, elle tombe quand la personne change son mot de passe : le compte passe « à reconnecter ».
- Un administrateur Workspace peut restreindre un service, et bloquer ainsi la connexion.

## Décisions et alternatives écartées

- **Fermé par défaut, ouvert par la plateforme** : écartée, l'ouverture par l'administrateur de l'organisation. Il choisirait lui-même les domaines que le tiers nous demande de garantir.
- **Une application par tiers** : écartée, une par connecteur. Plusieurs copies du même secret pourraient se contredire, et le tiers révoque le projet d'un coup.
- **Le compte retient son application** : écartée, celle que dit l'ouverture aujourd'hui. Changer l'ouverture casserait tous les comptes.
- **L'adresse de connexion sur l'application** : écartée, une adresse par compte. Le secret est à l'organisation, l'adresse où il part aussi.
- **L'absence de `instance_url` au renouvellement refusée** : le tiers la documente dans chaque réponse de renouvellement, sans la dire facultative. Écartée, la tolérance : l'hôte ne serait plus vérifié.
- **Clés étrangères sur (`org_id`, `id`), sans cascade** : la base refuse de lier un compte à l'application d'une autre organisation, et de retirer une application dont un compte dépend. Une demande de consentement, qui vaut dix minutes et ne tient rien, part avec l'application.
- **L'ancienne autorisation inscrite avant d'être demandée** : écartée, la demande au tiers dans la transaction du retour. Une panne y perdrait soit la connexion neuve, soit le moyen de révoquer l'ancienne.
- **Le domaine de la personne jugé à l'usage** : écarté, le seul contrôle au prêt. Un prêt fait avant, ou à toute l'organisation, passerait.

## Sécurité et confidentialité

- Le secret est chiffré par le coffre, lié à la ligne de l'application, lu par le rôle du serveur seul, à chaque usage. Il n'est dans aucune réponse, aucun refus, aucun journal, aucun log ; pas plus que le client, l'empreinte ou le domaine lu dans un jeton. Un membre lit l'état de l'application, un administrateur lit aussi l'identifiant du client.
- Le jeton d'identité vient du point de jeton, en direct et en TLS : sa signature ne se vérifie pas (OpenID Connect Core, § 3.1.3.7), son destinataire (`aud`) si.
- **L'adresse « vérifiée »** est le champ `email` de la session. Le port OIDC exige `email_verified` ; avec Supabase, elle vaut ce que vaut le réglage « Confirm email » du projet de l'hôte. Une tâche de fond porte l'adresse de sa mise en file, au plus un jour (le ménage conclut un travail resté 24 heures en file), une copie tenue à la connexion peut dater de la dernière. L'outillage d'opérateur (transfert, démonstration) écrit cette copie hors d'une session.

## Écart avec le code

- L'équipe plateforme, administratrice d'une organisation cliente, voit la saisie : le service la refuse à l'enregistrement, l'écran ne la masque pas.
- Prévenir la personne d'une révocation abandonnée demande l'écran : le service et la ligne de journal existent, rien ne l'affiche.
- Un hôte qui a son propre écran y dit lui-même qu'une adresse vaut pour toute l'organisation : `orgOauthApplications` en rend le libellé, le motif et la valeur (`login`).
- Le nouvel essai passe par `runJobs`. Un hôte qui ne l'appelle pas (`backgroundRunner`) fait le premier essai, à la reconnexion, et aucun autre : l'autorisation reste inscrite, et retient l'application.

## Revenir à une version antérieure

La version d'avant ne connaît pas l'application d'une organisation : elle renouvellerait un compte connecté par elle avec celle de l'hôte, et le mettrait en erreur. Avant de la remettre en service, dans chaque organisation ouverte : refermer et révoquer (`close_connector`, `revoke`), ou, pour un connecteur fermé à l'équipe plateforme, refermer et demander à chaque personne de déconnecter son compte, jusqu'à ce qu'il ne reste ni compte connecté ainsi ni autorisation à révoquer.

## Questions ouvertes

- Un jeton de rafraîchissement renouvelé chez le tiers pendant la reconnexion même peut laisser en file un jeton déjà mort : la révocation échoue alors sept jours, puis la personne est renvoyée à la page du tiers.
- Le nom que l'organisation a donné à son application chez le tiers n'est pas connu : la réponse d'une déconnexion ne le dit pas.

## Historique

- 2026-12-28 : première rédaction, avec l'ouverture, l'application d'une organisation et la règle de prêt (migration `20261231133000`).
- 2026-12-28 : une reconnexion par une autre application révoque l'ancienne autorisation, aussitôt ou plus tard ; refermer un connecteur peut révoquer ses comptes.
- 2026-12-30 : pas de révocation par l'équipe plateforme pour un connecteur qui lui est fermé ; pas de sélecteur de fichiers pour un compte de l'application de l'organisation ; l'application saisie par un administrateur hors de l'équipe plateforme.
- 2026-12-31 : la saisie à l'écran Connecteurs.
- 2026-12-31 : l'adresse de connexion saisie avec l'application, chez un tiers où chaque organisation a son hôte (migration `20261231133000`).
- 2027-01-01 : un connecteur ouvert par l'application de l'organisation est proposé à l'ajout sans application de l'hôte.
