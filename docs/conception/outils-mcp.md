# Outils MCP

- **Statut** : validé avec JB le 23/09/2026
- **Dernière révision** : 2026-12-10 (ADR-009 § 3 révisé au statut proposé le 2026-10-02, en attente de la mesure du banc)

## Résumé

Un assistant voit six outils figés, préfixés par l'organisation de l'adresse : `context`, `find`, `read`, `call`, `write`, `feedback`. Chaque appel exige le code `ctx` que rend `context`, passe par une porte sans état qui vérifie le jeton, borne et journalise, et reçoit le même texte en clair et en structuré.
Tout le reste (tableaux, journal, contrats, fonctions métier) passe par `call` et `read` : c'est du contenu, pas de la surface.

## Contexte

Le banc MCP a mesuré que les hosts figent la liste d'outils, ne montrent presque rien des métadonnées (notice jamais lue sur claude.ai, coupée à 2 048 caractères sur Claude Code, descriptions lues à la première phrase), n'appliquent une mise à jour qu'après un geste de l'utilisateur, et que leur routage se dégrade avec le nombre d'outils. Un seul levier marche partout, 9 fois sur 9 : un champ obligatoire dont la valeur vient d'un de nos outils. Claude Code ne lit que `structuredContent` quand il existe ; claude.ai et ChatGPT lisent le texte. La maquette des six outils a confirmé le contrat : `context` premier appel 39 fois sur 39, rafraîchissement sans geste 3 fois sur 3, deux organisations branchées côte à côte sur les trois hosts sans confusion.

Le banc a aussi mesuré qu'aucune affinité réseau n'est possible (claude.ai et ChatGPT changent d'adresse à chaque requête), que `notifications/tools/list_changed` n'est relue que par Claude Code, et que le code `ctx` en base porte tout ce qu'une session porterait.

## Objectifs et non-objectifs

- Aucun geste demandé dans Claude ou ChatGPT pour une procédure, un connecteur ou une règle.
- Un routage qui ne dépend plus du nombre d'outils ; un contexte relu à chaque conversation ([contexte servi](contexte-servi.md)).
- Une porte simple, sans état, qui passe à zéro instance.
- Un résultat rendu dans la conversation (tableau, fiche, page, vue d'un ERP) quand l'hôte l'allume, sans outil de plus.
- Hors objectif : un outil par famille d'objets ; un widget par vue ou par outil ; toute notification du serveur vers le client.

## Conception

### Les six outils, gelés (ADR-002 § 1, § 6)

- Six outils : `context`, `find`, `read`, `call`, `write`, `feedback`. La seule évolution permise est d'en **ajouter** un ; jamais renommer, retirer, rendre un champ obligatoire ni changer le sens d'un champ ; un champ nouveau est facultatif avec défaut ; une description ne change que pour s'allonger d'un domaine. Ce qui serait un changement cassant devient une procédure ou une fonction, donc du contenu.
- D8 : le contrat MCP des six outils (noms, titres, descriptions, schémas) part tel qu'écrit, sans relecture préalable ; il ne change plus que par ajout (ADR-002), et un test le fige.
- H22 : les schémas d'entrée des six outils sont figés et ne changent que par ajout (ADR-002) ; chaque champ porte `.describe()` avec un exemple ; `team` et `account` de `call` sont facultatifs, comme `arguments`, `team` et `account` de `read`.
- Pas d'outil par famille d'objets (ADR-002 § 6) : tableaux, journal et contrats passent par `call` et `read`.
- Les commentaires d'un contenu ne changent rien à la surface : six fonctions de `call` (`comment.list`, `comment.add`, `comment.edit`, `comment.delete`, `comment.resolve`, `comment.mark_read`), les fils ouverts servis par `read` après le corps d'une page, et une marque de `context` ([commentaires](commentaires.md)).
- Les membres et les équipes d'une organisation non plus : `member.list`, `member.add`, `member.set_teams`, `member.remove` et `team.create`, derrière `call`, pour un hôte qui sert de client MCP sous le jeton de la personne qui agit. Les droits sont ceux de l'écran Équipes ; une personne se désigne par son email ; une personne en attente est une invitation sans email ([identité et connexion](identite-et-connexion.md)). Les droits d'un dossier par équipe passent par `node.share`, sans fonction de plus. `team.from_folder` transforme un dossier de Tout le monde en équipe sur place, pour l'administrateur : à part de `team.create`, qui ne demande aucun accord, elle est `sensitive` et son récapitulatif dit qui gagne ou perd l'accès ([nœuds et arbre](noeuds-et-arbre.md)).
- Le connecteur admin (`/api/mcp-admin`) n'est pas soumis au gel ([administration et cellule](administration-et-cellule.md)).

### Lire et engager : la paire `<connecteur>` / `<connecteur>_act`

- Chaque connecteur à effet se partage en deux : `<connecteur>` pour lire et simuler, brouillon compris, et `<connecteur>_act` pour tout ce qui engage ou détruit (envoi, corbeille, archive, déplacement). Le découpage couvre l'écriture et la destruction, pas seulement les fonctions `sensitive`, et reprend celui d'oto 1.
- `read` exécute la pure lecture, `call` tout le reste (paragraphe suivant). `find` et `read` servent une fonction qui engage sous le nom `<connecteur>_act.<fonction>`, une fonction qui lit ou simule sous `<connecteur>.<fonction>`. Une seule description, un seul compte, une seule activation ; ce qu'une personne peut engager se règle par les droits du compte, par classe ([droits d'accès](droits-d-acces.md)). Le rangement d'une fonction est un champ `act` de sa description, déduit de sa classe ([format de description](https://github.com/otomata-tech/connectors/blob/main/docs/conception/format-de-description.md)). Les fonctions sensibles gardent leurs deux temps (`confirm`).
- Servi depuis le 17/10 pour les connecteurs décrits : la déclaration (`registerConnectors`) range sous `<connecteur>_act.<fonction>` chaque fonction dont `act` est vrai, son connecteur inchangé (activation, compte, journal). `find`, `read` et `call` ne la connaissent que sous ce nom, et le journal l'écrit ; sous le nom simple, `call` rend `not_found` qui donne le nom servi, sans rien lancer. Un connecteur dont le nom finit par `_act`, ou dont l'espace `<connecteur>_act` est déjà servi par une autre source, est refusé à la déclaration.
- **`read` exécute une fonction de pure lecture** (25/11/2026, critère revu le 10/12/2026) : `read {path: "<connecteur>.<fonction>", arguments: {…}}` l'exécute ; sans `arguments`, `read` rend son contrat, comme avant. Est de pure lecture une fonction de classe `read`, servie hors de l'espace `<connecteur>_act`, et, selon son origine (`runsByRead`) :
  - d'un connecteur décrit, seulement si sa description la marque `free_read: true` (`ConnectorFunctionDefinition.freeRead`, règle 28 de la fabrique : gratuite chez le tiers et sans effet, en `GET`, sans `cost`, `background` ni `async`). Une classe `read` sans `cost` ne le prouve pas : une recherche en POST peut créer un rapport chez le tiers, un champ facultatif consommer des crédits. Tant qu'aucune description ne porte la marque, `read` n'exécute aucune fonction de connecteur ; `registerConnectors` refuse une marque posée sur autre chose ;
  - du paquet, seulement si elle est dans la liste fermée `NATIVE_READ_RUNS` (`table.rows`, `table.schema`, `table.aggregate`, `node.describe`, `node.tree`, `node.check`, `node.count`, `node.access`, `team.shares`, `member.list`, `comment.list`, `citation.cited_by`, `connector.connect`, `private_api.read`) ; hors de la liste, de classe `read` pourtant, `node.export_tree` (écrit un fichier et rend une adresse signée sur tout un sous-arbre) et `job.read` (fait le ménage des travaux de l'auteur) ; une native ajoutée n'y entre que nommée ;
  - de l'hôte (ERP, API d'hôte), sa classe suffit : le profil de l'API d'un hôte impose déjà « `read` ⇔ `GET` ».
