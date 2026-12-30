## [2026-12-29] — Fichiers : un envoi jamais confirmé part au bout de 24 heures
**Quoi :** `oto-platform transit purge` retire aussi, dans toutes les organisations, les envois de fichier vers une page restés sans confirmation 24 heures, ligne et objet, et en dit le nombre.
**Pourquoi :** ils ne partaient qu'à la demande d'envoi suivante de leur organisation, ou au passage de sa corbeille ; une organisation inactive les gardait. Même délai que pour un fichier en transit : une seule durée à dire.
**Fichiers :** `packages/plateforme/cli/{transit-purge,usage}.mjs`, `packages/plateforme/README.md`, `docs/conception/fichiers-et-stockage.md`, `tests/integration/purge-des-fichiers-en-transit.test.ts`.
