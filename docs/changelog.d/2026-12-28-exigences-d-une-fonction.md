## [2026-12-28] — Connecteurs : une fonction dit ce que le paquet doit tenir

**Quoi :** `requires` sur une fonction décrite, posé par la fabrique (`confirm.reads`, `accountsNeverShared`) ; une valeur inconnue refuse la fonction à la déclaration.
**Pourquoi :** une clé emboîtée dans `confirm` ou posée sur le connecteur ne se refuse pas d'elle-même dans un paquet qui ne la lit pas.
**Fichiers :** `packages/plateforme/server/connectors/{cost-declaration,definition}.ts`.
