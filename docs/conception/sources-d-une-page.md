# Sources d'une page

- **Statut** : validé avec Alexis le 31/12/2026, réalisé en base, à l'écriture par `write`, à la lecture par `read`, à l'import d'un `.md`, au transfert d'une arborescence et à l'écran
- **Dernière révision** : 2026-12-31

## Résumé

Une page dit d'où elle vient : 20 sources au plus, chacune un fichier de l'organisation, une adresse `https://` ou une autre page, avec un libellé et une date facultatifs. Elles s'écrivent par la clé `sources:` du frontmatter et vivent dans une table à part, `platform.citations`.
Une source que le lecteur n'a pas le droit de lire ne montre ni titre, ni chemin, ni nom de fichier, ni libellé, ni date : seul leur nombre est dit. Qui réécrit la page sans pouvoir lire une de ses sources ne peut ni la voir, ni la perdre : une source ne part que si on la nomme.

## Contexte

Un compte rendu de réunion naît d'une transcription. Son chemin s'écrit aujourd'hui en texte libre, en tête de page : rien ne le distingue d'un autre lien, et on ne retrouve pas ce qui en dépend. La provenance d'un bloc dit qui a écrit et quand, jamais d'après quoi ; l'origine d'un fichier part du fichier ([fichiers et stockage](fichiers-et-stockage.md)). Trois faits du code cadrent la conception :

- Le frontmatter n'est pas gardé : `set_markdown` n'en lit que `sources:` et écarte le reste, les imports de `.md` n'en tirent que le titre, le résumé et les sources (le genre aussi, à l'import d'une arborescence), et `read` n'en rend aucun.
- Une écriture passe par un brouillon, que toute personne qui écrit la page peut lire et publier.
- Un lien `[[…]]` garde le chemin écrit et se montre « no target » à qui ne lit pas la cible : ce chemin est déjà dans le corps de la page. Une source n'y est pas : la montrer ainsi la révélerait.

## Objectifs et non-objectifs

- Dire, ouvrir et retrouver les sources d'une page, d'une procédure ou d'un Contexte ; savoir quelles pages citent une source. Ne jamais révéler une source à qui ne la lit pas, par aucune porte.
- Hors objectif : la source d'un bloc ou d'une phrase. Ce lot leur laisse la table, à laquelle une colonne de bloc pourra s'ajouter, et la règle de droit. Hors objectif aussi : les sources d'un tableau, un fichier désigné par un compte de connecteur, l'édition des sources à l'écran, le nombre de citations sur la carte d'un fichier.

## Conception

### La table

```sql
create table platform.citations (
  id             bigint generated always as identity primary key,
  org_id         uuid not null references platform.orgs(id) on delete cascade,
  node_id        uuid not null references platform.nodes(id) on delete cascade,  -- la page qui cite
  state          text not null check (state in ('published', 'draft')),
  position       smallint not null check (position between 1 and 20),
  target_node_id uuid references platform.nodes(id) on delete cascade,
  target_key     text check (char_length(target_key) between 1 and 500),
  target_file_id uuid references platform.files(id) on delete cascade,
  target_url     text check (target_url ~ '^https://' and octet_length(target_url) <= 500),
  label          text check (btrim(label) <> '' and char_length(label) <= 200),
  dated_on       date,
  check (num_nonnulls(target_node_id, target_file_id, target_url) = 1),
  check (target_key is null or target_node_id is not null),
  check (target_node_id is distinct from node_id),
  unique (node_id, state, position) deferrable initially deferred,
  unique nulls not distinct (node_id, state, target_node_id, target_key, target_file_id, target_url)
);
```