- Un compte prêté par un collègue (partagé à la personne, nommé par `account`) est admis par `read` comme son propre compte (décision de JB du 27/11/2026) : une lecture gratuite et sans effet reste une lecture, et le partage du compte en règle déjà l'usage ([droits d'accès](droits-d-acces.md) § Partage d'un compte de connecteur).
  - L'exécution passe par `runCall`, le chemin de `call`, avec tous ses contrôles : activation, équipe, compte, secret (`liveCredential`), pseudonymisation, arguments contrôlés, journal avec la fonction en cible, arguments `personal` retirés, tâche de fond. `team` et `account` sont facultatifs, comme sur `call`, pour qu'une lecture choisisse son compte. Il n'y a pas de second chemin d'exécution.
  - Toute autre fonction appelée par `read` avec `arguments` est refusée avant tout contrôle, sans rien lancer, par un refus qui donne la commande `call` à lancer. `team` ou `account` sans `arguments`, ou `arguments` avec un chemin de page ou un champ de lecture d'un nœud (`id`, `file`, `section`…), sont refusés.
  - Un client autorise ainsi `read` (`readOnlyHint: true`) une fois pour toutes sans autoriser un envoi, et garde la demande d'accord sur `call`.

### Préfixe et descriptions (ADR-002 § 3, § 5)

