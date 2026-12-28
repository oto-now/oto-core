## [2026-12-25] — La purge des fichiers s'arrête quand le stockage ne répond plus
**Quoi :** `oto-platform transit purge` s'arrête après trois lots de suite entièrement refusés, le dit et sort en code 1 ; le reste de la file et les exports attendent la passe suivante. Chaque passe part d'un point différent de la file.
**Pourquoi :** la tâche planifiée n'attend plus un stockage en panne fichier après fichier.
**Fichiers :** `packages/plateforme/cli/{transit-purge,usage}.mjs`, `docs/conception/fichiers-et-stockage.md`, `tests/integration/purge-des-fichiers-en-transit.test.ts`.
