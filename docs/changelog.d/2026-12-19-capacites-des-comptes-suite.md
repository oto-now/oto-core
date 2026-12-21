## [2026-12-19] — Capacités des comptes : une seule lecture à la liaison hébergée, deux tests de plus
**À appliquer :** rien.
**Quoi :** la liaison d'un compte hébergé lit les capacités de l'hôte une seule fois, avec le plafond de sièges (`personalSeating`, `account-changes.ts`, qui remplace `seatCeiling`) ; la doc de `capacityGuard` dit pourquoi l'état d'avant se lit sans verrou de ligne. Deux tests : une source de capacités en panne pendant le consentement d'un compte neuf (`internal`, rien n'est rangé), et deux consentements simultanés de comptes neufs à un compte du plafond (un seul passe, l'autre `forbidden`).
**Pourquoi :** suite de la relecture d'oto-now/oto-core#431 (oto-now/oto-core#430).
**Fichiers :** `packages/plateforme/server/connectors/{hosted-link.ts,account-changes.ts,seat-guard.ts}`, `tests/integration/consentement-oauth.test.ts`.
