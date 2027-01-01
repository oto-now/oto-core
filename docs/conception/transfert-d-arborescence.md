# Transfert d'une arborescence

- **Statut** : proposé
- **Dernière révision** : 2027-01-01

## Résumé

Une arborescence (une base de connaissances, un dossier d'équipe, un jeu de procédures) passe d'un MCP Oto à un autre par deux fonctions du catalogue, `node.export_tree` et `node.import_tree`. L'export écrit un fichier pivot JSON (ou un ZIP lisible par une personne) dans le stockage et rend une URL signée d'une heure, les fichiers joints du pivot chacun à la sienne ; l'import télécharge lui-même l'adresse, en deux passes (réserver les chemins, puis remplir et recoller les liens), et rend un rapport. L'assistant relaie l'adresse et lit le rapport, rien d'autre : aucun contenu ne passe par la conversation.

## Contexte

Avant, déplacer une base d'une organisation à l'autre passait par l'assistant, page par page (`read` puis `write`, ou `node.write_many` par lots de 50). Un tableau y perdait son schéma (file de travail, preuve exigée) et la preuve de chaque valeur, les liens internes gardaient les chemins de la source, et le volume dépendait de la fenêtre de l'assistant. L'export-import d'une organisation entière existe déjà, mais c'est une CLI d'outillage sous la connexion d'administration ([administration et cellule](administration-et-cellule.md), H112) : il ne sert ni une personne ni un assistant, et ne prend pas un sous-arbre.

## Objectifs et non-objectifs

- Objectif : copier un ou plusieurs sous-arbres d'une plateforme Oto vers une autre, fidèlement (blocs, fichiers joints, en-têtes et lignes des tableaux, preuves, statuts des procédures), sous les droits de la personne de chaque côté.
- Objectif : importer aussi ce qu'une personne a sous la main : un dossier de `.md` et de `.csv` zippé, un `.md` seul, un CSV seul.
- Objectif : un import interrompu se reprend sans doublon ni stockage de reprise.
- Hors objectif : les fichiers joints d'un export ZIP (leur mention seule) ; l'historique des versions, les brouillons, les droits, les alias, les partages publics et les commentaires (la description de l'export et chacune de ses réponses nomment les brouillons, les commentaires, les liens de partage, les règles d'accès et l'historique) ; une synchronisation continue entre deux plateformes ; un outil MCP de plus (ADR-002 : tout passe par `call`).

## Conception

### Export (`node.export_tree`, classe `read`)

- Entrée : 1 à 20 racines (`paths`), `format` `json` (défaut) ou `zip`. Chaque racine part avec tout ce qui est sous elle **et que la personne peut lire** ; un nœud illisible est laissé, avec tout ce qui est sous lui (son parent manquerait à l'arrivée), et compté au rapport (`unreadable`) : un nombre, jamais un titre ni un chemin ; le Privé des autres personnes n'y compte pas, où qu'il soit rangé. Une page jamais publiée (souvent la racine d'une équipe) part vide, titre et résumé, pour que ses descendants voyagent ; un tableau jamais publié est laissé.
- Refus : racine inconnue ou illisible, racine sous une autre racine du même appel, deux racines au même dernier segment (exporter leur parent commun), plus de 2 000 nœuds, plateforme sans stockage.
- Pivot (`schemas/tree-transfer.ts`, format `oto-tree` version 1) : `source` (slug, adresse et préfixe des outils de l'organisation source), `roots` (chemin absolu à la source et nom porté dans `nodes`), puis chaque nœud par chemin **relatif** (le nom de sa racine, puis le chemin sous elle), genre, titre, résumé, et soit ses blocs publiés (type, texte, données, clé), soit son tableau (en-tête publié, lignes avec leurs valeurs, vides vérifiés et preuves `{comment, link}` par colonne). Un Contexte part en page. Un bloc `file` ou une image jointe garde son bloc, et le pivot liste dans `files` chaque fichier cité (`server/transfer/files.ts`) : `ready`, joint à la page qui le cite, avec son nom, sa taille et une URL de lecture signée d'une heure, comme l'export ; 1 000 fichiers au plus. Un fichier absent du stockage ou d'une autre page devient un paragraphe « (Fichier joint non transféré : nom) », dit au rapport.
- Sources d'une page ([sources d'une page](sources-d-une-page.md), « Import et export ») : `sources` sur un nœud, en version 3 du pivot, écrite seulement quand il en porte une. Le rapport nomme celles que la personne lit et qui restent (`sources_not_carried`), et dit quand le fichier est en version 3 ; l'import compte celles qu'il laisse, page par page (`sources_left`).
- ZIP : un `.md` par page ou procédure (frontmatter `title`, `summary`, `kind: procedure`, `sources` aux chemins du ZIP), un `.csv` par tableau ; pour une personne, sans preuves ni en-tête complet, chaque fichier joint réduit à sa mention.
- Le fichier est écrit par le serveur dans le stockage (opération `put` du port, [fichiers et stockage](fichiers-et-stockage.md)), sous `<org>/exports/<expiration>-<uuid>.<format>` (l'instant d'expiration en secondes, en tête de la clé), et servi par une URL de lecture signée **d'une heure**, relisible autant de fois que l'import le demande. Purge à l'expiration : les exports expirés de l'organisation sont listés et retirés à chaque export, à chaque import et à chaque passage de la corbeille (opération `list` du port), et ceux de toutes les organisations à chaque passe d'`oto-platform transit purge`, la tâche planifiée de l'hôte (`cli/expired-exports.mjs`) : une organisation sans activité n'en garde pas. Chaque export est essayé une fois par passage ; un refus n'arrête pas les autres et se reprend au suivant. Seule une clé qui a exactement la forme d'un export est retirée. La tâche planifiée arrête la purge des exports après trois listes refusées de suite, pour ne pas attendre un stockage muet organisation après organisation. Une panne du bucket (des clés qui ne listent pas) est dite au log et n'arrête pas le geste. Les liens vers une page hors des racines restent tels quels et sont listés (`orphans`).

### Import (`node.import_tree`, classe `write`)

- Entrée : `source_url`, `parent` (une page existante), `root_folder` (défaut vrai : chaque racine est créée sous le parent ; faux : son contenu y est déversé, la racine elle-même non créée), `collision` (`skip` par défaut, `complete`, `overwrite`, `suffix`), `format` (`auto` par défaut), `continue_from`, `space` et `check_only` (ci-dessous).
- Source : une adresse `https` téléchargée par la plateforme avec les gardes de `fetchSource` (schéma, port, adresses résolues, redirections ; 25 Mo et 30 s pour l'import), ou **l'adresse d'un fichier joint à une page de la même plateforme**, telle que `read` la donne : il est lu dans le stockage sous le droit de lecture de sa page. C'est la voie d'un arbre posé sur le disque de la personne : joint à l'écran (50 Mo) ou par `upload.link` kind `file` (1 Mo), puis importé.
- Formats (`server/transfer/formats.ts`), reconnus au type servi, au nom ou aux premiers octets : le pivot (fidèle) ; un ZIP (un dossier devient une page parente, un `.md` une page, un `.csv` un tableau ; la page d'un dossier se lit dans `<dossier>.md` à côté de lui **ou** `<dossier>/index.md`, le premier l'emportant, dit au rapport ; un dossier sans page devient une page vide ; les autres fichiers sont ignorés et listés) ; un `.md` seul (une page) ; un CSV seul (un tableau, colonnes et clé inférées comme `table.import`). Les chemins naissent des noms (`slugOf`), le titre du frontmatter, du premier `#` ou du nom.
- Deux passes, puis une troisième pour les tableaux du pivot (`server/transfer/import.ts`) :
  1. **réserver** : chaque nœud est créé vide à son chemin d'arrivée, parents d'abord (une page avec titre et résumé ; un tableau avec ses colonnes et sa clé seulement) ;
  Un chemin d'arrivée tenu par un Contexte n'est jamais remplacé, quelle que soit la collision, et un chemin refusé comme pris (un contenu qu'on ne voit pas, un ancien chemin, un nom réservé) n'arrête pas le nœud : il va au premier chemin libre à côté (`freePath`), ses enfants le suivant, la place retenue dans le curseur et dite dans les notes. Sous un parent que l'import n'a pas pu créer, un nœud est laissé (« left out: its parent was not imported »).
  2. **remplir** : les fichiers joints d'une page du pivot sont relus chacun à son URL (gardes de `fetchSource`, 50 Mo), joints à la page d'arrivée par `storeFile` (type, taille, quota), l'écriture sur la page étant exigée avant tout téléchargement puis avant chaque dépôt, et leurs liens pointés vers les copies ; un fichier que la page porte déjà, de même nom et de mêmes octets (taille, puis SHA-256 de l'objet relu), resert au lieu d'être joint une seconde fois, deux fichiers identiques de la source restant deux ; un fichier qui n'arrive pas laisse sa mention, dite parmi les refus ; puis le corps de chaque page est écrit d'un coup (opérations `insert_after` d'une écriture d'agent en mode tolérant), ses liens `[[chemin…]]` réécrits vers les chemins d'arrivée (clé et libellé gardés ; rien de réécrit dans un bloc de code, sauf la ligne d'ouverture d'un bloc `reference` et les arguments d'un bloc `call`, dont chaque chaîne qui nomme un chemin importé prend le chemin d'arrivée) ; chaque cellule texte d'un tableau qui vaut exactement le chemin d'un nœud importé, avec au moins un « / », et chaque `[[…]]` d'une cellule, aussi (réécriture par valeur, sans type de colonne, décision de JB ; un mot seul, « sav » ou « lyon », n'est jamais réécrit, ni un argument d'appel qui n'est pas un tel chemin) ; les mentions `<préfixe source>_<outil>` des six outils, dans les textes et les cellules, prennent le préfixe d'arrivée quand le pivot dit sa source (décision de JB ; jamais le nom de l'organisation) ; les réécritures sont comptées au rapport ; un nœud créé par l'import que son contenu ne peut remplir ne reste pas en coquille vide publiée : une page sans enfant importé part à la corbeille (son corps s'écrit d'un coup, le refus n'a rien écrit ; le refus le dit), une procédure garde son texte en brouillon (« created empty, its text kept as a draft ») ; un tableau, qui a pu garder des lignes, et une page qui a des enfants restent, le refus le dit ; une procédure dont la publication est refusée (une fonction que le catalogue d'arrivée n'a pas, un appel invalide) garde son texte en brouillon, dit au rapport (`drafts`) ; les lignes d'un tableau par lots de 50 par `table.write`, avec leurs preuves ;
  3. **finir** : l'en-tête complet d'un tableau du pivot (file de travail, état clos, preuve exigée) est posé après ses lignes, qu'il refuserait sinon. Aucune collision ne relâche un tableau déjà là : sa fermeture et sa preuve exigée restent même si la source ne les a pas, et sa file aussi, sauf avec `overwrite` ; le rapport dit ce qui reste ainsi (`rulesToSet`).
