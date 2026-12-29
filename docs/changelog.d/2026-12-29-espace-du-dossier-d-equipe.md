## [2026-12-29] — Le dossier d'une équipe et un Contexte gardent leur espace
**Quoi :** un changement d'espace ou de propriétaire refuse le dossier d'une équipe et un Contexte ; un Contexte peut seulement être rendu à son parent.
**Pourquoi :** la structure de l'arbre se garde déjà au déplacement, à la corbeille et à la duplication, pas au transfert.
**Fichiers :** `packages/plateforme/server/admin/nodes.ts`, `packages/plateforme/ui/noeud/libelles-du-partage.ts`, `tests/integration/espace-d-un-contenu.test.ts`.
