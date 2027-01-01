# Tableaux

- **Statut** : proposé
- **Dernière révision** : 2027-01-01

## Résumé

Un tableau est un nœud `table` dont l'en-tête typé vit dans `nodes.meta` et dont chaque ligne est un bloc `row` publié, à clé unique. Les assistants le lisent et l'écrivent par les fonctions `table.*` derrière `call`, les écrans par la grille ; un CSV s'importe en tableau et s'exporte, sans que le CSV soit un type de contenu. La réservation des lignes, la preuve et la revue sont dans [file de travail et revue](file-de-travail-et-revue.md) ; ce que la file retient d'une ligne servie, et le plafond de ses reprises sans écriture, sont conçus ici.

## Contexte

Les équipes tiennent des listes (prospects, devis, fiches) qu'un assistant doit lire, compléter et filtrer sans réécrire une page. La règle « une ligne de tableau est un bloc » vient d'ADR-011 ([pages et blocs](pages-et-blocs.md), [nœuds et arbre](noeuds-et-arbre.md)). Oto exposait dix-huit outils `data_*`, des sentinelles (`@keep`, `@empty`, `@clear`), un `null` qui efface et deux formes de lecture : la plateforme n'a que des fonctions `table.*`, une seule forme de ligne et refuse `null` ([vue d'ensemble](vue-d-ensemble.md)). Les retours de la démo (FB-0001 à FB-0010) ont ajouté la création sans écrasement, la colonne strictement obligatoire et la recherche par mots (D132).

## Objectifs et non-objectifs

- Une ligne lue a la forme d'une ligne écrite ; chaque cellule dit d'où vient sa valeur.
- Un assistant n'écrase jamais une ligne sans le savoir, et ne détruit rien sans que le compte rendu le nomme.
- Un CSV entre en un geste, à l'écran comme par un assistant, et ressort tel qu'il se relit.
- Une file sert ses lignes à tour de rôle ; une ligne reprise sans écriture s'arrête au plafond, avec son motif, sans perdre une valeur.
- Hors objectif : l'historique des valeurs d'une cellule (une table de versions de lignes, plus tard) ; une clé auto-incrémentée (FB-0001 : `create_only` seul, D132) ; l'import de fichiers Excel (`.xlsx`) : un CSV exporté d'Excel suffit ; l'export en flux (plus tard).

## Conception

### En-tête et colonnes

