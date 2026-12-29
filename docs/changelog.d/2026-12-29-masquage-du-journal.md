## [2026-12-29] — Masquage du journal étendu à toute la demande
**Quoi :** les valeurs dont le nom indique un secret sont masquées à tous les niveaux des arguments d'un appel : une seule fonction à l'écriture, à la lecture et dans les commandes. Au-delà de soixante-quatre niveaux, l'objet entier est masqué. La liste des noms et la fonction vivent dans `cli/secret-args.mjs`, commun au serveur et aux commandes.
**Pourquoi :** une seule règle partout ; les commandes ne chargent aucun module de `server/`.
**Fichiers :** `packages/plateforme/cli/secret-args.mjs`, `packages/plateforme/server/{journal,journal-rows}.ts`, `packages/plateforme/server/admin/context.ts`, `docs/conception/journal-et-retours.md`.
