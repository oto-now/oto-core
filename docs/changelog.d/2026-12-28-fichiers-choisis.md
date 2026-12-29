## [2026-12-28] — Fichiers choisis par la personne, côté serveur
**Quoi :** l'hôte donne à un connecteur `oauth2_user` le sélecteur de fichiers de son tiers (`filePickers`) ; `filePickerStep` rend les comptes de la personne et la configuration publique, `GET connector-files` les fichiers déjà ouverts, `POST connector-files/check` ceux d'un choix que le compte ouvre vraiment. Sans écran.
**Pourquoi :** un droit limité aux fichiers choisis évite de demander l'accès à tout l'espace de fichiers d'une personne.
**Fichiers :** `server/connectors/file-picker.ts`, `picked-files.ts`, `api/connector-files.ts`, `docs/conception/connecteurs-et-comptes.md`.
