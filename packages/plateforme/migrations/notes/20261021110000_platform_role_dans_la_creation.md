`20261021110000_platform_role_dans_la_creation.sql` (suite de `20261021100000`) : créer un nœud exige l'écriture de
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
