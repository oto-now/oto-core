## [2026-12-29] — Fichiers choisis : un fichier pas ouvert, sous un autre statut que 404
**Quoi :** au contrôle d'un choix, le refus `not_found` de la table du connecteur vaut « pas ouvert » sous tout statut.
**Pourquoi :** Google documente aussi un 403 pour un fichier que la personne n'a pas ouvert à l'application.
**Fichiers :** `packages/plateforme/server/connectors/picked-files.ts`, `tests/integration/fichiers-choisis.test.ts`.
