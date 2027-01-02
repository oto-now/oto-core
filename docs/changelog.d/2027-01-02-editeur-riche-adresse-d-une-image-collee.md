## [2027-01-02] — Éditeur riche : une image collée d'un autre site n'accepte qu'une adresse https
**Quoi :** au collage, une image d'un autre site n'accepte qu'une adresse `https`, sans blanc, guillemet, chevron ni parenthèse. Sinon elle n'est pas collée, et l'annonce la compte avec les autres blocs non collés. Les images jointes à la page ne sont pas concernées.
**Pourquoi :** la page n'affiche déjà une image distante qu'en https ; le collage n'en écrit plus d'autres.
**Fichiers :** `packages/plateforme/ui/noeud/editeur-riche/blocs-colles.ts`, `tests/unit/ui-editeur-riche-collage.test.ts`, `docs/conception/editeur-de-blocs.md`.
