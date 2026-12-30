## [2026-12-30] — Arbre : la requête des liens ne dépasse plus la limite de temps
**Quoi :** `treeLinks` résout les liens et leurs cibles une seule fois (`with … as materialized`), puis joint les nœuds par identifiant. La limite de temps ne change pas.
**Pourquoi :** `GET nodes/tree?include=links` pouvait échouer (57014) quand les statistiques de la base ignoraient l'organisation : tous les liens, et leur décision de niveau (RLS), étaient relus une fois par nœud. Reproduit sur 600 pages et 100 liens : de 10,7 s et 62 400 décisions à 31 ms et 100.
**Fichiers :** `packages/plateforme/server/nodes/tree-parts.ts`, `tests/unit/api-arbre-enrichi.test.ts`, `packages/plateforme/changelog.d/2026-12-30-liens-de-l-arbre.md`.
