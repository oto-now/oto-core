## [2027-01-01] — Import d'un arbre : reprendre sans réécrire
**Quoi :** `collision: "complete"` ajoute à un tableau les seules lignes qui lui manquent ; un fichier jamais arrivé se redit à chaque import ; un export aux longues listes garde son adresse dans ses données.
**Pourquoi :** sans `continue_from`, la reprise demandait de remplacer tout l'arbre, et un manque passait pour complet.
**Fichiers :** `packages/plateforme/server/transfer/`, `packages/plateforme/schemas/tree-transfer.ts`, `packages/plateforme/server/help.ts`.
