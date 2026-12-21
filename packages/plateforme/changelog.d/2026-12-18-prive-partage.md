### Assistants
- `node.move`: a page kept in another person's private space leaves it only by her, and moves inside it if you manage both folders; kept outside, it follows its folder's rights.
- `node.share`: sharing your private content with one of your teams first proposes to pass it into that team (`data.pass_into`); confirming still shares it.

- `node.trash`: a folder holding private pages of other people goes to the trash with them; the summary counts them, unnamed. Their owners find them in their own trash.

### Hosts
- Server: `refuseOthersPrivateMove` replaces the provisional rule of 3.3.0: in another person's private space, `moveNode`, `placeNode` and a restore under another parent need to manage both the old and the new parent, inside that space; out of it, only its person; a private node kept outside its private space follows the rights of its folder.
- Screens: "Partager" of a content of your private space asks « Passer dans <équipe> ? » before sharing it with one of your teams (`PartageDuNoeud` prop `passage`, passed by `EcranDeNoeud`); « Partager depuis mon Privé » shares as before.
- Server: `trashNode` takes along the private pages of other people kept under the node (no more "holds N pages you cannot see" for them); `listTrash` gives each owner her page with `trashedWith` (folder, who) and `restoresTo`; `restoreNode` brings it back to her private space while the folder is in the trash (`toPrivate`).
- Screens: the Trash screen says « Mise à la corbeille par <personne> avec le dossier <dossier> » and where « Restaurer » brings the page back.
- Migrations: `20261219133627_platform_prive_partage.sql`, after `20261219033238_v3_3_0.sql`: `nodes_gesture_guard` judges a change of `parent_id` of a node of another person's private space as the service does, instead of refusing it to anyone but its person, and lets such a page go to the trash with its folder. Nothing to run before.
