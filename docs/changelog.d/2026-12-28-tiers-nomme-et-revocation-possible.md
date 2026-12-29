## [2026-12-28] — Nommer le tiers d'une autorisation, et garder un compte dont la révocation ne peut pas partir
**Quoi :** l'hôte peut donner le nom du tiers avec son application OAuth (`provider`), rendu à la déconnexion ; un compte qui tient une autorisation ne s'efface pas non plus quand l'application OAuth exigée pour révoquer manque, ni quand son accès n'est plus un consentement.
**Pourquoi :** le libellé d'un connecteur nomme un service, pas chez qui l'autorisation se retire ; ces deux cas laissaient partir le compte sans la révoquer.
**Fichiers :** `server/connectors/disconnect.ts`, `departed-accounts.ts`, `doomed-grants.ts`, `host-declaration.ts`, `definition.ts`.