- Collisions, décidées au chemin (aucune table de correspondance) : `skip` garde un nœud existant non vide et remplit un nœud vide ; `complete` fait de même et ajoute à un tableau déjà là les lignes de la source qu'il n'a pas, sans toucher à celles qui y sont ; le tableau prend alors les règles de la source qu'il n'a pas (file de travail, fermeture, preuve exigée), et une ligne retirée exprès revient (c'est ce qui reprend un import interrompu dont `continue_from` est perdu) ; `overwrite` réécrit un nœud du même genre (genre différent : refusé, listé) ; `suffix` place une racine importée à côté de l'existante (`_2`, `_3`…), ses descendants suivant. Le titre d'un nœud existant n'est jamais changé (il déplacerait le chemin).
- Temps : 40 s de travail par appel, sous les 60 s de la route MCP. Au-delà, la réponse rend `continue_from`, un curseur opaque (l'étape atteinte et les places choisies par `suffix`) ; l'assistant rappelle avec les mêmes arguments et ce curseur, la source étant relue.
- Rapport : une ligne de compte en tête (les nœuds de la source, puis créés, mis à jour, gardés ou laissés, refusés, gardés en brouillon, et les réécritures), puis les listes : créés, mis à jour, gardés tels quels (avec la raison), refusés (avec le refus entier sur une ligne, chaque problème d'une publication refusée compris), procédures gardées en brouillon (avec le refus de leur publication), liens hors de l'arbre importé, notes du format ; dans un ZIP, un lien Markdown vers un fichier (`[texte](dossier/note.md)`, relatif au fichier qui le porte, sinon à la racine) ou un `[[Ma note]]` devient le `[[chemin|texte]]` de la page (`server/transfer/file-links.ts`), l'ancre perdue, et un fichier absent se dit dans une note, comme à `node.check` ; chaque liste est coupée à 30 lignes dans le texte ; dans les données, elle est entière si elle tient dans ce qu'une réponse transmet (20 000 caractères en tout), les refus servis d'abord, sinon coupée et nommée dans `cut` avec sa longueur (`fittedData`). Une fois l'import fini, `node.check` sur ce qui est arrivé, son résultat à la suite, sauf quand l'appel a passé 20 s (la route en a 60) : la réponse dit alors de le lancer ; une panne du contrôle est dite, jamais lue comme « rien à corriger ». Un refus sur un nœud n'arrête pas les autres.

### Espace d'arrivée (`space`)

- **Le constat** : un import sous un dossier de Tout le monde va dans le Privé de son auteur, comme toute écriture d'assistant qui ne nomme aucun espace ([droits d'accès](droits-d-acces.md), « Création ») ; mais l'import n'avait aucun moyen de nommer l'espace, et sa réponse ne disait pas où l'arbre était tombé.
- **Décidé** (JB, 28/12/2026) : `space: "everyone" | "private"`, le même argument et la même règle que `write` (`ownerAtCreation`). Absent, rien ne change : l'espace du parent dans une équipe ou un Privé, sinon le Privé de l'auteur. Rien ne devient donc plus visible sans avoir été demandé.
  - `everyone` sous un parent hors de Tout le monde : `invalid_arguments` avant la première création.
  - Il ne range que ce que l'import crée. Un nœud déjà là garde son espace ; sous une page Privée déjà là, un nœud neuf demandé pour tous est refusé, jamais ouvert ni caché en silence.
- **La réponse dit qui voit l'arbre** (`arrivals`, `server/transfer/arrival.ts`), une fois l'import fini : le haut de chaque racine, et tout nœud dessous qui change d'espace ou porte ses propres règles, 20 au plus, avec la ligne de `write` (`spaceLine`) ; en données, `spaces`. Le Privé pris par défaut le dit, et dit quoi faire.
- **Alternatives écartées** :
  1. *Hériter toujours de l'espace du parent* : le geste attendu par qui importe, mais il revient sur « aucun partage sans geste explicite » (03/11) pour cette seule porte, et publie un arbre entier d'un coup.
  2. *Refuser l'import sous Tout le monde tant que `space` manque* : plus aucun arbre au mauvais endroit, au prix d'un appel qui marche aujourd'hui et ne marcherait plus.

### Validation à blanc (`check_only`)

- Elle lit la source et rejoue la réservation des chemins et le sort des nœuds déjà là, sans rien écrire : créés, mis à jour, laissés, refusés, et qui verrait l'arbre. Elle va au bout en un appel, sans `continue_from`.
- **Chemins trop longs** : la limite de 200 caractères se juge sur le chemin d'arrivée, parent compris, par la même fonction que l'import (`tooLong`). Chaque chemin est nommé avec sa longueur, ses sous-pages comprises, pour qu'un convertisseur raccourcisse en amont.
- Elle ne dit pas ce que seule l'écriture apprend : un chemin tenu par un contenu qu'on ne voit pas, une ligne ou une procédure refusée, un fichier qui n'arrive pas. Sa réponse le rappelle.

### Relire les identifiants

- La réponse d'un import rend `ids` (chemin et identifiant de ce que l'appel a créé ou mis à jour), dans ce qu'une réponse transmet.
- `node.tree` en rend autant qu'une réponse en porte, 200 au plus, puis `continue_from`. Une page de 200 nœuds aux chemins longs dépassait le plafond des données, que la porte omet alors toutes, identifiants compris.