- H91 : l'en-tête vit dans `nodes.meta` : colonnes, colonne `key` (la clé de chaque ligne), cycle de vie facultatif (états, état de travail, revue) et `closed`, qui refuse les lignes nouvelles ; l'en-tête en attente vit dans `node_drafts.meta`. Il se crée et évolue par `write`, comme toute page (E07-S04).
- H90 : une colonne a l'un des huit types `text`, `number`, `date`, `datetime`, `bool`, `enum`, `email`, `url`, et les seules contraintes `required`, `max_length`, `options` ; un attribut inconnu est refusé. E07-S04 N1 : un attribut, une clé ou un type inconnus dans un patch d'en-tête sont refusés par sa forme stricte (clés citées 20 au plus) ; à la création, le refus porte le cadre « Invalid table header: … Contract: … ».
- #225 : une colonne peut déclarer un `label` (1 à 100 caractères, blancs de bord retirés, comme une option d'`enum`), écrit par l'en-tête de `write` (création ou patch, fusionné comme les autres attributs), servi par `table.schema` (« shown as « … » » et dans `columns`). L'écran l'affiche partout où il montre la colonne (en-tête, filtre, provenance, totaux, file de revue, vue d'une page), le nom sinon (`libelleDeColonne`, `ui/tableau/libelles.ts`). Aucune unicité exigée ; un libellé se remplace, jamais ne s'efface, comme `max_length` ; un changement de type le garde. Il n'entre ni dans un filtre, ni dans un tri, ni dans une écriture de ligne, qui nomment la colonne par son nom. La grille de l'écran d'un tableau montre ses en-têtes en casse de phrase, en `--mute`, l'encre au survol et sur la colonne triée (variante opt-in `data-compacte` de `table.css`, partagée avec l'écran Connecteurs) ; la vue d'un tableau dans une page, la page publique et les autres tableaux du design system gardent la mono capitales.
- E07-S01 N1 : `key` nomme une colonne déclarée `text`, `email`, `url` ou `number`, implicitement requise ; sa valeur en texte est la clé de ligne (`blocks.key`, unique par tableau), aussi rangée dans `data`, servie typée dans `key` et dans `set`. HN-E10S01-29 : une colonne `date` peut aussi porter la clé (décision de JB, FB-0014, 1.1.3) ; `KEY_COLUMN_TYPES` (`schemas/tables.ts`) est la seule liste, lue par l'en-tête, la clé proposée et l'écran d'import ; `datetime` ne porte pas la clé.
- E07-S01 N2 : une colonne texte sans `max_length` tient 2 000 caractères au plus ; `max_length` va jusqu'à 10 000.
- HN-E11S01-3 : l'attribut de colonne `allow_verified_empty` (défaut `true`) vaut pour toute colonne ; « obligatoire strict » = `required: true` et `allow_verified_empty: false` (D132). HN-E11S01-24 : dans `table.schema`, la clé et la colonne d'état se disent `required` seul, `verified_empty` y étant toujours refusé. HN-E11S01-25 : publier `allow_verified_empty: false` sur une colonne déjà requise avertit (`missing_required`) des seules lignes qui n'y ont qu'un `verified_empty` ; une colonne rendue requise et stricte d'un coup avertit de toute ligne sans vraie valeur.
- HN-E11S01-23 : la description de `required` du patch d'en-tête (`tableColumnPatchSchema`) reprend celle du schéma de colonne, avec son exemple et son défaut (« e.g. true (default: unchanged; false for a new column) »).
- P24 : la clé d'un tableau ne change que s'il est vide ; une colonne qui a des valeurs ne se renomme ni ne change de type ; un brouillon n'est servi qu'à partir du niveau écriture (la borne de 12 000 caractères d'une procédure, aussi portée par P24, est retirée le 2026-10-27 : [procédures](procedures.md)).
- E07-S04 N6 : une ligne que la purge des colonnes retirées ne peut écrire (changée trois fois, panne) ne fait pas échouer la publication, déjà faite : journalisée, dite en avertissement `not_purged`, purgée si la colonne revient.
- E07-S01 N13 : un tableau sans en-tête publié rend `conflict` ; un en-tête publié ou en attente invalide rend `internal`, le problème au log du serveur.
- HN-E11S01-9 : la révision servie par `table.schema` est celle du nœud publié, celle que `write` attend en `base_revision`. E07-S01 N15 : le contrat d'un tableau (`read`, `table.schema`) ne cite `table.write`, `table.claim` ou `table.release` que s'ils sont au catalogue.

### Lire : `table.rows`, `table.aggregate`, `read`

- H93 : une ligne lue a la forme de l'écriture : `{key, revision, set, verified_empty, provenance?, claim?}` ; `set` ne sert que les colonnes déclarées, et jamais de `null` : une colonne sans valeur est absente. E07-S01 N16 : une ligne lue est un bloc `row` publié du tableau ; ses cellules sont les colonnes déclarées de l'en-tête publié qui ont une valeur, jamais une clé de `data` hors en-tête ni un `null` rangé.
- H96 : `table.rows` rend 20 lignes par défaut, 50 au plus, avec un curseur opaque, un tri selon le type déclaré, une recherche `q` par mots (chaque mot, sans casse ni accent, dans une cellule cherchable, en tout ordre : `queryWords`, E11-S01 ; avec `match: "any"`, au moins un mot, les lignes classées au nombre de mots trouvés, `sort` départageant, le défaut restant chaque mot, E11-S19) et le compte au même filtre. HN-E11S01-4 : un mot de `q` se découpe sur ce qui n'est ni lettre ni chiffre, après `normalizeTitle`, et se cherche en sous-chaîne ; aucune borne du nombre de mots au-delà des 200 caractères de `q`.
- H95 : une grammaire de filtre pour `rows`, `aggregate` et `claim` : `{col: valeur}` ou `{col: {op: valeur}}` (`eq`, `ne`, `contains`, `in`, `gt`, `gte`, `lt`, `lte`, `empty`, `not_empty`), 30 clauses au plus ; `in: []`, `null`, colonne inconnue refusés.
- E07-S01 N3 : filtres sans casse ni accent sur `text`, `email`, `url`, `enum`, exacts et typés ailleurs ; `gt` à `lte` sur `number`, `date`, `datetime` ; `contains` sur le texte ; `empty` et `not_empty` prennent `true` ; `in` de 1 à 100 valeurs. E07-S01 N4 : une valeur de filtre est typée par sa colonne : une chaîne pour un nombre, `"true"` pour un booléen sont refusées avec la forme attendue.
- E07-S01 N5 : tri par une clé `{ column, direction }`, typé, texte naturel sans casse ni accent, valeurs hors type puis vides en dernier ; par défaut, clé croissante en ordre naturel.
- E07-S01 N6 : filtre, `q`, tri et agrégats se calculent dans le service sur 5 000 lignes au plus, lues par pages de 1 000 ; au-delà, `too_large`, et les pages sans eux sont servies par la base dans l'ordre de `key`.
- E07-S01 N7 : le curseur est opaque : position et empreinte de la requête (`filter`, `q`, `sort`) ; rejoué sur une autre requête, il est refusé.
- E07-S01 N11 : une page de lignes se coupe sur une frontière de ligne dès 16 000 caractères sérialisés, avec `next_cursor` ; une ligne seule trop grande rend `too_large`, qui propose la projection ; les agrégats se coupent de même. E07-S01 N25 : en plus, les lignes du texte d'une page tiennent en 22 000 caractères sérialisés ; la ligne d'un bail expiré porte « (lease expired) » après son JSON.
- H97 : `table.aggregate` compte, et fait somme, moyenne, minimum et maximum des colonnes nombre, groupé par une colonne ou en totaux, sous un filtre `where`, 1 000 groupes au plus. E07-S01 N10 : `metrics` `[{ op, column? }]`, `count` par défaut ; un groupe sans valeur est `{ empty: true }` ; la moyenne a deux décimales. E07-S01 N23 : `count` d'une colonne compte ses cellules renseignées ; `sum` sans nombre vaut 0, `avg`, `min`, `max` sont absents ; à effectif égal, groupes en ordre naturel, sans valeur en dernier ; chaque valeur de groupe est citée en JSON.
- E07-S01 N30 : bornes : `metrics` de 1 à 10, `columns` de 1 à 100, `cursor` de 4 000 caractères ; une valeur citée dans un refus est coupée à 50 caractères ; le contrat cite la longueur que `valueProblem` accepte (254 pour un email, 2 000 pour une URL).
- E07-S01 N9 : `by` (provenance, bail) est servi comme le nom du membre, « former member » s'il n'est plus membre.

### Écrire : `table.write`

- H92 : `table.write` écrit 50 lignes au plus, `{key, revision?, set, clear, verified_empty}`, chaque ligne atomique et rapportée ; `null` refuse sa ligne ; `create_only: true` refuse (`conflict`) une clé qui existe déjà, avec la ligne telle qu'elle est, sans rien écrire pour elle ; dans un tableau `proof: true`, une valeur nouvelle exige sa preuve `{value, comment | link}`, sinon tout l'appel est refusé ; sans `proof`, elle s'écrit nue (D133, détail dans [file de travail et revue](file-de-travail-et-revue.md)).
- HN-E11S01-1 : `create_only` est un indicateur par appel, pas par ligne. HN-E11S01-2 : `create_only` avec `revision` sur une ligne est refusé au schéma ; une valeur nue d'un appel `create_only` suit la règle de l'appel entier (`withoutBareValues`), jugée avant tout.
- E07-S02 N1 et D49 : une ligne est atomique : un seul problème, un `null` compris, la refuse entière avec la consigne de la corriger, et rien n'est écrit pour elle ; les autres lignes du lot s'écrivent. E07-S02 N22 : un commentaire trop long, un lien hors `http(s)` ou une raison de moins de 3 caractères sont refusés par le schéma pour tout l'appel, au chemin exact ; un `null` passe le schéma et ne refuse que sa ligne.
- Une clé présente plusieurs fois dans un même appel ne fait qu'une ligne : ses occurrences sont fusionnées, dans l'ordre, avant toute écriture, puis écrites comme une seule ligne (valeurs nues, `create_only` et compte rendu compris). Le compte rendu compte une ligne et dit la fusion, avec les rangs fusionnés. Deux occurrences qui disent des choses différentes d'une même colonne (deux valeurs, une valeur et `clear` ou `verified_empty`) ou portent deux `revision` différentes refusent l'appel entier avant toute lecture de lignes, avec les rangs en cause. La règle vit au service (`mergeRepeatedRows`), pas au schéma, qui ne sait ni quelles clés désignent la même ligne (`12000` et `"12000"`) ni quand deux écritures sont la même valeur (un même instant). Une clé refusée (vide, trop longue, du mauvais type) ne se fusionne pas : chaque occurrence ne refuse que sa ligne. De deux preuves d'une même valeur, ou de deux raisons d'un même `verified_empty`, la dernière l'emporte. L'import CSV garde son refus d'une clé en double.
- E07-S02 N19 : une clé est normalisée avant tout : espaces de bord retirés, caractère de contrôle refusé, clé `number` rangée en texte canonique (`String(n)`) depuis un nombre fini ou son écriture décimale ; puis `blockKeySchema`, 200 caractères au plus.
- E07-S02 N2 : une écriture sans `revision` qui croise une autre est relue et réappliquée deux fois au plus ; avec `revision`, elle est gardée par la révision lue. E07-S02 N3 : deux créations concurrentes d'une même clé donnent un seul bloc `row` : la violation d'unicité `23505` est relue puis appliquée comme une mise à jour, jamais par upsert.
- H100 : chaque ligne a sa révision, 1 à l'insertion, posée par la base ; elle avance quand les valeurs, le bail ou l'état changent, jamais sur une écriture sans effet. E07-S02 N26 : une ligne refusée porte `code` (`invalid_arguments`, `stale_revision`, `conflict`) ; une écriture avec `revision` sur une clé sans ligne, ou relue sur une autre révision, rend `stale_revision`, journalisée.
- E07-S02 N8 : le `comment` d'une cellule fait 1 000 caractères au plus ; son `link` est une URL `http(s)` de 2 000 caractères au plus.
- E07-S02 N15 : le compte rendu nomme chaque valeur détruite : écrasée (avant → après), vidée (ancienne valeur), remplacée par `verified_empty` (ancienne valeur).
- E07-S02 N20 : chaque fonction `table.*` rend dans son `FunctionOutput` le `teamId` de l'équipe propriétaire effective du tableau résolu, alias compris, que `call` journalise.

### Dates et instants

Les lots 1 à 3 sont dans le code, le lot 4 est conçu (« Lots », plus bas) : un mois, une année, ou un jour seul en `datetime`, se lisent partout et ne s'écrivent encore nulle part. **Une valeur dit sa précision par sa forme** : `2026`, `2026-09`, `2026-09-24`, `2026-09-24T12:30:00.000Z`. Une colonne `date` range les trois premières, une colonne `datetime` les quatre, servies telles quelles à l'assistant et en CSV. Le rangement est en ISO, l'affichage à part : l'écran montre « septembre 2026 », sans jour inventé.

**Formes lues**, liste fermée. **Une date à barres ne se lit que dans un CSV** (`table.import`, l'écran, un ZIP) : la personne y apporte son fichier tel quel. `table.write`, une clé donnée à une fonction et un filtre ne lisent que les formes ISO ; l'assistant, qui voit la source, sait si elle met le jour ou le mois d'abord, le service non.

| Écrit | Rangé en `date` | Rangé en `datetime` |
|---|---|---|
| `2026` (texte), `2026-09`, `2026-09-24` | tel quel | tel quel |
| `09/2026`, `04/09/2026` (jour d'abord), CSV seul | `2026-09`, `2026-09-04` | de même |
| `2026-09-24T14:30+02:00`, `2026-09-24 14:30:00+02`, et en CSV `24/09/2026 14:30 +0200` | refus 1 | `2026-09-24T12:30:00.000Z` |
| `2026-09-24T14:30`, et en CSV `24/09/2026 14:30` | refus 1 | refus 2, sauf `time_zone` |
| `46289`, `1790253000`, nombre ou texte | refus 3 | refus 3 |
| `09/24/2026`, `24/09/26`, `4/9/2026` ; hors CSV, toute date à barres | refus 4 | refus 5 |

1. `a date column holds no time: write 2026-09-24, or use a datetime column (not "2026-09-24T14:30").`
2. `a time needs its time zone: write 2026-09-24T14:30:00+02:00, or pass time_zone, e.g. "Europe/Paris" (not "2026-09-24T14:30").`
3. `a number is not read as a date: write 2026-09-24 (not 46289).`
4. `expected a date, e.g. 2026-09-24, or 2026-09 or 2026 if that is all you know (not "09/24/2026").` En CSV, après `2026-09-24` : `or 24/09/2026 (day first)`.
5. `expected a date and time, e.g. 2026-09-24T14:30:00+02:00, or 2026-09-24, 2026-09 or 2026 if that is all you know (not "24/09/26").`

Ambigus : un nombre (`46289` est 2026 ou 2030 selon le tableur), un siècle omis, `4/9/2026` (aussi l'écriture américaine), une heure sans fuseau. Jour d'abord est une règle (HN-E10S01-9), et la réponse la dit : « Read day first: 2 value(s), e.g. 04/09/2026 → 2026-09-04. » L'écran le dit avant l'envoi.

**Le texte rangé l'emporte.** Aucune valeur rangée n'est convertie ni devinée. Une cellule ou une clé envoyée identique au texte rangé désigne ce qui est rangé, même hors type ; la lecture ne vient qu'ensuite. Un export réimporté dans son tableau ne change donc aucune date et ne crée aucune ligne.

- Partout où une fonction prend une clé (`table.write`, `table.delete_rows`, `table.release`, la revue), le texte rangé désigne sa ligne. Le droit se décide d'abord, puis les lignes se lisent, puis la forme se contrôle : une ligne de clé `24/09/2026` s'écrit, se libère, se décide et se supprime.
- Dans un CSV, deux clés qui se lisent au même jour (`24/09/2026` et `2026-09-24`) sont un doublon, refusé avant toute lecture de lignes, comme aujourd'hui. Dans `table.write`, ce sont deux textes, donc deux lignes : rien ne se fusionne.
- L'écran garde son contrôle du fichier entier avant l'envoi. Il ne connaît pas les textes rangés : une date illisible ou deux clés du même jour y arrêtent le fichier, même rangées ainsi ; corriger d'abord la ligne.
- Un instant rangé avec un décalage se compare comme son instant ; rien à normaliser.
- Un texte hors type (`04/09/2026`) se montre tel quel, répond à `ne` et `not_empty`, se trie après les dates. Qui a l'écriture le corrige par `set` ; une clé ne se renomme pas : créer la ligne juste, puis supprimer l'ancienne.

**Fuseau.** Une valeur garde le sien ; sinon seul l'appel le fixe, par `time_zone` (nom IANA) de `table.write` ou `table.import`, et la réponse le dit : « Read in Europe/Paris: 3 value(s). » Un nom IANA seulement : un décalage ou une abréviation hors IANA (`BST`, `IST`, que plusieurs pays écrivent) refuse l'appel. Sans `time_zone`, refus 2 ; un filtre, un ZIP, l'arborescence et le dépôt par lien ne le prennent pas, et leur refus ne le propose pas. L'import à l'écran envoie `Europe/Paris` et annonce « Heures sans fuseau : lues à l'heure de Paris ». Dans un tableau existant, il ajoute de corriger d'abord un fichier qui met le mois d'abord ou dont les heures sont d'un autre fuseau. Au changement d'heure :

- `02:30 happens twice on 2026-10-25 in Europe/Paris: write 2026-10-25T02:30:00+02:00 or 2026-10-25T02:30:00+01:00.`
- `02:30 does not exist on 2026-03-29 in Europe/Paris: the clock goes from 02:00 to 03:00.`

**Filtres.** Une valeur couvre une durée (un instant, aucune), et **une cellule répond quand tout ce qu'elle peut désigner répond** : `gte`, rien avant le début de la borne ; `lte`, rien après sa fin ; `gt`, tout après ; `lt`, tout avant ; `eq`, `gte` et `lte` ; `in`, un des `eq` ; `ne`, le contraire d'`eq`, vides compris.

| Cellule | face à `2026-09-04` | face à `2026-09` |
|---|---|---|
| `2026-09-04` | `eq`, `gte`, `lte` | `eq`, `gte`, `lte` |
| `2026-09` | `ne` seul | `eq`, `gte`, `lte` |
| `2026-10` | `gt`, `gte`, `ne` | `gt`, `gte`, `ne` |

**Une cellule incertaine se dit.** `2026-09` n'est ni avant ni après le 4 septembre : compter « avant » puis « après » perdrait la ligne sans bruit. `table.rows`, `table.aggregate` et `table.claim` comptent donc, après les autres clauses, les lignes qu'une borne ne sait pas classer, quand il y en a : « 3 row(s) left out: echeance is not precise enough to compare with 2026-09-04: Mairie de Valbrune, … », dix clés au plus, et en champ (`left_out`) ; une phrase par colonne et borne, chaque ligne comptée à la première qui ne sait pas la classer. L'écran le dit au pied, comme la vue d'un tableau dans une page.

Face à une heure, un jour, un mois ou une année se lit en UTC, côté cellule comme côté borne, et le tri fait de même : deux formes d'un même instant filtrent donc pareil.

**Tri.** Par le début, en UTC, puis la moins précise d'abord : `2026`, `2026-01-01`, `2026-09`, `2026-09-01`. Décroissant : l'inverse. À égalité, la clé croissante.

**Réécrire.** Deux formes d'un même instant : rien n'est écrit. Deux précisions du même jour : deux valeurs, donc une écriture, nommée au compte rendu ; `2026-09-24` n'est pas minuit.

**CSV.** Chaque cellule se lit seule, formes mêlées admises ; un refus arrête l'appel et cite dix cellules au plus (ligne, colonne, valeur). À la création, une colonne devient `date` si tout s'y lit et qu'un jour au moins y figure, `datetime` avec un instant au moins ; sans fuseau, elle reste un texte, et la réponse de `table.import`, du dépôt par lien ou du ZIP le dit en la nommant, hors la clé, qui ne peut pas être `datetime`. « Convertir en tableau de données » (un tableau simple d'une page) la laisse aussi en texte, sans le dire. Une heure double ou absente n'en fait pas un texte : elle est refusée.

**Ailleurs.**

- **Clé** : en CSV, `24/09/2026` et `2026-09-24` désignent la même ligne, sauf si l'un des deux est rangé tel quel ; `2026-09`, une autre.
- **Agrégat** : `group_by` réunit deux formes d'un même instant, pas deux précisions.
- **Note d'une écriture** : un mois ou une année déjà rangés ne sont pas signalés comme une valeur à corriger.
- **Écran** : aucune cellule ne s'y modifie ; une borne de l'adresse que le champ de saisie ne sait pas montrer (un mois, une année, un jour en `datetime`) se lit dessous, et reste tant qu'aucune autre n'est saisie ; une heure double ou absente n'y filtre pas, et il le dit.
- **Archive** : à l'identique. **Arborescence JSON** : des valeurs rangées, donc seules les quatre formes et un instant avec décalage ; `04/09/2026` est refusé et nommé. **ZIP** : des CSV, à leurs règles.
- **Version précédente** : elle refuse une forme nouvelle, écrite ou transférée (en ZIP, le fichier, ou une colonne neuve en texte) : un mois, une année, ou un jour seul dans une colonne `datetime`. Elle doit la lire avant qu'on l'écrive : lots 3 et 4 dans deux versions servies l'une après l'autre. Un hôte qui saute la première perd ce retour : la note de version du lot 4 le dit. Au retour, le texte rangé l'emporte : la clé `2026-09` désigne encore sa ligne.

**Lots** ; un refus ne propose que ce que son lot lit :

1. Les formes qui donnent une valeur déjà connue, le texte rangé qui l'emporte (toutes les fonctions à clé), un texte hors type montré tel quel, à l'écran et sur la page publique.
2. `time_zone`, l'annonce à l'écran, le changement d'heure.
3. Formes nouvelles lues (mois, année, jour seul en `datetime`) : filtres et lignes incertaines, tri, groupes, affichage.
4. Une version servie plus tard, ces formes écrites.

Les lots 1 à 3 ne rangent aucune forme nouvelle. Le lot 4 change ce qu'une cellule peut contenir : décidé par le responsable du dépôt, il reste à faire.

Peut attendre : `time_zone` dans un filtre ; `2026/09/24`, `24.09.2026`, jusqu'à un fichier réel. Ne se fait pas : un nombre, un mois en lettres, un groupe par mois, un geste qui normalise une colonne (un texte hors type demande un jugement par ligne), un ordre jour et mois qui suit la langue de l'organisation (un fichier ne change pas de sens avec un réglage).

### Provenance

- H94 : chaque cellule porte sa provenance (`origin`, `by`, `ctx?`, `at`, `comment?`, `link?`, `imported?`, `host?`, `worker?`) ; `host` est la signature du client MCP du `ctx`, `worker` le travailleur du bail (E11-S01) ; une valeur changée perd `comment` et `link`, une valeur identique ne change rien.
- E07-S02 N21 : la provenance d'une cellule écrite par un assistant est `{ origin, by, ctx, at }`, `ctx` étant le code de la conversation (nul sans code). HN-E11S01-5 : `host` et `worker` se rangent à l'écriture ; `host` est la signature de `ctx.host` telle que rangée.
- HN-E10S01-22 : la provenance `import` passe par `RowActor.origin` : toute cellule écrite par un import, clé et état d'entrée d'une file compris, porte `origin: "import"` ; le commentaire va aux valeurs posées.

### File de travail : mémoire de service et plafond de reprises

La base, le service et l'écran sont codés ; le plafond propre à un tableau reste à faire (§ Écart avec le code). La réservation elle-même (baux, quota, droits, revue) reste dans [file de travail et revue](file-de-travail-et-revue.md).

**Règles.**

- **Ordre** : un seul rang, la date du dernier service ou, pour une ligne jamais servie, celle de sa création ; la plus ancienne d'abord ; à égalité, `updated_at` puis la clé. Une ligne relâchée revient donc même si des lignes neuves arrivent sans cesse : elles se rangent derrière elle. Une ligne au bail expiré prend son rang, plus la tête. `table.claim` ne prend pas d'ordre explicite.
- **Mémoire** : chaque réservation pose sa date, l'instant dont part son bail. Relâchement, expiration et écriture la laissent. Aucune fonction ne renouvelle un bail ; un renouvellement, s'il en vient un, ne déplacerait que son échéance.
- **Compteur** : les réservations depuis la dernière écriture, celle en cours comprise. Une écriture le remet à 0.
- **Écriture** : ce qui change la ligne par `table.write`, un import ou une décision de revue, un commentaire ou un lien de preuve compris. Une personne qui remet l'état à « à traiter » par `table.write` fait une écriture : le compteur repart à 0. Une valeur identique ne compte pas, ni un relâchement, même vers un autre état, ni la purge d'une colonne retirée.
- **Plafond** : 3, et il ne se désactive pas : une ligne est servie trois fois sans écriture, pas quatre. Un tableau pourra déclarer le sien par `lifecycle.max_unwritten_claims`, entier de 1 à 20. `lifecycle` se remplace entier : un patch qui omet l'attribut revient à 3.
- **Plafond en deux versions** : la version N, celle du code, applique 3 à tous les tableaux ; elle lit un en-tête qui porte l'attribut, sans s'en servir, et refuse de l'écrire. La version N+1 permet de le déclarer et l'applique. Revenir de N+1 à N ne demande ainsi de modifier aucun tableau : le plafond y redevient 3, et les réglages de l'écran y marchent. Celui de la revue réécrit le cycle sans l'attribut rangé, qui se perd alors.
- **Mise de côté** : une ligne que la file servirait (premier état, ou état de travail au bail expiré) et dont le compteur atteint le plafond. `table.claim` la passe ; ses valeurs, son état et sa révision ne changent pas. Une écriture la remet dans la file, à son rang ; aucun bouton ne le fait à sa place. Un nouveau plafond vaut dès l'appel suivant.
- **Progression** : le plafond n'arrête que les reprises sans écriture. Une ligne écrite à chaque passage revient tant qu'elle répond au filtre et retourne au premier état. Elle en sort par une valeur écrite dans la colonne filtrée, ou par un relâchement vers un autre état. `verified_empty` est une écriture, mais la cellule reste vide pour `empty`.

**En base.** Deux colonnes de `platform.blocks`, à côté du bail, sans reprise de données : au départ, une ligne existante prend le rang de sa création, baux expirés compris.

| Colonne | Type | Lignes existantes et nouvelles |
|---|---|---|
| `last_claimed_at` | `timestamptz`, nul admis | nul : jamais servie, son rang est `created_at` |
| `unwritten_claims` | `integer not null default 0`, `check (unwritten_claims >= 0)` | 0 |

- La mise de côté se calcule (compteur, plafond, état, bail) et ne se range pas : une expiration n'écrit rien en base.
- Index `idx_blocks_node_id_last_claimed_at` : `(node_id, (coalesce(last_claimed_at, created_at)), updated_at, key)`, sur les lignes `row` publiées. Une seule requête lit les candidats ; état, bail et compteur s'y filtrent. La base range, avec ou sans filtre : le service ne retrie pas, ses dates s'arrêtent à la milliseconde et ses textes suivent un autre ordre.
- Sur 50 000 lignes, sous les droits d'une personne, le plan suit cet index, sans tri ; sur quelques milliers, la base peut préférer lire la table et trier en mémoire. Les lignes hors file placées devant sont lues puis écartées ; au pire (file vide), toutes le sont.
- Droits : `update` des deux colonnes à `authenticated`, dont `platform_server` hérite ; pas d'`insert`, une ligne naît jamais servie. Policies et triggers inchangés ; `droits/platform.json` suit.

**Concurrence.** Aucun verrou nouveau.

| Geste | Verrous de lignes, dans l'ordre | Effet sur la mémoire |
|---|---|---|
| `table.claim` | une à une, dans l'ordre de la file ; une ligne tenue est passée, jamais attendue (`skip locked`) | date et compteur + 1, dans la mise à jour qui pose le bail |
| `table.write`, import | une à une, dans l'ordre de l'appel ou du fichier ; attend | compteur à 0, dans la mise à jour de la ligne |
| décision de revue | sa ligne ; attend | compteur à 0 |
| `table.release` | sa ligne ; attend | aucun |
| `table.delete_rows` | ses lignes, en une requête ; attend | la ligne part |

- Les candidats se lisent sans verrou, avant la transaction. Chaque mise à jour est gardée par la révision lue, et tout ce qui change le compteur avance la révision : le compteur lu est le bon, ou rien ne s'écrit.
- Quand une réservation et une écriture se croisent, la première validée l'emporte. La réservation perdante passe à la ligne suivante. Un `table.write` sans `revision` est relu et réappliqué, deux fois au plus, ou sa ligne refusée si une autre personne la tient désormais.
- Les autres écritures perdantes ne se réappliquent pas, et le compteur reste : avec `revision`, la ligne est refusée (`stale_revision`) ; un import est refusé en entier (`conflict`) ; une décision de revue est sautée (`skipped`).

**Ce que rendent les portes.** Une ligne lue gagne deux champs, absents quand ils n'ont rien à dire : `unwritten_claims` (dès 1) et `set_aside`, le motif chiffré : `"3 claim(s) without a write (limit 3)"`. Les textes servis reprennent ce motif.

| Porte | Ce qui change |
|---|---|
| `table.claim` | Chaque ligne servie porte `unwritten_claims`. `left` ne compte plus les lignes mises de côté ; `set_aside_count` les compte, dans la même requête, sur toute la file, sans le filtre. S'il y en a, file vide comprise, `set_aside_keys` donne leurs clés, 10 au plus, dans l'ordre de la file, et le texte ajoute : « Set aside: 2 row(s) claimed too many times without a write: Atelier 2, Atelier 7. A write that changes a row puts it back in the queue. » Au-delà de 10, il finit la liste par « … and 3 more ». |
| `table.release` | Rend `unwritten_claims` et, s'il y a lieu, `set_aside`. Vers le premier état, si le compteur vaut au moins 1, la note devient, sous le plafond : « Note: Atelier 2 goes back to « à traiter » after 2 claim(s) without a write (limit 3). Release it to another state if you are done with it. » ; au plafond : « Note: Atelier 2 is set aside: 3 claim(s) without a write (limit 3). A write that changes a row puts it back in the queue. » Le compteur décide seul : `claim_revision` ne s'écrit plus. |
| `table.rows`, et la ligne actuelle rendue par un refus de `table.write` | Les deux champs, avec la ligne. |
| `table.write`, `table.import`, `table.delete_rows` | Compte rendu inchangé. |
| `table.schema`, `read` d'un tableau | Après la ligne de `table.claim`, avec le plafond en vigueur : « A row is set aside after 3 claim(s) without a write, until a write. » Le cycle rendu par `table.schema` tait un plafond propre déjà rangé : il n'a pas d'effet et ne s'écrit pas. |
| Écran du tableau | Le résumé du pied, sa vue de suivi, compte les lignes mises de côté sous la même recherche et les mêmes filtres (`set_aside_count`, nul sans file) : « Mises de côté : 2 ». Ce nombre est un filtre : un clic ne montre que ces lignes, un second les montre toutes ; l'adresse le porte (`set_aside=1`), à part du `filter` des assistants. Aucun bouton ne remet une ligne en file. La cellule clé dit le motif, à la place du bail : « mise de côté · prise 3 fois sans rien y écrire ». |

Les descriptions servies suivent. Celle de `table.claim` dit le nouvel ordre, le plafond et la **condition de progression**, que l'aide de `filter` reprend : « Filter on a column your processing writes, so that a processed row leaves the filter: e.g. {"contact": {"empty": true}} when you write a contact. verified_empty leaves the column empty: release such a row to another state. A row written but still in the filter comes back each time; only a row claimed too many times without a write (3 by default) is set aside. » Le défaut de `filter` devient « the rows served least recently, a new row ranking by its creation ». Celle de `table.release` dit qu'un relâchement n'est pas une écriture et, comme la note de version :

> Une ligne prise trois fois sans rien y écrire est mise de côté, et le tableau le dit. Si vous repassez régulièrement sur les mêmes lignes, faites écrire à l'assistant la date et l'heure de son passage : réécrire la même valeur n'est pas une écriture.

**Copier, sortir, entrer, effacer.**

- **Duplication** : la copie part de zéro, comme pour le bail ; `duplicate_subtree` nomme ses colonnes et ne change pas. Le plafond suit l'en-tête.
- **CSV et transfert d'arborescence** : ni la mémoire ni le compteur ne sortent. Un plafond propre déjà rangé ne sort pas non plus : l'import le refuserait. À la version N+1, il suivra l'en-tête du transfert JSON, qu'une plateforme plus ancienne refusera alors. Un CSV n'en porte pas. À l'import, une ligne nouvelle part de zéro ; une ligne changée remet son compteur à 0 et garde sa date.
- **Archive d'une organisation** : les deux colonnes partent et reviennent avec la ligne. L'import lit 0 quand le compteur manque : une archive de la version précédente reste lisible.
- **Effacement** : une ligne supprimée part avec sa mémoire, et la même clé recréée part de zéro. L'effacement d'une personne vide `claimed_by_user` et laisse la date et le compteur, qui ne nomment personne.

**Base migrée, paquet précédent.** La migration ne fait qu'ajouter et s'applique avant que le nouveau code serve. Elle tient en une transaction : lectures et écritures de `blocks` attendent que l'index soit créé. `SET LOCAL lock_timeout = '5s'` : si le verrou ne vient pas en 5 secondes, rien n'est changé et elle se rejoue.

Durée de toute la migration, contrôle de la contrainte compris, sur des lignes inventées d'environ 1 Ko (Postgres 16, 3 cœurs, 3 Go, médiane de trois passages) :

| Lignes de `blocks` | Durée |
|---|---|
| 50 000 | 0,06 s |
| 200 000 | 0,2 s |
| 500 000 | 0,45 s |

La durée suit le nombre de lignes. Avant la mise en ligne, le nombre de lignes de la base visée se compare à ce tableau ; au-delà, la mesure se refait à ce volume, toujours sur des lignes inventées.

- Le paquet précédent réserve, écrit, rend et importe sur la base migrée comme avant ; il ne tient ni la date ni le compteur.
- Le passage se fait d'un trait : tant que les deux versions servent ensemble, une écriture du paquet précédent ne remet pas le compteur à 0, et la ligne peut rester de côté jusqu'à la prochaine écriture du nouveau.
- Retour en arrière de N+1 à N : aucun tableau à modifier. De N à la version d'avant : aucun non plus, puisque N n'a laissé écrire l'attribut nulle part.
- `org export` du paquet précédent refuse une base aux colonnes inconnues, et son `grants check` y voit deux droits en trop : règle commune, paquet et base à la même version.

### Importer et exporter (CSV et markdown)

Le markdown et le CSV sont des gestes d'import et d'export vers la page et le tableau, pas des types de contenu ([pages et blocs](pages-et-blocs.md)). La lecture, la déduction et le contrôle d'un CSV (`schemas/csv.ts`, `csv-cells.ts`) se jouent à l'écran avant l'envoi et se rejouent dans le service sur chaque lot.

- D120 et D150 : `table.import` (ou l'écran) qui crée un tableau n'exige que l'écriture sur le parent, comme `write` ; l'import crée et publie l'en-tête, puis écrit les lignes ; sans l'écriture, `forbidden` avec à qui s'adresser ; importer dans un tableau existant demande l'écriture.
- HN-E10S01-21 : une création (écran, `table.import`, conversion) décide les droits, contrôle tout le lot, crée et publie le tableau par le service de `write`, puis écrit les lignes en une transaction ; toute erreur levée après la création (relecture du tableau, lecture de son équipe, refus ou panne du lot) porte `details.created` et le dit (« The table <chemin> was created and published, but none of these rows was written… »), une erreur sans code devenant `internal` ; « Reprendre » remplit ce tableau sans `create`, un refus portant `details.created` n'essaie pas l'adresse suivante, et la conversion garde par rangée le tableau d'un premier lot refusé (`convertis`, `use-envois.ts`).
- HN-E10S01-4 : `table.import` prend 40 000 caractères par appel ; un gros CSV s'envoie en morceaux qui reprennent chacun la ligne d'en-tête et fusionnent sur la clé ; pas de clé générée par `call`. HN-E10S01-20 : cette borne est une constante à côté du schéma (`IMPORT_CSV_MAX`), dite par sa description et contrôlée par l'adaptateur en `too_large` (un `.max` Zod rendrait `invalid_arguments`).
- HN-E10S01-19 : sur un tableau existant, `key`, s'il est donné, doit nommer sa clé, sinon refus ; les colonnes inconnues, nommées deux fois ou l'état d'une file sont ignorées et listées dans la réponse (texte et champs), comme à l'écran. HN-E10S01-5 : la colonne d'état d'une file est ignorée à l'import : elle ne change que par `table.claim`, `table.release` et la revue.
- HN-E10S01-7 : 5 000 lignes au plus par import et par export, la borne des lectures filtrées (`FILTERED_ROWS_MAX`). HN-E10S01-8 : à l'écran, lots de 500 lignes par requête (`POST tables/import`), sous la coupure de 4,5 Mo de Vercel (`uploads-patterns.md § La limite de 1 Mo décide de l'architecture`) ; 5 Mo au plus par fichier lu.
- HN-E10S01-1 : le fichier se lit dans le navigateur, sans stockage ; un import ne garde pas le fichier d'origine (le joindre est le geste de [fichiers et stockage](fichiers-et-stockage.md)).
- Un tableau créé par un import garde l'en-tête de chaque colonne comme son `label` quand cet en-tête, sans ses blancs de bord, diffère du nom tiré de lui (« Montant estimé » pour `montant_estime`) et tient de 1 à 100 caractères ; un en-tête égal au nom, vide ou plus long n'en pose aucun, la colonne `ligne` générée non plus. La règle vit dans `inferTable` (`schemas/csv-cells.ts`), qui reçoit l'en-tête : l'écran, `table.import`, le dépôt par lien, le transfert d'une arborescence et la conversion d'un tableau simple tirent les mêmes colonnes d'un même fichier. Un type choisi à l'écran garde le libellé. Un import dans un tableau existant ne touche pas aux libellés.
- HN-E10S01-3 : la colonne `enum` n'est jamais déduite (trop d'erreurs sur un échantillon) ; on la choisit dans le dialogue. HN-E10S01-9 : dates `JJ/MM/AAAA` lues jour d'abord, jamais mois d'abord. HN-E10S01-28 : un nombre qui commence par un zéro suivi d'un chiffre (`01000`) n'est pas un nombre (une colonne de codes postaux reste un texte) ; l'apostrophe d'un export se retire aussi devant une tabulation ou un retour chariot.
- HN-E10S01-29 : la clé proposée est la première colonne `text`, `number` entière, `email` ou `date` dont les valeurs sont présentes et distinctes une fois lues (`29/09/2026` et `2026-09-29` sont la même clé, rangée `YYYY-MM-DD`) ; une colonne où un nombre porte une virgule ou un point décimal n'est jamais proposée ; `url` se nomme par `key` seulement.
- HN-E10S01-23 : le dépôt d'un `.csv` sur un tableau existant enveloppe son corps (`ui/tableau/tableau-du-noeud.tsx`), vide compris, avec « Importer un fichier… » pour le clavier ; `grille.tsx` n'est pas touché (D140, [écrans d'un contenu](ecrans-d-un-contenu.md)).
- HN-E10S01-25 : « Convertir en tableau de données » (un tableau simple d'une page) crée `<page>/<segment du titre>`, puis `_2`… (cinq essais) ; les cellules sont prises telles quelles (barres échappées et `<br>` gardés).
- HN-E10S01-18 : `GET nodes/export` et `GET tables/export` ne sont pas journalisés, comme toute lecture : aucune ligne de journal, `exportNode` et `exportTable` ne calculent ni cible ni équipe ; l'export reste borné à 5 000 lignes et décidé par la lecture (confirmé par JB, D138, [journal et retours](journal-et-retours.md)).
- HN-E10S01-11 : le `.md` d'une page (`pageMarkdown`) et son inverse (`readPageMarkdown` : titre, résumé, morceaux d'un import) vivent dans `schemas/blocks-render.ts`, exportés par `./schemas` ; `server/nodes/export.ts` les importe. HN-E10S01-12 : `slugOf`, `OP_TEXT_MAX`, `PAGE_MAX` (`schemas/nodes.ts`), `instantOf`, `maxLengthOf`, `COLUMN_TEXT_MAX` et `ROW_KEY_MAX` (`schemas/tables.ts`) vivent dans `schemas/`, réexportés à leur ancienne place (`segments.ts`, `limits.ts`, `meta.ts`) : l'écran et le service appliquent la même règle ; `segmentOf` et `columnNameOf` reposent sur `slugOf`.
- HN-E10S01-13 : `kept_as_text` compte les constructions d'un `.md` gardées en texte (bloc `code` ou paragraphe) : `call` ou `reference` mal formés, clôture jamais fermée, titre de plus de 200 caractères, source d'image trop longue, tableau hors bornes, résumé de repli refusé, bloc que le schéma refuse encore ; les formes ramenées (`#` en titre de niveau 1, liste coupée ou ramenée au troisième niveau, repli dans un repli, `---` en séparateur, `mermaid` vide retiré) ne comptent pas.
- HN-E10S01-14 : en mode tolérant (collage, `.md` importé) : un texte sans marque dans une sous-liste devient un élément ; puces et numéros mêlés gardent la forme du premier élément ; un repli jamais fermé court jusqu'à la fin ; un résumé trop long est coupé à 200 caractères ; un résumé refusé laisse la ligne `<details>` en texte (compté) ; un bloc de plus de 100 000 caractères reste refusé. HN-E10S01-15 : un `call` ou une `reference` mal formés deviennent un `code` sans mot de tête ; une clôture jamais fermée garde son mot de tête, sauf `call`, `reference` et `mermaid`.
- HN-E10S01-16 : les morceaux d'un `.md` importé partent en `insert_after` sans bloc, du dernier au premier, dans une seule requête : `append` exige une section, qu'une page neuve n'a pas.
- HN-E10S01-17 : l'encart « N éléments conservés en texte » d'un `.md` importé vit dans le retour du rail : le message s'écrit dans sa région `role="status"`, montée vide, quand la page importée devient l'adresse ouverte, et l'encart visible (`role="note"`) part avec son état quand une autre adresse s'ouvre ; après un collage ou un dépôt dans l'éditeur, le compte va dans son annonce (`role="status"`).
- HN-E10S01-24 : le « ⋯ » d'un Contexte offre « Télécharger en .md », son seul geste (confirmé par JB, D139).
- HN-E10S01-26 : `server/tables/import.ts` lit `nodes/write` par un import dynamique : sans lui, le registre du catalogue, qui importe `table.import`, forme un cycle (registre, `write`, publication, contrôle des procédures, registre).
- HN-E10S01-27 : la phrase d'AC-c2 sur le markdown est écrite telle que l'AC la cite (« with write »), sans le préfixe de l'organisation.

## Décisions et alternatives écartées

- **Une seule forme de ligne, `null` refusé** (H92, H93, D49) : les sentinelles et le `null` qui efface d'Oto rendaient une écriture ambiguë ; on vide par `clear`, on déclare un vide vérifié par `verified_empty`.
- **`create_only` plutôt qu'une clé auto-incrémentée** (D132, FB-0001) : la clé reste une valeur métier, l'assistant apprend par `conflict` que la ligne existe déjà.
- **Créer un tableau demande l'écriture sur le parent** (D150, 2026-09-29) : remplace la gestion qu'exigeait D120 (et HN-E10S01-2), alignée sur `write` depuis la publication directe (D135).
- **Clé en `date`** (HN-E10S01-29, FB-0014) : la liste fermée des types de clé (`text`, `email`, `url`, `number`) excluait une colonne de jours ; `datetime` reste écarté (un instant n'est pas une clé lisible).
- **Pas de `.max` Zod sur le CSV de `table.import`** (HN-E10S01-20) : il rendrait `invalid_arguments` au lieu de `too_large`, qui dit d'envoyer par morceaux.
- **Pas d'`enum` déduit, pas de date mois d'abord** (HN-E10S01-3, HN-E10S01-9) : la déduction sur un échantillon se trompe trop souvent ; les organisations de la V1 écrivent les dates jour d'abord.
- **Une clé répétée dans un appel fusionne, et le dit** (2026-10-06) : écarté, le refus de l'appel entier, règle de l'import CSV et correctif d'oto 1 ; écartée aussi, la fusion muette d'avant, qui comptait les lignes envoyées et non les lignes écrites. Une contradiction sur une colonne reste refusée : la fusion ne choisit jamais entre deux valeurs.
- **Pas de type liste** (2026-12-31) : un journal de longueur libre se tient dans un second tableau, une ligne par entrée. Exemple, une file d'appels : le tableau des contacts, et celui des appels (contact, date, auteur, issue). L'ajout est une création de ligne, atomique avec `create_only` ; le compte par jour ou par auteur se lit par `table.aggregate`, avec `where` et `group_by`. Écarté : une colonne liste, avec ses opérations d'ajout et de retrait et un comptage par élément à apprendre à chaque lecteur.
- **Calcul dans le service plutôt qu'en SQL** (E07-S01 N6) : la colonne d'état et les types sont propres à chaque tableau ; la borne de 5 000 lignes garde le coût.
- **Mémoire de service et plafond de la file** (2026-12-31). Écartés, avec leur prix :
  - `updated_at` seul : toute écriture déplace la ligne, et une réservation ne s'y distingue pas d'une correction.
  - « Jamais servie d'abord » : tant que des lignes neuves arrivent, une ligne relâchée ne reviendrait pas.
  - Garder les baux expirés en tête : une ligne qui n'aboutit pas passerait avant les autres jusqu'au plafond.
  - Une table à part : une jointure à chaque réservation, aucun index commun pour l'ordre, une seconde ligne à verrouiller, des policies de plus. Le prix des deux colonnes : un index de plus à tenir sur `blocks`, et leur présence sur des blocs qui ne sont pas des lignes.
  - Ranger dans `data` ou `provenance` : ni ordre par index ni type contrôlé, et des données de service mêlées à celles de la ligne.
  - Une mise de côté rangée (colonne ou état du cycle) : il faudrait une tâche pour la poser à l'expiration et la recalculer à chaque changement de plafond ; un état toucherait aux données. Le prix du calcul : aucune date de mise de côté, et relever le plafond remet des lignes dans la file.
  - Un trigger qui tient le compteur : il servirait aussi le paquet précédent, mais devrait deviner en base ce qui est une écriture ; le service le sait.
- **Dates et instants** (2027-01-01, décidé par le responsable du dépôt). Écartés, avec leur prix :
  - Une date à barres lue aussi par `table.write` : un assistant qui recopie une date américaine l'écrirait à l'envers, et la ligne resterait fausse. Le prix du refus : un second appel, et deux listes de formes.
  - UTC supposé : « 14:30 » écrit à Paris se lirait 16:30, sans que rien ne le montre. Le prix du refus : un second appel.
  - Un fuseau par colonne, tableau ou organisation : un réglage de plus, appliqué sans se voir. Le paquet n'en a aucun : écrans à l'heure de Paris, base en UTC.
  - La précision dans un champ à part : deux choses à accorder, et rien en CSV.
  - Comparer par le seul début : `lte 2026-09` perdrait le 15 septembre. Le prix : une cellule incertaine ne répond ni à `lt` ni à `gte`.
  - Un jour lu au décalage de la borne : deux formes d'un même instant filtreraient autrement. Le prix d'UTC : `2026-09-24` ne répond pas à `lt 2026-09-25T00:00+02:00`, qui est 22:00 UTC la veille.
  - L'écran qui laisse le service juger les dates lot par lot : un refus viendrait après des lignes écrites, ou un tableau créé. Le prix : un fichier portant une date rangée hors type se corrige avant de repasser par l'écran.
  - Une migration des valeurs rangées : elle déciderait à la place d'une personne.

## Sécurité et confidentialité

- Lire un tableau exige la lecture, écrire l'écriture, décidées par le service ([droits d'accès](droits-d-acces.md)) et, pour l'écriture, reprises en base depuis `20261021120000` (`blocks_*_writer` : ajouter, modifier ou supprimer une ligne exige l'écriture du tableau, sous la session de l'appelant comme sous celle du serveur ; jugée une fois par tableau et par instruction depuis `20261021180000`, `blocks_write_guard`) ; la lecture aussi depuis `20261021130000` (`blocks_select_level` : lire une ligne exige la lecture du tableau, calculée une fois par instruction pour les tableaux lisibles de l'appelant) ; l'export est décidé par la lecture et borné à 5 000 lignes.
- La provenance nomme qui a écrit (nom du membre, « former member » ensuite) et par quel client ; un commentaire ou un lien de preuve ne survit pas à une valeur changée (H94).
- Un CSV est contrôlé deux fois : à l'écran avant l'envoi, puis dans le service sur chaque lot.

## Écart avec le code

- M77 : une panne de la relecture du propriétaire que `writeNode` fait après `publish_node` fait sortir `createTable` sans `details.created`, le tableau déjà publié (HN-E10S01-21).
- M78 : les 5 000 lignes d'un `table.import` s'écrivent une requête à la fois ; un import complet reste à mesurer contre `maxDuration`.
- M56 : deux `table.write` qui prennent les mêmes lignes dans des ordres contraires peuvent s'interbloquer ; écrire les lignes d'un appel dans un ordre commun.
- File de travail (§ File de travail : mémoire de service et plafond de reprises), ce qui reste à coder : la version N+1, qui laisse un tableau déclarer `lifecycle.max_unwritten_claims`, l'applique, et le garde quand l'écran change le réglage de la revue.
- L'ancien index `idx_blocks_node_id_updated_at_key`, que l'ordre de la file est seul à lire, se retire une version plus tard, quand le paquet précédent ne sert plus.
- Dates et instants : reste le lot 4, écrire un mois, une année, un jour seul en `datetime`. D'ici là, seul le refus d'un filtre propose ces formes (4 et 5), jamais celui d'une écriture ; en `datetime`, le refus 3 propose `2026-09-24T14:30:00+02:00`, un jour seul ne s'y écrivant pas.

## Questions ouvertes

Aucune à ce jour.

## Historique

- 2026-09-29 : version 1.0.0 publiée avec les tableaux de la V1 (en-tête typé, `table.schema`, `rows`, `aggregate`, `write`, provenance, garde de révision) — décidé par JB (fiche D49 ; stories E07-S01, E07-S02, E07-S04).
- 2026-09-29 : `create_only`, colonne obligatoire stricte, recherche `q` par mots, révision servie par `table.schema` — décidé par JB (fiche D132 ; story E11-S01).
- 2026-09-29 : import et export CSV, `table.import`, création au niveau écriture du parent, exports sans journal — décidé par JB (fiches D120, D150, D138, D139 ; story E10-S01).
- 2026-09-30 : une colonne `date` peut porter la clé ; `match: "any"` de `table.rows` — décidé par JB (FB-0014, HN-E10S01-29 ; story E11-S19).
- 2026-10-01 : refonte en document de conception vivant, qui reprend H90 à H97, H100, P24, D49, D120, D132, D150 et les choix des stories E07-S01, E07-S02, E07-S04, E10-S01, E11-S01 — décidé par Alexis, accord de JB.
- 2026-10-06 : une clé répétée dans un même `table.write` fusionne avant écriture, le compte rendu le dit, une contradiction refuse l'appel — décidé par Alexis, à valider avec JB.
- 2026-10-20 : écrire les lignes d'un tableau exige aussi en base l'écriture du tableau (`20261021120000`) ; un import de 5 000 lignes mesuré avant et après — décidé par Alexis (source : revue des policies de `blocks`).
- 2026-10-21 : lire les lignes d'un tableau exige aussi en base la lecture du tableau (`20261021130000`), mesurée avant et après sur un tableau de 5 000 lignes — décidé par Alexis le 20/10 (source : revue des policies de lecture).
- 2026-11-27 : libellé déclaré d'une colonne (`label`), affiché par l'écran à la place du nom (#225) — demandé par JB dans l'issue.
- 2026-11-30 : tout import qui crée un tableau tire le libellé de chaque colonne de l'en-tête du fichier (`inferTable`) ; la grille de l'écran d'un tableau montre ses en-têtes en casse de phrase, les autres tableaux du design system gardent la mono capitales — décidé par JB (source : arbitrage relayé par le pilote du lot).
- 2026-12-30 : la fusion d'une clé répétée dans un `table.write` est dans le code ; l'import CSV garde son refus des doublons (source : ticket du chantier).
- 2026-12-31 : pas de type liste, un second tableau suffit (#50) — décidé par le responsable du dépôt.
- 2027-01-01 : file de travail, mémoire de service et plafond de reprises sans écriture, conception seule ; un seul rang pour l'ordre, plafond ouvert en deux versions, borne 20, ni ordre explicite ni bouton de remise en file — décidé par le responsable du dépôt (source : ticket du chantier).
- 2027-01-01 : la mémoire de service et le plafond de 3 sont dans le code, base et service (`20270101120000`) ; l'écran et la version N+1 restent à faire (source : ticket du chantier).
- 2027-01-01 : l'écran du tableau dit les lignes mises de côté (compte et filtre au pied, motif dans la cellule clé) ; reste la version N+1 (source : ticket du chantier).
- 2027-01-01 : dates et instants, conception seule, revue : dates à barres en CSV seulement, heures sans fuseau d'un fichier lues à l'heure de Paris à l'écran, lignes incertaines comptées ; lots 1 et 2 acceptés, lots 3 et 4 à décider. Ce document se découpe ensuite : la file de travail et les dates, chacune dans le sien (source : ticket du chantier).
- 2027-01-01 : dates et instants, le lot 1 est dans le code ; restent les lots 2 à 4 (source : ticket du chantier).
- 2027-01-01 : dates et instants, le lot 2 est dans le code (`time_zone`, changement d'heure, annonce à l'écran) ; restent les lots 3 et 4 (source : ticket du chantier).
- 2027-01-01 : dates et instants, lots 3 et 4 acceptés : une valeur se range en ISO à sa précision (année, mois, jour, instant), et l'affichage en est distinct ; pas d'instant pour un jour seul, qui changerait de jour avec le fuseau — décidé par le responsable du dépôt (source : ticket du chantier).
- 2027-01-01 : dates et instants, le lot 3 est dans le code (mois, année et jour seul lus : filtres, lignes incertaines, tri, affichage) ; reste le lot 4, dans une version servie plus tard (source : ticket du chantier).
