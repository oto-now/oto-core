`20261021100000_platform_role_dans_les_fonctions.sql` (suite de `20261021090000`) : les fonctions `security definer`
qu'une session exécute et qui écrivent un nœud exigent, sous une personne, le niveau de leur service (`node_level_for`).
`open_draft`, `publish_node` (la surcharge au tampon ; l'autre l'appelle) et `discard_draft` : l'écriture (≥ 2), un
nœud caché refusé comme un nœud absent (`42501`) ; `discard_draft` refuse aussi une page jamais publiée (`42501`).
`duplicate_subtree` : la lecture du nœud (`P0002` comme un nœud absent) et de chaque descendant de `p_nodes` (`22023`
comme un nœud absent), l'écriture du parent de la copie (`42501`) : un membre ne copie plus sous un dossier qu'il lit
une page ou des descendants qui lui sont cachés, que la copie, héritant de son parent, lui rendait lisibles. Fonctions
recréées (`create or replace`) sous leur signature, leurs droits et leur `search_path` ; sans personne, rien ne change.
Aucune table ni colonne ; rien à relancer avant.