### Relevé de contrôle (`node.count`)

- Un transfert se vérifie en comptant la même chose des deux côtés (`server/transfer/tally.ts`) : pages, procédures et tableaux, lignes et cellules remplies de chaque tableau, fichiers joints et leurs octets. La validation à blanc compte la source (`source`, `source_tables`) ; `node.count`, de classe `read`, compte ce qui est en base sous une racine.
- **Aucune borne** : la base compte, aucune ligne n'est chargée, un tableau de plus de 5 000 lignes compris. `node.count` rend aussi le nombre de liens cassés, sauf quand le contrôle d'un grand arbre ne tient pas dans un appel, ce que la réponse dit.
- `node.count` compte la racine elle-même et ce que la personne lit : un écart peut venir d'un contenu qu'elle ne voit pas, d'un nœud refusé ou de pages déjà là, que le rapport d'import nomme.
- Un Contexte compte comme une page. Un fichier cité par deux pages y compte deux fois : l'import en fait deux copies.
- `node.check` lit toutes les lignes d'un tableau, page par page, et un arbre de toute taille : il rend la main après 30 s ou à 2 000 problèmes, avec `continue_from`. Les chemins cités se vérifient par lots, pour une mémoire bornée ; un chemin que la personne ne lit pas se dit comme un chemin absent (H68). Le temps se regarde à chaque page de lignes : un tableau commencé en cours d'appel se relit en entier par le suivant, et celui qui ne tient pas dans un appel à lui seul est lu en partie, ce que la réponse dit (`partial`, avec le nombre de lignes lues). `node.tree` n'a plus de borne non plus.
- **Hors du relevé** : les sommes de colonnes et l'empreinte des fichiers. Une cellule changée sans être vidée ne s'y voit pas.

