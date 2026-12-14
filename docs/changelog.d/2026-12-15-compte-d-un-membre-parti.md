## [2026-12-15] — Compte d'un membre parti : l'administrateur le supprime ou retire ses partages
**Quoi :** `GET admin/accounts/departed`, `DELETE admin/accounts/<id>`, `admin_connector departed_accounts` et `delete_account` ; migration `platform.delete_departed_account`.
**Pourquoi :** décision d'Alexis du 15/12 : nettoyer le compte d'un membre parti sans jamais s'en servir ; `accountLevelOf` inchangé.
**Fichiers :** `server/connectors/departed-accounts.ts`, `server/rules.ts`, `server/access-levels.ts`, migration `20261215003652`, `droits-d-acces.md`.
