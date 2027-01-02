## [2027-01-02] — Éditeur riche : un tableau collé d'un autre site reste un tableau
**Quoi :** un tableau copié d'un site, de Word ou de Google Docs devient un tableau simple aux cellules en texte ; les images d'un texte collé ne sont toujours pas importées, mais l'annonce le dit. Un texte copié avec une image de rendu (Word) se colle en texte.
**Pourquoi :** les cellules arrivaient collées sur une seule ligne, et les images disparaissaient sans un mot.
**Fichiers :** `packages/plateforme/ui/noeud/editeur-riche/{html-colle,schema,presse-papiers,libelles}.ts`, `tests/unit/ui-editeur-riche-collage.test.ts`, `docs/conception/editeur-de-blocs.md`.
