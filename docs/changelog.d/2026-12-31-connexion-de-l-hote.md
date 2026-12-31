## [2026-12-31] — Moteur hors de Next : l'hôte peut fournir sa connexion
**Quoi :** `createPlatformDb({ caller, sql })` ouvre ses transactions sur la connexion postgres.js de l'hôte, aux mêmes rôles, claims et refus ; sans `sql`, rien ne change.
**Pourquoi :** un semeur ne tournait que si `PLATFORM_DATABASE_URL` était recopiée sur le poste.
**Fichiers :** `packages/plateforme/server/{sql,db}.ts`, `packages/plateforme/README.md`, `docs/conception/moteur-hors-next.md`, `docs/reference/services-et-portes.md`, `tests/`.
