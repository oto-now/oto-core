## [2026-12-28] — Contrôle d'un arbre de toute taille, et un résumé vide refusé d'emblée
**À appliquer :** rien.
**Quoi :** `node.check` et `node.tree` lisent un arbre de plus de 2 000 nœuds ; `node.check` rend la main après 30 s avec `continue_from`. Une source `oto-tree` dont un nœud n'a pas de résumé est refusée avant la première écriture, avec le nœud, au lieu de l'être page par page pendant l'import.
**Pourquoi :** un grand arbre importé en plusieurs fois ne se contrôlait que dossier par dossier (#386).
**Fichiers :** `packages/plateforme/server/transfer/{inspect,tally,functions}.ts`, `packages/plateforme/schemas/tree-transfer.ts`, `docs/conception/transfert-d-arborescence.md`, `tests/integration/{releve-d-arborescence,import-fichiers-adresse-signee}.test.ts`.
