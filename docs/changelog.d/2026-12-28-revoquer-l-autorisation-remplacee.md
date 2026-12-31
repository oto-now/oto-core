## [2026-12-28] — Révoquer l'autorisation qu'une reconnexion par une autre application remplace
**Quoi :** un compte reconnecté par une autre application OAuth révoque l'ancienne autorisation s'il était le dernier à y tenir ; sans réponse du tiers, elle est redemandée par l'exécutant des travaux, sept jours au plus, puis la personne sait où la retirer elle-même. Tant qu'elle attend, elle compte comme un compte, suppression d'une organisation ou d'une personne comprise. Refermer un connecteur peut révoquer ses comptes.
**Pourquoi :** elle restait vivante chez le tiers, sans rien pour la retrouver.
**Fichiers :** `server/connectors/pending-revocations.ts`, `closed-grants.ts`, `consent.ts`, `disconnect.ts`, `doomed-grants.ts`, `cli/live-grants.mjs`, `server/jobs/runner.ts`.