- Un index partiel par cible (`target_node_id`, `target_file_id`, et `org_id, target_url`), et un sur `org_id`. L'unicité sur `position` borne la liste à 20 en base. `org_id` est l'organisation de la page qui cite ; les fonctions ci-dessous refusent une cible d'une autre organisation. Aucune colonne de personne : qui a publié est déjà dans la version de la page.
- `state` suit `platform.blocks` : `open_draft` copie les lignes publiées en brouillon, `publish_node` remplace les publiées par celles du brouillon, `discard_draft` retire le brouillon. Leurs signatures ne changent pas.

### Les droits

- **Règle** : une source se lit si on lit la page qui cite (au niveau écriture pour un brouillon) **et** sa cible : la page citée, ou la page qui porte le fichier, hors corbeille. L'auteur d'un fichier n'y a pas de passe-droit. Une adresse `https://` n'a pas de droits ici : qui lit la page la lit. Le serveur ne l'ouvre jamais : ni titre, ni aperçu.
- **Dans le service**, d'abord : `nodeLevels` sur les pages citées et sur celles des fichiers, en un lot, avant toute réponse.
- **En base**, la même règle : la policy de lecture de `citations` exige `node_level_for` sur les deux côtés, là où celle de `links` ne regarde que la page source. `authenticated` ne reçoit que `select`.
- **Deux fonctions `security definer`**, qui reprennent le niveau de leur service :
  - `hidden_citations(p_node, p_state)` rend le nombre de lignes que l'appelant ne lit pas, et rien d'autre ;
  - `set_citations(p_node, p_set, p_remove)` pose et retire, dans le brouillon, les seules cibles nommées, que l'appelant doit lire ; elle garde toutes les autres lignes, avance le tampon du brouillon et le rend. Elle passe dans la transaction de l'écriture : la publication compare ce tampon-là.

### Écrire

```yaml
---
sources:
  - "[[reunions/2026_12_10_comite|Transcription brute]] (2026-12-10)"
  - "[Notes de séance](/f/3f2b8c1e-5d0a-4c6b-9a57-0c1d2e3f4a5b)"
  - "https://drive.example.com/d/abc"
---
```

- `set_markdown` lit cette clé, guillemets facultatifs. Un texte réduit à un frontmatter qui porte `sources:` change les sources sans toucher au corps. Les autres opérations et l'éditeur de l'écran laissent les sources telles quelles.
- **Ce que l'assistant en lit** : les descriptions de `write` et de `read` touchent leur plafond de 1 000 caractères. La clé se dit donc dans le contrat `write.table`, dans `node.write_many` et dans l'aide « Pages and blocks ».
- **Aucune source ne part par omission.** Une entrée ajoute sa cible à la suite, ou remplace le libellé et la date d'une cible déjà citée ; un libellé égal au nom du jour n'est pas gardé, pour qu'une ligne recopiée de `read` ne fige pas un titre. `"remove [[chemin]]"`, ou la même forme avec un fichier ou une adresse, retire la sienne. Toute source non nommée reste, lisible ou non, et la réponse le dit : `sources: 1 added, 1 updated (was …), 1 removed (…), kept: [[…]], 1 not accessible to you`.
- **Un en-tête qui porte `sources:` sans se lire est refusé** ; il entrait avant dans le corps, en texte. Une clé qui ne liste pas des sources (`sources: 3`, `- Rapport INSEE 2024`) l'est aussi. Le refus dit de retirer la clé si elle a un autre sens, ou de laisser une ligne vide après `---` si c'est un séparateur. La marque d'ordre des octets d'un fichier (BOM) est ôtée avant la lecture.
- **Un libellé** perd ses caractères invisibles, comme un texte collé.
- **Une seule clé `sources:` par appel** : deux `set_markdown` qui en portent une, dans le même `write`, sont refusés.
- **Une cible que des lecteurs de la page ne lisent pas**, Privée ou non, avertit l'auteur : ils verront qu'une source existe. L'avertissement ne nomme personne et ne dit pas combien ils sont.
- **Refus, avant toute écriture**, chacun désignant l'entrée par son rang, sans recopier sa valeur :
  - une page ou un fichier inconnu, illisible, à la corbeille, en transit ou pas encore prêt : `Source 2 is not available.`, la même phrase pour tous ;
  - une forme inconnue, une clé sans valeur, `sources: []`, la page elle-même, une cible nommée deux fois, le retrait d'une cible lisible que la page ne cite pas, une date qui n'existe pas, un libellé de plus de 200 caractères ;
  - plus de 20 sources, celles qu'on ne lit pas comprises : le refus en dit le nombre ;
  - une adresse qui n'est pas en `https`, qui dépasse 500 octets une fois encodée en ASCII (`new URL().href`, la forme gardée et cherchée), qui porte des identifiants, ou qui mène à un domaine de l'organisation, écrit avec un point final compris : elle échapperait aux droits. Seule `https://<domaine>/f/<id>`, que `read` sert, est lue comme un fichier.
