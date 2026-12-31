## [2026-12-31] — Les fichiers en transit s'écrivent sous un préfixe à eux
**À appliquer :** aucune migration. Passer d'abord par la livraison qui lit les deux adresses, sur toutes les instances, et ne plus revenir avant elle. Sur un bucket versionné, poser d'abord la règle d'expiration limitée à `transit/` : objets courants à 2 jours, anciennes versions à 1 jour.
**Quoi :** un fichier en transit neuf a son objet sous `transit/<org_id>/<id>`. Ceux entrés avant se lisent, se gardent et partent à leur ancienne adresse.
**Pourquoi :** la règle d'expiration de l'hôte peut les faire partir, versions comprises, sans toucher à la sauvegarde des fichiers joints.
**Fichiers :** `packages/plateforme/server/files/rows.ts`, `packages/plateforme/README.md`, `docs/conception/fichiers-et-stockage.md`, `tests/integration/{fichiers-en-transit,fichiers-rendus-par-un-tiers,garder-un-fichier-en-transit}.test.ts`.