### Grands volumes : mesures du 24/12/2026

Base locale, données inventées, un seul processus ; en production, la distance à la base allonge les durées.

| Source | Taille | Appels | Durée | Mémoire du processus, avant puis au plus haut |
|---|---|---|---|---|
| 2 000 pages, à blanc | 2,7 Mo | 1 | 0,05 s | 180 Mo, inchangée |
| 2 000 pages | 2,7 Mo | 3 | 91 s | 206 puis 287 Mo |
| un tableau de 9 000 lignes, 12 colonnes | 3,1 Mo | 1 | 26 s | 186 puis 373 Mo |
| un tableau de 20 000 lignes, 12 colonnes | 7 Mo | 2 | 61 s | 417 puis 470 Mo |

- Tout arrive, sans refus ni ligne perdue.
- Ces durées ont été relevées avant la reprise au milieu d'un tableau (ci-dessous) : celui de 20 000 lignes tenait alors l'appel 61 s.
- **Au-delà de 5 000 lignes** : la lecture page par page, l'écriture d'une ligne et `table.claim` sans filtre marchent. Sont refusés le filtre, la recherche, le tri, les agrégats, `table.claim` filtré et l'export CSV ; l'export d'une arborescence laisse le tableau de côté. L'import le signale.

### Grand tableau : repris à la ligne, jamais laissé incomplet en silence

