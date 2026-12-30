## [2026-12-30] — CI : la méthode, les types et le style sont contrôlés sur chaque pull request

**Quoi :** un job « Style et types » de `.github/workflows/ci.yml` lance `pnpm check:framework`, `pnpm type-check` et `pnpm lint`, en parallèle des autres jobs.
**Pourquoi :** ces contrôles restaient à la charge de chacun en local, et des commits sont passés sans.
**Fichiers :** `.github/workflows/ci.yml`, `CLAUDE.md`, `.method/conventions/deployment-patterns.md`, `docs/contribuer/README.md`.