- Le préfixe de l'organisation est dans le nom des outils (`acme_context`…), calculé à chaque requête depuis l'organisation de l'adresse ; descriptions et messages citent le même préfixe. Court, en ASCII, fixé à l'arrivée du client et **jamais changé**.
- La description de `context` finit par une borne (« Call it only for <org>'s work, or when the user's preferences ask for it. Otherwise do not call it. ») : sans borne, un tiers des conversations appelaient les deux `context` de deux organisations branchées ensemble. Elle dit d'appeler `context` d'abord, avec `phrase`, puis de nouveau pour chaque nouvelle demande avec `since_ctx`, qui route la phrase sans tout recharger (2026-10-19 : « once per conversation » faisait croire qu'on ne le rappelait jamais). Elle admet un appel hors travail, celui que la phrase de préférences de l'écran « Brancher » demande une fois par conversation, sans `phrase` (aucune procédure n'est alors routée) : les consignes que la personne tient dans son Contexte s'appliquent ainsi à une demande qui n'est pas du travail. Sans préférence, rien ne change : une demande hors travail ne charge rien.
- Schémas plats (ChatGPT ne montre pas les descriptions imbriquées) : `arguments` de `call` et de `read` est un objet libre décrit par le contrat que sert `read`, validé par le serveur.
- H25 : descriptions en anglais, sous 1 000 caractères, ouvertes par « Requires the ctx code from <p>_context; call it first. » ; celle de `context` nomme les domaines et borne son usage ; celle de `call` cite deux ou trois fonctions actives.
- E03-S01 N6 : `settings.domains` est une chaîne libre en anglais ; un tableau de chaînes est joint par « , » ; absent ou vide, la description de `context` n'a pas de domaines.
- E03-S01 N14 : dans les descriptions, le nom affiché est coupé à 60 caractères et les domaines à 100, pour tenir sous 1 000 caractères.
- E03-S01 N15 : exemples de `call` : la première fonction non sensible, par nom, de deux connecteurs adoptés au plus (une ligne `active` ou un compte ; jamais tout le catalogue ouvert), puis `table.rows` s'il est actif ; trois noms au plus, jamais une fonction de l'ERP.
- E03-S01 N7 : les instructions du serveur MCP tiennent en une phrase qui renvoie à `context` et porte la borne (« for any request about {org}'s work ») : claude.ai ne montre jamais les instructions.
- H23 : annotations `readOnlyHint: true` sur `context`, `find` et `read` ; `destructiveHint: false` sur `feedback` seul ; `openWorldHint: true` sur `call` seul ; `call` et `write` gardent les autres défauts (ADR-002 § 7). `read` garde `openWorldHint: false` même quand il exécute une fonction de connecteur (décision de JB du 27/11/2026) : il ne lit alors que des fonctions marquées gratuites et sans effet, et un client qui verrait le monde ouvert pourrait ne plus proposer « Toujours autoriser », ce qui ôterait à `read` sa raison d'être.

### Le serveur et son transport (ADR-009)

- Transport sans état (ADR-009 § 1) : Streamable HTTP, pas de `Mcp-Session-Id` persisté, pas de Redis, chaque requête reconstruit le serveur (`disableSse: true`). Tout l'état métier est en Postgres ; l'état conversationnel appartient à l'host ; le code `ctx` regroupe les appels.
- Pas de notification du serveur vers le client hors requête, pas d'abonnement aux resources (ADR-009 § 2). Une opération longue tient dans la requête (`maxDuration` sur la route) ; au-delà de 60 s, motif « job + fonction de statut » derrière `call`.
- **ADR-009 § 3, révisé (proposé le 02/10/2026, mesure du banc à reporter)** : texte seul par défaut ; un widget routeur unique quand l'hôte passe `widgets: true` à `handleMcpPost` (story `docs/produit/stories/widgets-dans-la-conversation.md`). Tout résultat reste pleinement utilisable en texte (`mcp-patterns.md` § 5.3 « Dégradation ») :
  - Interrupteur éteint : liste d'outils, capacités et `structuredContent` sont ceux du texte seul, octet pour octet.
  - Allumé : `call` et `read` portent la triple méta du widget (`mcp/widget-meta.ts`), les quatre autres outils non ; le serveur déclare `resources` et sert un seul bundle sous deux adresses, `ui://oto/view.html` (`text/html;profile=mcp-app`) et `ui://oto/view-skybridge.html` (`text/html+skybridge`), en mémoire, sans lecture de fichier.
  - Un résultat porte `structuredContent.view = { kind, theme, call }` : la vue (`table`, `record`, `page`, ou `erp:<nom>` d'une fonction de l'ERP qui déclare `view`), le thème de la personne sinon de l'organisation, et le nom de l'outil `call` que le widget appelle. Les données de la vue sont celles du résultat, sans copie ; seule la vue `page` ajoute les blocs servis, sous `MAX_DATA_CHARS`. Au-delà, ni données ni vue.
  - Le bundle du paquet porte ses vues ; un hôte qui déclare des vues de l'ERP construit un bundle unique (`oto-platform widgets build`) et l'inscrit par `registerWidgetViews`, qui remplace celui du paquet.
  - Le widget appelle `call` par l'host (page suivante d'un tableau, appels d'une vue de l'ERP) sous le `ctx` de la conversation, jamais avec `confirm` ; une suite (`next_actions`) part en message à l'assistant.
- H21 : le serveur installe des handlers bas niveau du SDK, pas `registerTool`, pour que la garde du `ctx` rende son propre message ; les schémas d'entrée sont en `zod/v4` et servis par `z.toJSONSchema`.
- E03-S01 N12 : les schémas que le MCP compose (`mcp/schemas.ts`, `schemas/nodes.ts`, `schemas/ctx.ts`…) s'écrivent en `zod/v4` : un schéma v3 ne s'imbrique pas dans un objet v4, et `z.toJSONSchema` n'existe qu'en v4.
- E03-S01 N10 : aucun module de `mcp/` ne lit l'environnement à l'import : JWKS et émetteur se lisent à la première vérification.
- E03-S01 N16 : le type `ToolOutput` vit dans `server/tool-output.ts` : les services de `server/` n'importent pas `mcp/` ([pile et structure](../reference/pile-et-structure.md)).

### La porte d'un appel

- E03-S01 N1 : adresse inconnue : le jeton est vérifié d'abord (401 sans jeton), puis 404 JSON-RPC `-32001` « No organisation is served at <hôte>. » sous jeton valide ; aucune clé de service ne résout l'organisation avant le jeton. Vérification du jeton et appartenance : [identité et connexion](identite-et-connexion.md).
- Le champ `ctx` est requis sur tous les outils sauf `context` (ADR-002 § 2) ; émission, péremption et refus : [contexte servi](contexte-servi.md). E03-S01 N13 : un `ctx` émis sur une autre organisation de la même personne est refusé comme inconnu (`ctx_missing`), pas comme périmé.
- E03-S01 N11 : les arguments d'un appel sont plafonnés à 1 000 000 caractères (`MAX_ARGS_CHARS`), refusés avant tout traitement.
- E03-S01 N22 : ce que le host envoie est borné à 200 caractères avant le journal ou un message : nom d'outil, nom de prompt, signature `client_name@version`, fonction demandée par `call`.
- H29 : la signature `client_name@version` de l'`initialize` est lue dans le corps de la requête et posée sur `ctx.host` et `journal.host`. E03-S01 N3 : `ctx.host` est la signature du dernier `initialize` journalisé de la même personne au même agent utilisateur (membre : journal de son organisation ; équipe plateforme : `admin_journal`) ; les appels sous ce `ctx` en héritent.
- E03-S01 N21 : `prompts/get` d'un nom inconnu : erreur JSON-RPC -32602 qui porte le message seul, journalisée `not_found: Unknown prompt <nom>.`.
- Quand l'hôte déclare des personnes, la porte charge le dictionnaire de l'organisation avant le service (sa panne refuse l'appel, `internal`, rien n'est servi) et pseudonymise le résultat (texte, données, suite) avant `formatResult`, pour que le plafond de 45 000 caractères se mesure sur ce qui part, puis le message d'un refus ; les prompts aussi, et le MCP admin sous l'organisation de l'opération ([pseudonymisation](pseudonymisation.md) § La porte). Avant le schéma de l'outil, les jetons des arguments se résolvent : chemin de `read` et de `write`, requête de `find`, phrase de `context` ; ceux d'un `call`, dans `runCall`, selon l'origine de la fonction (§ Les jetons dans les arguments).

### Journal de la porte

Une ligne par appel, écrite après la réponse ([journal et retours](journal-et-retours.md), H07).

- E03-S01 N2 : les refus d'un non-membre ne sont pas journalisés : la porte rend son refus sans ligne, le journal n'admettant que les membres de l'organisation.
- E03-S01 N4 : `journal.error` s'écrit `<code>: <message>`, coupé à 500 caractères (`journalError`) aux deux portes, jamais au milieu d'une paire de substitution.
- E03-S01 N5 : toute valeur dont la clé contient `secret`, `token`, `passw`, `authorization`, `apikey` ou `privatekey` (sans casse, sans `-` ni `_`) est masquée ; une clé `key` seule ne l'est pas (clé métier des lignes). E03-S01 N29 : le masquage couvre toute la demande, un niveau par objet ou tableau traversé (`MASK_DEPTH`, `cli/secret-args.mjs`) ; plus bas que soixante-quatre niveaux, l'objet entier est masqué, et le parcours reste borné.
- E03-S01 N19 : jeton sans email : le refus du non-membre ne nomme ni la personne ni son email ; « user <sub> » sert de nom de repli à un membre sans nom ni email (bloc personne, annuaire).
- E03-S01 N31 : aucune chaîne du journal ni aucun nom servi au host ne porte une moitié de paire de substitution : toute coupe passe par `clip`, et ce que le host envoie est rendu bien formé (U+FFFD).

### Résultats et refus (ADR-002 § 4, § 7)

- Tout résultat porte le même contenu dans `content` (texte) et `structuredContent`, les données (ids, lignes) en plus dans le structuré (ADR-002 § 4). H26 : le même texte dans `content[0].text` et `structuredContent.text`, ses données en champs et `next_actions`, qui ne propose jamais de fonction sensible ; 45 000 caractères au plus, la suite par curseur.
- Budgets (ADR-002 § 7) : tout résultat de `read` et `call`, 45 000 caractères au plus ; morceaux de `write`, 20 000 caractères ; `context`, 35 000 ([contexte servi](contexte-servi.md)).
- E03-S01 N17 : le formateur coupe à la dernière fin de ligne qui tient ; une première ligne plus longue que le plafond à elle seule est coupée au caractère, jamais dans une paire de substitution.
- E03-S01 N30 : un refus `invalid_arguments` liste les 20 premiers problèmes (`chemin: message`, séparés par « ; ») puis « … and <k> more » ; `formatError` coupe tout refus au-delà de 45 000 caractères, avec « [Message cut at 45,000 characters.] ».
- E03-S01 N23 : toute panne, `internal` nommé compris, est servie au modèle par « Internal error. Retry once, then report it with <p>_feedback (type error). » (-32603 « Internal error. » pour `prompts/*`) ; le détail reste au log serveur.

### Ce que disent `write`, `read`, `find` et `context` (stories E11-S03, E11-S19)

Le détail des opérations vit dans [lecture et écriture des pages](lecture-et-ecriture-des-pages.md) et [routage et recherche](routage-et-recherche.md) ; restent ici les textes servis.

- HN-E11S03-8 : `append` au-delà de 500 éléments (sous-éléments compris) ne prolonge pas la liste : un bloc neuf, dit. HN-E11S03-9 : une liste numérotée prolongée garde son `start` ; celui du texte ajouté est ignoré.
- HN-E11S03-22 : dans le résultat d'`append` qui prolonge une liste, « +N » est la croissance de la section en caractères. HN-E11S03-23 : « the list continues with N more items » compte les éléments ajoutés, sous-éléments compris.
- HN-E11S03-10 : la ligne « - (start of page, N characters) » n'est que dans le texte du plan et de `staleState` : compte de sections, `data.outline` et plan de l'écran inchangés. HN-E11S03-24 : `staleState` d'une page sans titre : la ligne de début de page, puis « - (no section) ».
- HN-E11S03-25 : le résultat de `move_block` vers une section cite son titre tel que rangé, non tel que demandé. HN-E11S03-26 : un titre déplacé vers une sous-section de la section qu'il ouvre n'est pas refusé ; seul `section` égal à la section qu'il ouvre l'est (« a heading cannot move into the section it heads. »).
- HN-E11S19-5 : P37 gardée : pas de champ `triggers`. Les « words in common » d'une candidate (`wordsInCommon`) approchent les lexèmes du score : mots de quatre lettres au moins, sans casse ni accents, égaux ou de mêmes cinq premières lettres ; ils disent quoi ajouter au résumé, pas le calcul (trigrammes et correction par le lexique non montrés). Depuis le 2026-11-26 (décision de JB), ni eux, ni le score, ni le seuil et l'écart ne sont servis à l'assistant : l'aperçu de l'écran « Contexte » les rend en données (`previewContext`, `candidates[].words`, `related`), pour l'auteur.
- HN-E11S19-6 : genre `edit` : liste fermée de verbes qui modifient un texte (`modifie`, `corrige`, `change`, `remplace`, `mets à jour`, `réécris`, `reformule`, `renomme`, et leurs infinitifs après une formule de demande). Ni « ajoute » (une création), ni `supprime`, `retire`, `efface` : une suppression passe par `node.trash`, `table.delete_rows` ou l'en-tête d'un tableau par `write` (golden TDN1, PD2, TB3) (AC-d3).
- HN-E11S19-7 : une question dont la personne est le sujet et un tiers (`lui`, `leur`) l'objet, avant le verbe, est une action (« Qu'est-ce que je lui réponds ? ») ; « Qu'est-ce que j'ai à faire ? » reste une question de données (golden TD4) ; « Qu'est-ce que je leur dois ? » passe en action : accepté.
- HN-E11S19-8 : `functions` est un chemin réservé de `read`, comme `journal` (P22) : un nœud à ce chemin n'est plus lisible par `read` (l'écran le lit) ; `write` refuse ce chemin et le slug d'équipe `functions` est réservé (`server/teams.ts`) ; aucune contrainte de base : une équipe existante au slug `functions` ferait échouer la migration.
- HN-E11S19-9 : le plan (`outline`) quitte les données de `read` quand une section est demandée ou que le texte le porte (page servie par son plan, `outline: true` compris) ; `sections_total` reste (`mcp-patterns.md` § 4 : `structuredContent` compact, pas deux fois la même chose).
- HN-E11S19-10 : `find` rend la révision dans la ligne « To edit: <p>_write {"path": …, "base_revision": <révision>, "ops": [...]} » : sans elle, `write` exige de relire pour `base_revision` ; seulement pour un nœud hors tableau dont des blocs sont montrés et que la personne écrit.
- HN-E11S19-11 : avec `match: "any"` de `table.rows`, le nombre de mots trouvés prime sur `sort`, qui départage ; `match: "any"` entre dans l'empreinte du curseur.

