## [2026-12-31] — Éditeur riche : une image ou un cadre d'un autre site collés d'ailleurs attendent une confirmation
**Quoi :** des blocs copiés ailleurs qui portent une image à adresse extérieure ou un cadre ne posent ces blocs-là qu'après « Coller quand même » dans la ligne d'annonce ; le reste se colle tout de suite. Un collage perd aussi ses caractères invisibles (largeur nulle, sens d'écriture forcé, étiquettes Unicode).
**Pourquoi :** le site de l'image ou du cadre apprend qui lit la page ; la personne qui colle doit le voir.
**Fichiers :** `packages/plateforme/ui/noeud/editeur-riche/{annonce.tsx,blocs-colles,invisibles,presse-papiers,libelles}.ts`, `vue.tsx`, `tests/unit/ui-editeur-riche-collage.test.ts`, `docs/conception/editeur-de-blocs.md`.
