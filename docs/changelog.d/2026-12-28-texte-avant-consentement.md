## [2026-12-28] — Dire ce qui est lu et à qui cela va avant un consentement
**Quoi :** l'hôte donne, par connecteur à consentement, le texte à lire avant de partir chez le tiers (`consentNotices`) ; il est servi au formulaire du compte et à l'étape `authorize` de la page de connexion.
**Pourquoi :** la personne doit savoir ce qui est lu, modifié, pourquoi et par qui avant de donner son accord.
**Fichiers :** `server/connectors/consent-notice.ts`, `schemas/connectors.ts`, `connect-page.ts`, `account-secret.ts`.