- **Reprise** : le budget de 40 s se juge aussi entre deux lots de 50 lignes au plus (`writeTableRows`, `import-rows.ts`), coupés avant une clé que le lot porte déjà, dont la dernière ligne l'emporte ; `continue_from` porte la ligne atteinte, et la réponse dit « N of M rows written so far ». Un CSV s'écrit en une transaction : tout ou rien.
- **Relance après une coupure** (`continue_from` perdu) : avec `skip`, un tableau à qui il manque des lignes de la source, comptées par leur clé, est rendu dans `incomplete` avec `present` et `wanted`, à blanc comme à l'import, avec le geste : relancer avec `complete`, qui n'écrit que ces lignes (`writeMissingRows`), redit celles que le tableau refuse, laisse telles quelles les lignes et les pages déjà là, et pose à la dernière passe les règles de la source que le tableau n'a pas (file de travail, fermeture, preuve exigée). Ces lignes ne font que se créer (`create_only`) : une ligne arrivée entre-temps reste, et le rapport le dit sans la citer ; une clé répétée par la source ne s'écrit qu'à sa dernière ligne. `overwrite` les écrit aussi, mais remplace le contenu de chaque nœud déjà là.
- **Un manque se redit à chaque passage** : un fichier joint qui n'est pas arrivé laisse sa mention ; tant que la page la porte, chaque import qui garde cette page le redit parmi les refus. Sans cela, « déjà là » se lirait comme « complet ».
- Un tel tableau garde l'en-tête ouvert de sa création : posé trop tôt, `closed` ou `proof` refuserait les lignes qui manquent.
- **Écarté** : une seule transaction pour tout le tableau (elle ne tient pas dans le temps d'un appel), et compléter les lignes manquantes sous `skip` (une ligne retirée exprès reviendrait) : `complete` le fait, parce qu'on le demande.

### Dates et auteur d'origine

Un arbre importé porte la date et l'auteur de l'import. Quand un espace entier est repris d'une autre plateforme, un suivi dans le temps devient faux. L'import d'un administrateur garde donc ce que la source en disait, à part (`server/nodes/origins.ts`, `20261229101500`).

- **Dans le format** : version 2 du pivot. Un nœud et une ligne de tableau portent un `origin` facultatif `{ created_at, updated_at, created_by, updated_by }`, chaque champ facultatif, un au moins. Dates ISO 8601 avec fuseau, jamais à venir, la modification jamais avant la création. Auteurs : le nom affiché, 200 caractères au plus, gardé sous une seule écriture (accents composés, une espace entre deux mots) ; « @ », un caractère de contrôle ou un caractère invisible le font refuser. Une valeur fausse refuse tout le fichier avant la première écriture, avec son champ. Une source en version 1 qui porte un `origin` est refusée. L'import lit toutes les versions ; l'export n'écrit jamais d'origine.
- **Ordre des pages** : celui de `nodes`. L'import crée les pages dans cet ordre, et une page créée se range au bout de ses sœurs : aucun champ de position.
- **Sur demande, par un administrateur** : `take_over: true`, refusé à tout autre avant la première écriture. Une source qui porte des origines sans `take_over` est refusée : personne ne les perd sans le savoir.
- **En base** : deux tables à part, `node_origins` et `row_origins`, qui partent avec leur contenu. `created_at`, `updated_at`, leurs auteurs et le journal gardent le geste réel. Elles ne s'écrivent que par `take_over_node` et `take_over_rows`, au rôle du serveur, qui exigent un administrateur et l'écriture du contenu.
- **Qui en reçoit** : ce que l'import crée. Une page ou une ligne déjà là sans origine n'en reçoit pas, même remplacée ; le compte rendu les nomme (`without_origin`). La création d'origine ne change plus une fois posée.
- **Dit « d'origine » partout** : `read` ajoute une ligne `origin:` et `table.rows` un champ `origin` à côté des dates d'ici, jamais à leur place ; l'écran écrit « D'origine : créée le 3 mars 2025 par Claire Martin » après « Modifiée … », et le jour de la reprise dans l'infobulle. Rien ne se confond avec le journal.
- **Première modification après l'import** : la modification d'origine n'est plus servie (la révision du contenu n'est plus celle de la reprise) ; la création reste.
- **Un nom ne donne aucun droit** et ne se relie à aucun compte. Oublier une personne passe donc par `oto-platform origins forget --org <slug>`, le nom sur l'entrée standard : la commande compte et nomme les contenus, puis retire le nom avec `--yes` ; les dates restent. Un nouvel import de la même source remet le nom : il se retire aussi à la source, ou l'on ne réimporte pas. Le nom part aussi avec le contenu supprimé.
- **Pas masqués** : ces noms partent à l'assistant comme le corps d'une page ; la [pseudonymisation](pseudonymisation.md) ne masque que les personnes que l'hôte déclare.
- **Écarté** : écrire l'origine dans `created_at` et relier l'auteur à un compte par son adresse (le journal et les droits diraient un geste qui n'a pas eu lieu ici) ; quatre colonnes sur `nodes` et `blocks`, proposées le 24/12 (deux tables très lues grossiraient pour un geste rare, et leurs droits de colonne seraient à revoir).
- **Hors de cette étape** : l'historique des versions ; l'origine d'une ligne à l'écran du tableau, celle du tableau y est ; le tri, le filtre et une durée de conservation comptés depuis l'origine ; l'export des origines, et leur transfert avec une organisation entière.

## Décisions et alternatives écartées

- Les deux fonctions passent par `call`, sans outil ajouté (ADR-002) ; `checkArgs` les refuse à une procédure : elles n'ont de sens que dans une conversation.
- Idempotence par le chemin : un nœud déjà là se reconnaît à son chemin d'arrivée. Écartés : une table de correspondance source → destination, et une colonne d'origine sur les nœuds, une surface en base pour un geste rare (décision de JB).
- URL d'une heure, relisible : l'import la relit à chaque `continue_from`. Écartée : une URL à usage unique, qui rendrait la reprise impossible.
- Les quatre formats livrés ensemble, et les deux conventions de page de dossier d'un ZIP reconnues (décision de JB).
- Un fichier du poste passe par un fichier joint puis l'import (décision de JB). Écarté : un type `tree` pour `upload.link`, qui demandait une migration de `upload_tickets`, plafonnait à 1 Mo et ne pouvait pas reprendre un import long.
- Le corps d'une page voyage en markdown rendu puis relu, pas en blocs : l'écriture garde ainsi toutes ses règles (droits, bornes, liens) ; la clé d'un bloc ne survit pas, la clé d'une ligne de tableau si.
- Les fichiers joints voyagent par des URL signées de la source, que l'import relit (décision de JB) : aucune clé d'un bucket n'est donnée à l'autre. Écartés : ne pas les transférer (une base copiée perdait ses pièces), et les mettre dans le pivot (le JSON passerait la borne de 25 Mo de l'import).
- Purge des exports à l'expiration (décision de JB), au plus près sans tâche planifiée : au geste suivant de l'organisation (export, import, corbeille), la clé disant son expiration. Écartés : un registre des exports en base (une migration pour un objet d'une heure) et une règle de cycle de vie du bucket (à la charge de chaque hôte, et au jour près).

## Sécurité et confidentialité

- L'export ne contient que ce que la personne lit ; l'import écrit par `writeNode` et `table.write`, sous les droits de la personne à la destination, chaque refus décidé par le service.
- L'URL d'export est une capacité : quiconque la tient lit l'export pendant une heure. Elle n'est pas journalisée (le journal ne garde d'un résultat que des nombres) ; `source_url` est masquée au journal par son nom ([dépôt par lien](depot-par-lien.md)).
- Le téléchargement d'une adresse choisie par l'appelant passe par les gardes de `fetchSource` ; un fichier joint n'est lu qu'après la vérification de lecture sur sa page, et un fichier d'une autre organisation répond `not_found`.
- Un ZIP n'est décompressé que pour ses `.md` et `.csv`, après contrôle de ce qu'il annonce (`server/transfer/zip.ts`) : 65 535 entrées, toutes comptées, 4 000 `.md` et `.csv`, 100 dossiers l'un dans l'autre, 2 048 caractères par chemin, 100 Mo de texte en tout, aucun octet partagé entre deux fichiers. Chacun se décompresse dans la taille qu'il déclare ; un autre compte refuse l'archive, et un texte n'est jamais coupé. Les nœuds, dossiers compris, se comptent avant la lecture des textes.
- Les `.md` et les CSV se lisent par morceaux (`server/transfer/read-texts.ts`), la main rendue aux autres requêtes entre deux (`server/pace.ts`), en 15 s au plus pour la source. Un `.md` de plus de 1 000 000 de caractères ou 100 000 lignes, ou un CSV au-delà des bornes de `table.import` (5 000 lignes, 100 colonnes, 10 000 caractères par cellule), est refusé seul, avec quoi faire : il ne laisse rien à sa place, sauf la page d'un dossier, créée vide pour ses enfants ; les autres fichiers s'importent. Une source tient en tout 2 000 000 de lignes dans ses `.md` et 5 000 000 de cellules dans ses CSV. Le rapport garde 10 000 liens hors du périmètre au plus.
- Le curseur `continue_from` est forgeable : une place qu'il retient n'est reprise que si elle est un enfant direct du parent, et toute écriture repasse par les droits.

## Écart avec le code

- Un export expiré reste dans le bucket jusqu'au geste suivant de l'organisation (export, import, corbeille), ou à jamais si l'hôte donne des clés qui ne listent pas le bucket ; la suppression d'une organisation (`oto-platform org delete`) les retire avec tout son préfixe.
- Une page qui porte de gros fichiers les relit et les envoie dans une seule étape : au-delà de la borne de la route (60 s), l'étape échoue, et un nouvel appel la rejoue ; les fichiers déjà joints resservent.
- Un pivot JSON gardé sur le disque ne s'importe pas comme fichier joint (`json` n'est pas un type admis) : il faut l'exporter de nouveau, ou son ZIP.

## Questions ouvertes

Aucune à ce jour.

## Historique

- 2026-10-13 : export en pivot ou ZIP à une URL d'une heure, import en deux passes des quatre formats, idempotence par le chemin, fichier du poste par un fichier joint — décidé par JB (source : cahier des charges du transfert d'arborescence, session du 13/10/2026).
- 2026-10-13 : les fichiers joints voyagent dans le pivot, et les exports se purgent à l'expiration — décidé par JB (source : session du 13/10/2026).
- 2026-10-14 : appels des procédures, cellules et outils préfixés recollés, coquilles vides retirées, Contexte et chemin tenu placés à côté, page jamais publiée exportée vide, refus entiers, compte en tête, `node.check` à la fin — décidé par JB (source : cahier des charges « un agent autonome sur Oto dès le premier appel », session du 14/10/2026).
- 2026-12-24 : `space` et `check_only` de l'import, qui voit l'arbre dit dans la réponse, chemins trop longs nommés avant l'écriture, identifiants relisibles (#386) ; dates et auteur d'origine décrits, non codés — proposé, à valider à la revue.
- 2026-12-25 : `oto-platform transit purge` retire aussi les exports échus de toutes les organisations ; la purge aux gestes de l'organisation reste, la règle d'une heure ne change pas.
- 2026-12-28 : relevé de contrôle, `node.count` et le compte de la source par la validation à blanc ; `node.check` sans borne de lignes — proposé, à valider à la revue.
- 2026-12-28 : dates et auteur d'origine codés : version 2 du pivot, `take_over`, deux tables à part au lieu de quatre colonnes, `origins forget` — proposé, à valider par JB et Alexis.
- 2026-12-28 : `node.check` et `node.tree` sans la borne de 2 000 nœuds ; un résumé vide refuse la source avant l'écriture — proposé, à valider à la revue.
- 2026-12-28 : sans `space`, un arbre importé sous un dossier de Tout le monde va dans le Privé de son auteur, et la réponse le dit ; `space: "everyone"` l'ouvre à l'organisation — décidé par JB (source : #468).
- 2026-12-28 : dates et auteur d'origine dans deux tables à part, `take_over` réservé à un administrateur, dits « d'origine » à l'écran — décidé par JB, accord d'Alexis pour la migration (source : #472).
- 2026-12-28 : une page réimportée réutilise ses fichiers déjà joints de même nom et de mêmes octets — proposé, à valider à la revue.
- 2026-12-29 : bornes d'un ZIP contrôlées avant de le décompresser, dossiers relevés en une passe — proposé, à valider à la revue.
- 2026-12-29 : les `.md` et les CSV lus par morceaux, un fichier au-delà des bornes d'une page ou d'un tableau refusé seul — proposé, à valider à la revue.
- 2026-12-31 : les sources d'une page voyagent, version 3 du pivot — décidé par Alexis (source : [sources d'une page](sources-d-une-page.md)).
- 2027-01-01 : `collision: "complete"`, un fichier jamais arrivé redit à chaque import, les listes d'un export coupées avant ses données — proposé, à valider à la revue.
- 2027-01-01 : `complete` ne fait que créer, et aucun import ne relâche les règles d'un tableau déjà là — proposé, à valider à la revue.
