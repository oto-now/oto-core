## [2026-12-25] — Déconnecter et supprimer un compte à consentement
**Quoi :** `DELETE admin/accounts/<id>/disconnection` efface un compte `oauth2_user` et révoque son autorisation chez le tiers avec le dernier compte qui y tient ; `POST admin/accounts/<id>/provider-revocation` la retire entière, pour son titulaire ; la suppression du compte d'un membre parti révoque de même. Une description déclare `auth.revoke` et `identity.subject`.
**Pourquoi :** un compte ne pouvait qu'être désactivé, ses jetons gardés chez nous et son autorisation vivante chez le tiers.
**Fichiers :** migration `20261229150000`, `server/connectors/disconnect.ts`, `provider-grant.ts`, `revocation.ts`, `docs/conception/connecteurs-et-comptes.md`.