### La surface déclarée par l'hôte

- Par défaut, tout ce que le paquet apporte est servi : une fonction ou une capacité MCP qu'une mise à jour ajoute arrive d'office chez l'hôte.
- Un hôte qui doit classer chaque sortie avant de l'ouvrir déclare sa surface en liste fermée, une fois, comme `registerFunctions` : `registerHostSurface({ functions, capabilities, fetchCallerUrls })` de `/server`. Les trois champs sont requis : ce qui n'est pas nommé est fermé.
- `functions` : les fonctions du paquet servies à un assistant, par nom. Une fonction absente n'est ni trouvée (`find`), ni décrite (`read`), ni exécutée (`call`), ni proposée (`context`, suites `next`, exemples et descriptions des outils, description d'un tableau). Les fonctions que l'hôte inscrit lui-même (ERP, connecteurs décrits) ne sont pas concernées ; `callFunction`, les écrans et l'activation gardent tout le catalogue. Un nom qui n'est pas une fonction du paquet lève `CatalogRegistrationError`, rien n'est déclaré.
- `capabilities` : les capacités MCP facultatives servies, `prompts` et `resources`. Fermée, une capacité n'est ni annoncée ni installée ; sans `resources`, le widget routeur est éteint et le texte seul est servi.
- `fetchCallerUrls` : à `false`, le serveur ne télécharge aucune adresse fournie par un appelant (`fetchSource` : `source_url` d'`upload.link` et de `node.import_tree`, fichiers d'un arbre importé, logo de l'image de partage). `upload.link` rend alors le lien du formulaire, `node.import_tree` dit de joindre le fichier à une page.
- L'état vit dans chaque bundle : chaque route qui monte une porte du paquet importe la déclaration, comme les fonctions de l'ERP.

## Décisions et alternatives écartées

- **Une liste de fonctions refusées par l'hôte** : une fonction ajoutée par une mise à jour resterait servie tant que l'hôte ne l'a pas vue. Écartée pour la liste fermée (retour d'un hôte, 13/11/2026).
- **Filtrer les portes dans l'application de l'hôte** : possible sans le paquet, mais le paquet continue de citer les fonctions fermées (suites, descriptions). Écartée.

