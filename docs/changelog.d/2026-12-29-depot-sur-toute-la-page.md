## [2026-12-29] — Éditeur : un fichier lâché n'importe où sur la page se joint
**À appliquer :** rien ; aucune migration.
**Quoi :** un fichier lâché dans la marge, entre deux blocs, sur le titre ou sous le texte se joint après le bloc le plus proche au-dessus, dans l'éditeur actuel et dans l'éditeur riche ; un trait en pointillés entoure le texte pendant le survol.
**Pourquoi :** seul un fichier lâché exactement sur un bloc était reçu ; ailleurs, rien ne s'insérait.
**Problèmes :** l'éditeur actuel ne joint toujours que le premier fichier d'un lot (HN-E10S02-40) ; un fichier lâché sur le rail, hors d'une ligne, reste au navigateur.
**Fichiers :** `packages/plateforme/ui/noeud/editeur/{depot-sur-la-page.ts,editeur-de-blocs.tsx}`, `packages/plateforme/ui/noeud/editeur-riche/vue.tsx`, `packages/plateforme/ui/ds/components/css/editeur.css`, `docs/conception/fichiers-et-stockage.md`, `tests/unit/ui-depot-sur-la-page.test.ts`, `tests/integration/components/fichiers-dans-l-editeur.test.tsx`, `tests/editeur-riche/depot-sur-la-page.spec.ts`.
