## [2026-12-28] — Une organisation peut exiger un second facteur
**Quoi :** l'entrée dans une organisation qui l'exige est refusée sans la preuve d'un second facteur, à toutes les portes et pour tous les rôles. L'émetteur donne la preuve par le claim que nomme `PLATFORM_OIDC_SECOND_FACTOR_CLAIM`. Services `readSecondFactor` et `setSecondFactor`, migration `20261228203000`. `PLATFORM_STAFF_SECOND_FACTOR` l'exige de l'équipe plateforme, partout où elle entre. Éteints par défaut.
**Pourquoi :** une organisation demande un second facteur à ses membres sans l'imposer à leurs autres organisations.
**Fichiers :** `packages/plateforme/server/identity.ts`, `packages/plateforme/server/second-factor.ts`, `packages/plateforme/mcp/auth.ts`, `docs/conception/second-facteur-exige.md`.
