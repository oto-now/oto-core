## [2026-12-31] — Connecteurs décrits : un réglage se lit auprès du service, avec la clé
**Quoi :** un réglage `text` à `readFrom` ne se saisit plus : l'hôte le lit quand la clé est saisie, et refuse une clé dont la valeur n'est pas celle du compte. Une clé inconnue d'un réglage est refusée à la déclaration.
**Pourquoi :** l'identifiant de société d'un service de paie n'est affiché nulle part ; et une clé d'une autre société, posée sur un compte partagé, en aurait ouvert les données.
**Fichiers :** `packages/plateforme/server/connectors/{setting-read,account-setting-read,probe-limit,account-secret,probe,settings,declaration,definition}.ts`, `packages/plateforme/ui/admin/connecteurs/`, `docs/conception/connecteurs-et-comptes.md`.
