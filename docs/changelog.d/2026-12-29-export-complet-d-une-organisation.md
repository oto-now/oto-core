## [2026-12-29] — Export complet et import d'une organisation
**Quoi :** `oto-platform org export` rend une organisation dans une archive chiffrée lisible sans oto, le Privé à part ; `org import` la recrée ailleurs. Une seule carte des tables sert l'export, l'import et la suppression. Les scripts `org:export` et `org:import` et leur format sont retirés.
**Pourquoi :** rendre ses données à une organisation, sans secret et sans le Privé de ses membres.
**Fichiers :** `packages/plateforme/cli/org-map.mjs`, `org-export.mjs`, `org-import.mjs`, `docs/conception/administration-et-cellule.md`.