- Un ancien chemin de page est suivi ; une clé `#…` sans bloc avertit, comme un lien. **À la publication, aucun refus de plus** : le droit se juge quand la source s'écrit. Si une autre personne publie le brouillon sans lire une source, la source est publiée et reste cachée pour elle.

### Lire

`read` ajoute deux lignes après `links out`, chacune absente quand elle est vide ; avec `draft: true`, les sources sont celles du brouillon, ou de la page publiée quand aucun brouillon n'est ouvert. La seconde montre 20 pages, puis « … and N more », comme `links in`, avec le nom de `citation.cited_by`.

```
sources (3): [[reunions/2026_12_10_comite|Transcription brute]] (2026-12-10) · https://drive.example.com/d/abc · 1 not accessible to you
cited as source by (2): decisions/budget_2027 — Budget 2027 · projets/budget/suivi — Suivi du budget
```

- Une source se rend dans la forme qui la réécrit, au chemin courant de la page. Sans libellé, son nom est le titre de la page ou le nom du fichier, lus à cet instant.
- En champs : `sources` (`kind`, puis `path` et `key`, `file` ou `url`, `name`, `date`), `sources_total` (cachées comprises, pour qu'une liste raccourcie se voie), `sources_hidden`, `cited_as_source_by`, `cited_as_source_by_total`. Les deux listes rejoignent celles que `read` raccourcit sous son plafond (`fitted`). Quand l'en-tête d'une page lue en parties ne laisserait pas 5 000 caractères à son texte, les deux lignes passent, entières, à la fin de ce texte ; l'en-tête le dit, et chaque ligne se dit hors du contenu de la page.
- `citation.cited_by`, fonction de lecture servie par `read` et par `call`, prend un seul de `{path}`, `{file}` ou `{url}`. Elle rend les pages publiées qui citent la cible et que l'appelant lit, chacune une fois, triées par chemin, et leur total : 200 par réponse, moins si les chemins sont longs, puis `continue_from`, comme `node.tree`. Une page ou un fichier inconnu ou illisible donne le même `not_found`. Une adresse n'est jamais inconnue : si aucune page lisible ne la cite, la liste est vide, qu'une page cachée la cite ou non. Les niveaux des liens entrants et des pages citantes se lisent en un seul lot ; aucun plafond, « plus de N » révélerait des pages cachées. Le droit se juge sur toutes les pages citantes avant de couper : environ 3 s pour 10 000, contre 2 s pour autant de `links in` (base locale, données inventées).

À l'écran, une rangée « Sources » sous le titre ouvre la page, le fichier ou l'adresse, avec sa date. Les sources qu'on ne lit pas y tiennent en une mention sans lien, « 1 source non accessible ». Le pied de page gagne « Cité comme source par », à côté de « Cité dans » : les 20 premières pages et leur total, puis la suite à la demande, 20 par 20 (`GET nodes/cited-by`), par la lecture de `citation.cited_by`.

### La vie d'une source

| Événement | Page ou fichier cité | Page qui cite |
|---|---|---|
| Déplacement | suivi par identifiant ; les droits du nouvel endroit s'appliquent aussitôt | rien ne change |
| Corbeille | « non accessible », sans dire pourquoi ; revient à la restauration | sort de « cité comme source par » ; revient à la restauration |
| Purge ou suppression | la ligne part en cascade, libellé et date compris | ses lignes partent avec elle |
| Duplication | la copie est un autre contenu, que rien ne cite encore | la copie reprend toutes les sources publiées, celles que l'auteur de la copie ne lit pas comprises, et le lui dit par leur nombre ; un fichier d'une page copiée y est cité par sa copie, comme dans les blocs, et une page citée reste celle d'origine |

### Import et export

- **Import d'un `.md`** (écran, `upload.link`, `node.import_tree`) : ces portes écrivent par `insert_after`, sans frontmatter ; elles y joignent un `set_markdown` réduit à `sources:`. En mode tolérant, une entrée refusée est laissée et comptée dans la réponse, sans arrêter l'import : un `.md` d'un autre outil peut porter cette clé avec un autre sens. Un en-tête qui porte `sources:` sans se lire reste en entier dans le texte de la page : rien n'en est compté comme laissé, et chaque porte le dit à part. Sur une page déjà là, l'import remplace le corps ; les sources qu'elle a et que le fichier ne nomme pas restent, comme à toute écriture. **« Télécharger en .md »** ne porte aucun frontmatter aujourd'hui : les sources n'y sont pas.
- **`node.export_tree`** emporte les adresses `https` et les pages de l'arbre exporté, que l'export lit ; l'import les pointe vers les chemins d'arrivée. Une page hors de l'arbre et un fichier restent, dits au rapport. Celui-ci porte aussi, à chaque export et sans nombre, la même phrase : les sources que vous ne lisez pas ne voyagent pas. Une page hors de l'arbre désignerait à l'arrivée un autre contenu au même chemin ; l'identifiant neuf d'un fichier n'est pas gardé d'un appel à l'autre d'un import repris. Le pivot refuse toute clé inconnue : il passe en version 3 seulement quand il porte une source ; une version 3 sans source en trahirait une cachée.
- **Export d'une organisation** : `citations` entre dans la carte des tables. Une ligne part si la page qui cite et sa cible partent ; une source Privée reste, comme un lien vers elle, et de même le fichier d'une page laissée. L'import renumérote page, cible et fichier.
- **Effacement d'une organisation** : la cascade d'`org_id`. **Oubli d'une personne** : son Privé part, avec les citations qui en viennent et qui y mènent. Un nom écrit dans un libellé reste, comme dans le corps d'une page : il se retire en nommant la source.

## Décisions et alternatives écartées

- **« Une source est là, non accessible », plutôt que rien.** Se taire ferait croire la page sans source, et rendrait impossible de dire à qui la réécrit qu'une source a été gardée. **Cela déroge à deux règles du produit** : un favori devenu illisible disparaît, car le dire montrerait qu'il existe encore ([administration et cellule](administration-et-cellule.md)), et l'export d'arborescence ne compte pas le Privé des autres ([transfert d'arborescence](transfert-d-arborescence.md)). La raison : ce nombre décrit la page qu'on lit, dont un auteur a déclaré les sources. Le prix : on apprend qu'un contenu existe, Privé compris, et qu'il a été purgé quand le nombre baisse. Il se borne à un nombre, le même pour un refus de droit et pour la corbeille, et aucune réponse ne dit quand il a changé. `node.export_tree` garde sa règle et ne compte rien.
- **La liste remplace toutes les sources que l'auteur lit** : une source cachée à sa lecture, puis rendue lisible avant son écriture (restauration, partage), serait effacée sans qu'il l'ait vue ; ni la révision ni le tampon de la page ne bougent alors. Le prix : un retrait demande une entrée.
- **Reconstruire la table depuis le texte à chaque publication**, comme `links` : le texte ne porte pas les sources, et celles que le publieur ne lit pas seraient perdues. Lui rendre pour chacune une ligne à recopier ne suffirait pas : un oubli de l'assistant la perdrait.
- **Laisser qui écrit la page retirer une source qu'il ne lit pas** : personne ne le peut, seul qui lit une source la retire, et la purge de sa cible. Le prix : la mention « non accessible » peut rester longtemps, par exemple quand la source est dans le Privé d'une autre personne.
- **Garder les sources de chaque version** : il faudrait appliquer les droits et la purge à chaque instantané. Le prix : une source retirée ne se retrouve que dans la réponse de l'écriture qui l'a retirée.
- **Une adresse de 2 000 octets**, comme celle d'une image : vingt feraient 44 000 caractères, presque toute une réponse de `read` (45 000), et le corps n'y tiendrait plus. Le prix : un lien signé très long est refusé.
- **Garder une ligne « source supprimée » après la purge** : son libellé et sa date décrivent un contenu effacé, et personne ne pourrait la retirer. Le prix : la page citante n'en dit plus rien.
- **Étendre `links`** : `source_block_id` y est obligatoire, et un fichier ou une adresse n'y entre pas.

## Sécurité et confidentialité

| Chemin | Ce qui empêche la fuite |
|---|---|
| `read`, écran, brouillon | Seules les sources lisibles sont servies ; des autres, le nombre. Le libellé et la date se cachent avec la cible. |
| Rétrolien et comptes | Seules les pages lisibles sont listées et comptées ; rien ne dit qu'il en existe d'autres, pour une adresse non plus. |
| `find` | Ni la cible ni le libellé ne sont indexés. |
| Exports | `node.export_tree` applique la règle de lecture ; celui d'une organisation, sa règle de propriétaire. |
| Historique | `node_versions` n'enregistre pas les sources. Revenir à une version garde celles d'aujourd'hui. Pour une révision qui ne change qu'elles, deux phrases seraient fausses : « Aucun changement » devient « Aucun changement du texte », et « have the same content » (`since_revision` de `read`), « have the same text ». |
| Journal | L'écrivain commun remplace les entrées de `sources:` par `[masked]`, avant la coupe, et tout l'en-tête s'il ne se lit pas ; un appel de `citation.cited_by` par fichier ou par adresse ne montre ses arguments qu'à son auteur. |
| Page publique | Aucune source, aucun nombre : `public_node_by_token` compose sa réponse champ par champ et ne change pas. |
| Frontmatter rendu | `read` n'en rend pas ; celui d'un export ZIP ne porte que des sources lisibles. |

Un auteur peut toujours recopier dans le corps ou dans le libellé d'une adresse ce qu'un lecteur ne devrait pas savoir : aucune règle ne le voit.

## Écart avec le code

La base est réalisée (`20261231140000`) : la table, ses droits, ses deux fonctions, le cycle du brouillon, la duplication, l'export et l'import d'une organisation. L'écriture par `write` et `node.write_many` l'est aussi : la clé, ses refus, l'avertissement à l'auteur, le masquage au journal et les textes servis. La lecture l'est : les lignes et les champs de `read`, `citation.cited_by`, les phrases de l'historique et de `since_revision`, et le nombre de sources non lues d'une copie, rendu par l'API (`sources_hidden` de `POST nodes/duplicate`). L'import d'un `.md` et le transfert d'une arborescence le sont aussi : les entrées laissées se comptent dans `sources_left`, et l'écran d'import dit leur nombre ; un export nomme les siennes dans `sources_not_carried`. L'écran l'est enfin : la rangée « Sources » et « Cité comme source par », sur la version publiée comme les autres liens (`GET nodes/links`), le nombre de sources non lues d'une copie, et la question du retour à une version.

## Questions ouvertes

Aucune.

## Historique

- 2026-12-31 : première version, couche « page » ; notion, nombre des sources cachées, retrait et versions décidés par Alexis.
