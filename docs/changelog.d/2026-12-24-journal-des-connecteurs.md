## [2026-12-24] — Journal : appels de connecteurs
**Quoi :** les arguments d'un appel de connecteur se lisent par leur auteur ; les autres lecteurs du journal voient la fonction, l'heure, le compte, l'équipe, la durée et le résultat. Même règle à l'écran, dans `read journal` et `admin_journal`, pour les lignes déjà écrites. Sans migration.
**Pourquoi :** une seule règle de lecture pour ce qu'une personne envoie à un tiers.
**Fichiers :** `packages/plateforme/server/journal-access.ts`, `docs/conception/journal-et-retours.md`, `tests/integration/journal-des-connecteurs.test.ts`.
