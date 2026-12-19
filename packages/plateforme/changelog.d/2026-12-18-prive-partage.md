### Assistants
- `node.move`: a page kept in another person's private space leaves it only by her, and moves inside it if you manage both folders; kept outside, it follows its folder's rights.
- `node.share`: sharing your private content with one of your teams first proposes to pass it into that team (`data.pass_into`); confirming still shares it.

### Hosts
- Server: `refuseOthersPrivateMove` replaces the provisional rule: in another person's private space, `moveNode`, `placeNode` and a restore under another parent need to manage both the old and the new parent, inside that space; out of it, only its person; a private node kept outside its private space follows the rights of its folder.
- Screens: "Partager" of a content of your private space asks « Passer dans <équipe> ? » before sharing it with one of your teams (`PartageDuNoeud` prop `passage`, passed by `EcranDeNoeud`); « Partager depuis mon Privé » shares as before.
- Migrations: `20261219002133_platform_prive_partage.sql`: `nodes_gesture_guard` judges a change of `parent_id` of a node of another person's private space as the service does, instead of refusing it to anyone but its person. Nothing to run before.
