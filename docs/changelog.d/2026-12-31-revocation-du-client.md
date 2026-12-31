## [2026-12-31] — Accès de l'équipe plateforme : une révocation faite par le client tient
**Quoi :** quand un administrateur du client met fin à un accès, l'équipe plateforme n'en ouvre plus dans cette organisation sans son autorisation. Retirer ou rétrograder une personne ferme aussi ses accès, et bloque de même si elle est ou a été de l'équipe. Migration `20261231110000`.
**Pourquoi :** la décision du client doit valoir jusqu'à ce qu'il en change.
**Fichiers :** `packages/plateforme/migrations/20261231110000_platform_revocation_du_client.sql`, `packages/plateforme/server/members.ts`, `packages/plateforme/ui/equipes/acces-plateforme.tsx`, `packages/plateforme/cli/platform-access.mjs`.
