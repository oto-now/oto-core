# Second facteur exigé par une organisation

- **Statut** : proposé
- **Dernière révision** : 2026-12-28

## Résumé

Une organisation peut exiger un second facteur de toute personne qui y entre. L'émetteur d'identité le prouve par un claim de
son jeton, que l'hôte nomme ; le paquet refuse l'entrée sans cette preuve, à un seul endroit, pour toutes les portes et tous
les rôles. Éteint par défaut.

## Contexte

Le second facteur se règle chez l'émetteur, par personne. Une même personne peut appartenir à plusieurs organisations, dont
une seule l'exige : l'émetteur ne peut donc pas en décider. Un assistant garde sa connexion des semaines et passe par une
autre porte que l'écran : un contrôle posé dans les écrans de l'hôte ne le verrait pas.

## Objectifs et non-objectifs

- Une exigence par organisation, qui vaut à la requête suivante pour les sessions et les assistants déjà ouverts.
- Une porte neuve, ou un hôte qui n'apporte pas la preuve, est refusée : jamais ouverte par oubli.
- Un refus qu'une personne et un assistant comprennent.
- Hors de ce document : activer un second facteur, prouver sa fraîcheur, prévenir les membres, l'écran du réglage. C'est à l'hôte.

## Conception

### La preuve

`PLATFORM_OIDC_SECOND_FACTOR_CLAIM`, facultative, nomme un claim booléen du jeton d'accès. `true` exactement vaut preuve ; ni
`"true"`, ni 1, ni une valeur absente. L'hôte garantit que l'émetteur seul l'écrit, et seulement si la connexion a vérifié un
second facteur du compte. Un hôte qui construit lui-même son appelant pose `Caller.secondFactor`. Sans variable, rien n'est
prouvé : une organisation qui exige un second facteur n'admet alors personne, et aucune ne peut l'allumer.

La preuve ne va jamais dans les claims que lit la base. Elle vit dans `PlatformDb.secondFactor` :

| valeur | sens |
| --- | --- |
| `proven` | le jeton vérifié le prouve |
| `admitted` | la personne est déjà entrée, et le serveur finit son geste sans son jeton |
| absente | rien n'est prouvé |

### Le contrôle

`identityInOrg` (`server/identity.ts`), par où passe toute porte, refuse avec `forbidden` et `reason: "second_factor"`.

- Après l'appartenance : qui n'est pas membre reçoit `not_member` et n'apprend pas l'exigence.
- Après une invitation, qui reste acceptée : la personne est membre, et n'entre pas encore.
- Pour tous les rôles, et pour l'équipe plateforme entrée par un accès.
- Sans requête de plus : l'exigence se lit avec les autres faits de la personne.

| porte | sans la preuve |
| --- | --- |
| API, fichiers, logos, formulaire de dépôt | 403, `reason: "second_factor"` |
| MCP | chaque outil répond le refus en texte, et rien ne dit de l'organisation que son nom ; jamais 401, qui relancerait l'autorisation en boucle |
| MCP admin | chaque opération qui vise l'organisation est refusée |
| Listes de l'équipe plateforme : supervision, `admin_org list`, `admin_context` | l'organisation est nommée, avec la façon dont la personne y agit ; tout le reste est tu, chiffres compris (`withheld`) |
| Journal d'administration de toutes les organisations | ses lignes sont laissées de côté, et la page le dit |
| Lien public, dépôt par lien | servis : le premier est ouvert à dessein, le ticket du second est né d'une entrée déjà jugée |

`admitted` n'est posé que par l'exécutant des travaux en tâche de fond et par le dépôt par lien. Un essai fige cette liste. Un travail
finit un jour au plus après sa demande, même repris plusieurs fois ; un essai échoue si un autre chemin le relance, le répète ou le
rajeunit.

### L'équipe plateforme

