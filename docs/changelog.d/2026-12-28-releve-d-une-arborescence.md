## [2026-12-28] — Import d'une arborescence : un relevé pour comparer avant et après
**À appliquer :** rien.
**Quoi :** `node.count` compte ce qu'on lit sous une racine : pages, procédures, tableaux, lignes et cellules remplies de chaque tableau, fichiers joints et leurs octets, liens cassés. La validation à blanc de `node.import_tree` compte la même chose dans la source. `node.check` lit toutes les lignes d'un tableau, au lieu des 5 000 premières.
**Pourquoi :** rien ne disait, après un import, que tout était arrivé.
**Surfaces nouvelles :** `server/transfer/tally.ts` (sans lui, le compte se ferait à la main), `rowPages` de `server/tables/rows.ts` (sans lui, parcourir un grand tableau le chargerait en mémoire).
**Fichiers :** `packages/plateforme/server/transfer/{tally,inspect,functions}.ts`, `packages/plateforme/server/tables/rows.ts`, `packages/plateforme/server/help.ts`, `docs/conception/transfert-d-arborescence.md`, `tests/integration/releve-d-arborescence.test.ts`.
