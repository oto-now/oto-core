## [2026-12-28] — Plan d'un fichier : ses titres dans la clôture
**Quoi :** le plan que rend `read {file}` range dans une clôture le titre, le résumé et les noms des parties, une ligne chacun, sans caractère de contrôle ; le nom montré reste celui que `section` accepte.
**Pourquoi :** ces textes viennent du fichier ; ils se servent comme son contenu, en donnée.
**Fichiers :** `packages/plateforme/server/nodes/read-file.ts`, `packages/plateforme/server/files/readers/document.ts`, `tests/unit/lecteurs-de-fichiers.test.ts`, `tests/integration/{lecteurs-de-fichiers,lecteur-tableur,lecture-d-un-fichier-en-transit,files-assistant}.test.ts`.
