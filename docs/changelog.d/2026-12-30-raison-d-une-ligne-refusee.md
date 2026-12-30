## [2026-12-30] — Import d'arborescence : une ligne refusée dit sa raison
**Quoi :** le rapport de `node.import_tree` rend les problèmes que `table.write` donne pour chaque ligne refusée.
**Pourquoi :** il lisait un champ que `table.write` ne rend jamais, et ne disait que « refused ».
**Fichiers :** `packages/plateforme/server/transfer/import-rows.ts`, `tests/integration/transfert-d-arborescence.test.ts`.
