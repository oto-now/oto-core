## [2026-12-29] — Documentation : fermer une page que son dossier ouvre, et `unaccent` déjà créé par l'hôte
**À appliquer :** rien.
**Quoi :** la note des droits, le JSDoc de `setGeneralAccess` et la description de `node.share` disent que retirer la règle d'une page laisse agir celle du dossier, que `none` ferme la page, et qu'une page de Tout le monde reste lue par tous. Le guide d'installation donne l'ordre (`db prepare`, puis les migrations de l'hôte), la référence `extensions.unaccent` et comment déplacer une extension déjà créée ailleurs. Aucun droit ni calcul ne change.
**Pourquoi :** un hôte qui montait le paquet sur un Postgres nu a buté sur les deux.
**Fichiers :** `packages/plateforme/server/general-access.ts`, `packages/plateforme/server/nodes/share-functions.ts`, `docs/conception/droits-d-acces.md`, `docs/exploitation/installer-un-hote.md`.
