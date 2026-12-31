`20261021090000_platform_role_dans_les_noeuds.sql` (suite de `20261020190000`) : les écritures des nœuds exigent le
niveau que leur service exige. Mise à jour de `nodes` : la fonction de déclencheur `nodes_gesture_guard` (déclencheurs
`nodes_guard_gesture`, avant chaque ligne, et `nodes_guard_trash`, en fin d'instruction), sous `authenticated` et
`platform_server` seulement : date de corbeille `null`, son ancienne valeur ou `now()` ; déplacement et propriétaire,
gestion (`node_level_for` ≥ 3 sur la ligne d'avant) ; chemin sous le même parent et contenu, écriture (≥ 2) ; parent
d'arrivée, écriture ; corbeille et restauration, gestion du nœud dont le parent reste en place, lecture de ce qui part
dessous ; `position` seule, rien ; refus `42501`. Policies recréées sous leur nom : `nodes_delete_manager` (plus de 30
jours à la corbeille, `is_org_admin` sur un nœud à la corbeille, l'auteur d'une page jamais publiée),
`node_drafts_update_writer` (≥ 2), `node_shares_insert_member` (≥ 3), `node_shares_update_member` (un lien actif, ≥ 3
ou `is_org_admin` pour le désactiver), `sim_outbox_update_writer` (un brouillon envoyé au nom de l'appelant),
`member_exclusions_insert_member` (`is_org_admin`). Une fonction et deux déclencheurs, aucune table ni colonne ; rien à
relancer avant.
