`20260928120000_platform_private.sql` (E05-S11, lot h ; fiche D107 b) : le dossier des espaces
personnels passe de `perso` à `private`. `is_context_path`, `create_org`, `unique_handle`,
`members_tree_sync` et `nodes_guard` re-versionnées (mêmes signatures), la policy
`nodes_delete_manager` recréée, `private` ajouté aux slugs d'équipe réservés (`perso` y reste). Les
nœuds `perso` et `perso/…` changent de chemin comme par un déplacement : chaque ancien chemin devient
un alias du nœud (`node_aliases`), `updated_at` ne bouge pas. S'arrête, sans rien changer, sur une
organisation dont une équipe ou un nœud tient déjà `private`.