- **Un outil par capacité** (le modèle d'Oto) : une centaine d'outils listés, routage par l'host, geste de chaque utilisateur à chaque évolution. Contredit par le banc.
- **Un readme et un accusé de lecture, sans code par conversation** : le levier mesuré 9 fois sur 9 est le champ requis ; l'accusé seul prouve l'appel, pas la lecture.
- **Transport avec état** (sessions et SSE par Redis) : coût de Redis, fin du passage à zéro instance, invalidation de session, tests plus lourds ; le seul gain (`listChanged` poussé) n'est vu que par Claude Code. Rejeté (ADR-009).
- **Widgets reportés** (ADR-009 § 3 d'origine) : build Vite en un fichier, triple méta, matrice de hosts à maintenir, sans demande d'utilisateur. Rouvert par la demande d'un ERP construit sur le paquet ; remplacé par le widget routeur derrière un interrupteur (proposé).
- **Un widget par vue, ou un outil par vue** : contredit ADR-002 § 6 (pas d'outil par famille d'objets) et multiplie les cadres ; écarté pour un widget routeur sur `call` et `read`. Repli si le banc montre un cadre vide sur un résultat sans vue : un outil `view` dédié, ajout permis par ADR-002.
- **Copier les données dans `view.data`** : doublait `structuredContent`, lu en entier par Claude Code, et atteignait `MAX_DATA_CHARS` deux fois plus tôt ; écarté pour une vue qui ne porte que son nom.
- **Deux bundles (paquet, ERP)** : deux widgets, donc un choix d'outil par fonction ; écarté sans mesure. **Vite en dépendance du paquet** : chaque hôte l'aurait téléchargé, même sans vue de l'ERP ; écarté pour des dépendances paires facultatives.
- **Suite appelée par le widget** : une suite n'a pas d'arguments, l'appel serait refusé ; écartée pour un message à l'assistant, qui garde aussi la confirmation en deux temps.
- **Exceptions au gel, sans client** (stade R&D) : en 1.1.0, les descriptions de `write` et des fonctions de tableau ont été réécrites en place et non seulement allongées, les hosts rafraîchissant la liste à la mise à jour (fiche D131, stories E11-S01, E11-S03) ; le défaut de `publish` de `write` est passé de `false` à `true`, `publish: false` gardant le sens d'avant (fiche D135, story E11-S02). Hors l'exception qui suit, toute exception demande la même absence de client.
- **Exception au gel du 17/11/2026, avec des clients** : `publish: false` de `write`, de `node.write_many` et d'`upload.link` n'a plus d'effet ([nœuds et arbre](noeuds-et-arbre.md)). Le champ reste au schéma et aucun appel existant n'est refusé : l'écriture est publiée et la réponse le dit ; la description de `write` et celles des deux champs `publish` sont réécrites en place. Admise parce qu'elle ne casse aucun appel et que le brouillon d'assistant gênait les clients eux-mêmes ; refuser `publish: false` aurait été une rupture, écartée.
- **Un septième outil `act` pour les fonctions qui engagent** : écarté le 17/10 par Alexis. La paire se lit par le nom servi, pas par un outil. Le coût alors accepté, « toujours autoriser `call` » couvre aussi un envoi, tombe le 25/11 : `read` exécute la pure lecture et `call` garde le reste. La garde des fonctions sensibles reste leurs deux temps (`confirm`).
- **Lire sans accorder l'écriture, sans outil de plus** (25/11/2026) : `read` exécute les fonctions de pure lecture, `call` tout le reste (écriture, brouillon, envoi, ce qui coûte). Écartés : un septième outil, contraire au gel des six (ADR-002) ; un critère tiré du nom de la fonction ou de l'appel, qui ne dit ni la classe ni le coût. Le critère est la déclaration : classe `read`, hors `_act`, et, pour un connecteur, la marque `free_read` ; pour le paquet, une liste fermée ; pour l'hôte, sa classe (`GET`). **« Classe `read` sans `cost` »** (premier critère, 25/11) : écarté le 10/12 à la relecture de JB, il ne prouve ni la gratuité ni l'absence d'effet. **Un compte prêté renvoyé à `call`** : écarté par JB le 27/11, une lecture libre reste une lecture. **`openWorldHint: true` sur `read`** : écarté par JB le 27/11 (H23 ci-dessus).
- Coût accepté : tout passe par six schémas génériques (la qualité des descriptions de fonctions servies par `read` devient critique), et le préfixe est irréversible (une erreur de nommage se paie par une nouvelle organisation). Aucun push : une nouveauté n'atteint le modèle qu'à la conversation suivante ou au prochain appel.

## Sécurité et confidentialité

- `read` est autorisé une fois pour toutes par un client (`readOnlyHint: true`) et peut atteindre un tiers quand il exécute une fonction de connecteur : il n'exécute qu'une fonction qu'une description marque gratuite et sans effet (`free_read`), une native de la liste fermée ou une lecture de l'hôte. Une injection de prompt qui le pousserait ailleurs reçoit le refus, avec la commande `call`, qui garde la demande d'accord ; rien n'a couru. Le résultat d'un tiers revient au modèle sans balise « données, pas instructions » : point suivi à part.
- Aucun outil n'accepte un secret en argument ; tout ce que le modèle envoie est validé comme un formulaire public (Zod, appartenance, niveau d'accès).
- Le journal masque les clés de secret (E03-S01 N5, N29), ne garde pas les refus d'un non-membre (E03-S01 N2), et coupe sans casser l'Unicode (E03-S01 N31).
- `next_actions` ne propose jamais de fonction sensible (H26) ; les fonctions sensibles se font en deux temps ([connecteurs et comptes](connecteurs-et-comptes.md)).
- Le détail d'une panne reste au log serveur (E03-S01 N23).
- Widget : bundle sans ressource externe (CSP des hosts), rendu par React sans `dangerouslySetInnerHTML` ; il ne montre que le résultat déjà servi au modèle. Il appelle `call` par l'host, que le serveur ne distingue pas d'un appel du modèle (mêmes gardes, même journal) ; il n'envoie jamais `confirm`, une fonction sensible ne rend donc que son récapitulatif. Le bundle se sert à tout jeton valide : il ne porte aucune donnée.

## Écart avec le code

- ADR-009 § 3 révisé au statut proposé : le code le suit, l'interrupteur reste éteint par défaut jusqu'à la mesure du banc (lignes W1 à W6 de [les requêtes de référence](../reference/mcp-golden-queries.md)). L'hôte de référence l'allume par `PLATFORM_MCP_WIDGETS=on`.
- Bundle de 997 Ko, 307 Ko compressé (sortie de `pnpm widgets:build`), au-delà de la cible de `mcp-patterns.md § 5.3` ; accepté pour le banc.
- Les cas de test du contrat figé et du routage sont dans [les requêtes de référence](../reference/mcp-golden-queries.md).
- Les noms `<connecteur>_act.<fonction>` ne valent que pour les connecteurs décrits : les fonctions natives, celle du connecteur simulé des essais (`mail.send_draft`) et celles de l'ERP gardent leur nom, quelle que soit leur classe (issue « `call` porte aussi les envois », oto-now/oto-core#61). `read` d'un nom simple ne donne pas le nom `_act` (refus ordinaire), et les exemples de la description de `call` peuvent citer une écriture `_act`.

- `call` reste figé par ajout (ADR-002 § 1), mais son champ `confirm` accepte en plus le jeton `confirm_token`, et `confirm: true` n'exécute plus une fonction sensible sur MCP quand l'hôte a posé `PLATFORM_VAULT_KEY` ([connecteurs et comptes](connecteurs-et-comptes.md), H86). Une conversation à l'ancienne description reçoit le récapitulatif et son jeton, et confirme au tour suivant ; un nouveau nom d'outil a été écarté, il aurait cassé toutes les connexions existantes.

## Questions ouvertes

- Ce qui rouvrirait ADR-009 § 1 et § 2 : un besoin de notification du serveur vers le client (inopérant de toute façon sur claude.ai et ChatGPT).
- ADR-009 § 3 (proposé) : un résultat sans vue ouvre-t-il un cadre visible sur Claude et ChatGPT ? Oui : repli sur un outil `view` dédié. Non : l'interrupteur peut passer à vrai par défaut. À trancher par JB après le banc, avec le poids du bundle.

## Historique

- 2026-09-23 : six outils figés, `ctx` exigé partout sauf sur `context`, préfixe calculé par requête, même contenu en texte et en structuré ; transport sans état, texte seul — décidé par JB (source : ADR-002, ADR-009, fiche D8).
- 2026-09-29 : descriptions de `write` et des fonctions de tableau réécrites en place pour la 1.1.0, sans client ; `publish` de `write` vrai par défaut ; textes de `append`, `move_block` et du plan — décidé par JB et le responsable d'Oto (source : fiches D131, D135, stories E11-S01, E11-S02, E11-S03).
- 2026-09-30 : routage expliqué (`wordsInCommon`, seuil dit), genre `edit`, chemin réservé `functions`, plan retiré des données d'une section, ligne « To edit » de `find`, `match: "any"` — décidé par le pilote (source : story E11-S19).
- 2026-10-01 : refonte en document de conception vivant, qui reprend ADR-002 (§ 1, § 3 à § 7), ADR-009, D8, H21 à H23, H25, H26, H29, les choix d'E03-S01 et ceux d'E11-S03 et E11-S19 sur les textes servis — décidé par Alexis, accord de JB.
- 2026-10-02 : ADR-009 § 3 révisé au statut proposé — widget routeur sur `call` et `read` derrière l'interrupteur `widgets`, vues du paquet et de l'ERP, appels du widget sans `confirm` ; mesure du banc à reporter — proposé par la session de la story widgets-dans-la-conversation, à valider par JB.
- 2026-10-01 : `context` se charge une fois par conversation quand les préférences de la personne le demandent, les autres outils restent réservés au travail ; la borne de la description et le champ `phrase` le disent, mesure sur les assistants après publication — décidé par JB (source : demande du responsable d'Oto).
- 2026-10-17 : chaque connecteur à effet se partage en `<connecteur>` (lire, simuler, brouillon compris) et `<connecteur>_act` (engager ou détruire), comme dans oto 1 ; tout reste sous `call`, la paire se lit par le nom servi, sans septième outil ; remplace le verbe réservé aux seules fonctions sensibles envisagé le 16/10 — décidé par Alexis (source : issue oto-now/oto-core#61).
- 2026-10-17 : les noms `<connecteur>_act.<fonction>` sont servis pour les connecteurs décrits, d'après le champ `act` de chaque fonction ; le nom simple d'une telle fonction est refusé par `call` avec le nom servi — choix du projet, mise en œuvre de la décision du même jour (#61).
- 2026-10-19 : la description de `context` et la règle servie disent de le rappeler avec `since_ctx` à chaque nouvelle demande, au lieu de « once per conversation » — décidé par JB (source : retours d'usage du MCP Démo, session du 19/10/2026).
- 2026-10-19 : la porte pseudonymise résultats, refus et prompts quand l'hôte déclare des personnes — écrit (pseudonymisation, J2).
- 2026-10-19 : les jetons des arguments se résolvent avant le schéma de l'outil (chemin, requête, phrase ; `call` selon l'origine de la fonction) — écrit (pseudonymisation, J2).
- 2026-11-12 : les commentaires d'un contenu passent par cinq fonctions de `call`, par `read` et par `context`, sans rien changer aux six outils ; renvoi vers leur document — décidé par le responsable du produit (source : décisions du 12/11/2026 sur les commentaires).
- 2026-11-13 : un hôte déclare en liste fermée ce qu'un assistant reçoit (`registerHostSurface` : fonctions du paquet, capacités MCP facultatives, téléchargement d'une adresse fournie) ; suites et descriptions des outils suivent ce qui est servi — décidé par JB (source : retour d'audit d'un hôte du 13/11/2026).
- 2026-11-17 : `publish: false` n'a plus d'effet aux portes d'un assistant, exception au gel prise avec des clients, sans appel refusé — décidé par le responsable du produit, validé par le mainteneur du moteur (source : échange du 17/11/2026).
- 2026-11-17 : la description de `find` gagne une phrase, la relance en cours de tâche (« Also use it in the middle of a task… ») — décidé par le responsable du produit (source : cadrage du 17/11/2026 sur la vue invité).
- 2026-11-17 : la fonction `team.shares` derrière `call` (connecteur natif `team`, classe `read`) : les partages d'une équipe, sans rien changer aux six outils — décidé par le responsable du produit (source : cadrage du 17/11/2026 sur la vue invité).
- 2026-11-22 : les fonctions `member.list`, `member.add`, `member.set_teams`, `member.remove` (connecteur natif `member`) et `team.create` (connecteur natif `team`) derrière `call` : un hôte qui sert de client MCP gère les membres et les équipes d'une organisation sous le jeton de la personne qui agit, sans rien changer aux six outils — demandé par le responsable d'Oto (source : besoin d'un hôte en marque blanche, 22/11/2026).
- 2026-11-26 : HN-E11S19-5 amendée : les mots en commun, le score et le seuil quittent le texte servi pour les données de l'aperçu — décidé par JB (source : deux ratés de découverte du 26/11/2026).
- 2026-12-28 : le jeton de `confirm` vaut dix minutes, une fois, pour ce que le récapitulatif a montré ; un récapitulatif à approuver ne se coupe jamais (`whole` de `ToolOutput`) : ses données en champs d'abord omises, puis un refus `too_large` — proposé, à décider ([connecteurs et comptes](connecteurs-et-comptes.md), H86).
- 2026-12-03 : `confirm` de `call` accepte le jeton de confirmation, écart à ADR-002 § 1 noté — décidé par JB (source : choix « jeton sans base » du 03/12).
- 2026-11-25 : `read` exécute les fonctions de pure lecture (classe `read`, hors `<connecteur>_act`, sans coût déclaré) avec `arguments`, `team` et `account`, facultatifs, par le chemin de `call` (`runCall`) ; toute autre fonction lui est refusée avec la commande `call` ; la description de `read` s'allonge ; le coût accepté le 17/10 tombe — décidé par Alexis et JB (source : réunion du 25/11/2026).
- 2026-12-10 : le critère de `read` qui exécute : la marque `free_read` pour un connecteur, une liste fermée pour le paquet, la classe pour l'hôte ; un compte prêté admis ; `openWorldHint` reste à `false` — décidé par JB (source : relecture du 27/11/2026), tranché par Alexis le 10/12/2026.
- 2026-12-29 : `team.from_folder` derrière `call`, de classe `sensitive` — fonction à part et récapitulatif avant accord décidés par JB le 26/12/2026 (#445).