`PLATFORM_STAFF_SECOND_FACTOR=1` l'exige de toute personne de l'équipe plateforme, où qu'elle entre : une organisation dont elle est
membre ou qu'un accès lui ouvre, le MCP admin (403 et une phrase, jamais 401), l'état de la cellule. Trois lectures jugent l'équipe, et
trois seulement : `identityInOrg`, `requireStaff`, `cellStatus` ; un essai fige cette liste.

- **Refusée partout, et non ramenée à un membre ordinaire** : son rôle porte aussi des interdits, qui tomberaient avec lui.
- Un réglage de l'instance, et non une donnée : un administrateur ne peut pas le lever depuis l'application, et l'exploitant le lève sans se
  connecter si plus personne n'entre.
- Éteint par défaut. `checkStaffSecondFactor`, que l'hôte appelle à son démarrage, refuse toute valeur autre que « 1 », et le réglage sans
  le claim de l'émetteur : toute l'équipe serait dehors. Sans cet appel, une valeur inconnue l'allume.
- Une personne s'inscrit avant d'entrer dans l'équipe, et de nouveau après une remise à zéro.

### Le réglage

`setSecondFactor` demande un administrateur **membre** de l'organisation, entré lui-même avec un second facteur : sinon il
s'enfermerait dehors. Une personne de l'équipe plateforme, présente ou passée, ne le change pas chez un client. La fonction SQL
est réservée au rôle du serveur, qui seul a lu la preuve. Le changement et sa ligne au journal (`second factor required`,
`second factor lifted`) s'écrivent ensemble ou pas du tout. `readSecondFactor` rend l'état et l'historique encore au journal.

## Décisions et alternatives écartées

- **Contrôle dans chaque porte de l'hôte** : écarté. Une porte oubliée resterait ouverte, et le MCP est servi par le paquet.
- **Contrôle dans la base (RLS)** : écarté. La base ne vérifie pas le jeton ; elle croirait un claim que le serveur lui recopie.
- **Lire `amr` ou `acr`** : écarté. Leur sens varie d'un émetteur à l'autre, et peut confondre un code reçu par email avec un
  second facteur.
- **Une capacité de l'hôte (`settings`)** : écartée. Le réglage appartient aux administrateurs de l'organisation, avec sa trace.
- **Une colonne pour qui a posé l'exigence** : écartée. Le journal le dit déjà.

## Sécurité et confidentialité

- L'exigence protège du mot de passe ou de la boîte email volés d'une personne qui a **déjà** un second facteur. À qui n'en a pas, un voleur
  peut en inscrire un à lui, et entrer : à l'hôte de prévenir la personne de chaque facteur ajouté. Elle ne protège pas non plus une
  session ou un assistant déjà volés, dont le jeton porte la preuve.
- Elle ne demande pas un code à chaque visite : la preuve suit la connexion, jusqu'à sa fin.
- Un accès de base directe la contourne, comme tous les droits du paquet jugés par le serveur.
- L'export d'une organisation n'emporte pas l'exigence, et le dit.
- Un retour au paquet précédent, même sur une seule instance, rouvre les organisations qui l'exigent. Avant : les relever
  (`platform.second_factor_orgs`) et prévenir leurs administrateurs ; ne pas dérouler le retour de la migration, qui les oublierait. De
  retour sur ce paquet partout, l'exigence s'applique de nouveau seule.
- Une sauvegarde restaurée oublie l'exigence posée depuis : `erasures replay` nomme l'organisation, et le geste à faire avant de
  rouvrir ([base et portabilité](base-et-portabilite.md), § Effacements gardés hors de la base).
- Sans le claim, plus personne n'entre dans une organisation qui l'exige : fermé, jamais ouvert.
- Le seul administrateur qui perd son second facteur le retrouve chez l'émetteur, jamais en levant l'exigence.

## Écart avec le code

Aucun dans le paquet. L'application de ce dépôt n'a pas d'écran pour ce réglage.

## Questions ouvertes

Aucune.

## Historique

- 2026-12-28 : première version, proposée.
