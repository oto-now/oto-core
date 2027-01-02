## [2027-01-02] — Éditeur riche : « Coller quand même » n'enlève plus aucun bloc
**Quoi :** les blocs confirmés s'ajoutent à la suite, sans remplacer ce qui est sélectionné. L'annonce qui propose de les coller dit aussi combien de blocs ne sont pas collés.
**Pourquoi :** la confirmation pouvait remplacer le dernier bloc que le même collage venait de poser, et le compte des blocs non collés n'était pas dit.
**Fichiers :** `packages/plateforme/ui/noeud/editeur-riche/presse-papiers.ts`, `tests/unit/ui-editeur-riche-collage.test.ts`, `docs/conception/editeur-de-blocs.md`.
