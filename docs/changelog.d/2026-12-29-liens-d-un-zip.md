## [2026-12-29] — Import d'un ZIP : les liens entre fichiers suivent
**Quoi :** un lien `[texte](dossier/note.md)` ou `[[Ma note]]` d'un ZIP importé mène à la page importée. Un fichier absent est nommé au rapport, et `node.check` nomme les liens vers un fichier restés dans une page.
**Pourquoi :** seule la forme `[[chemin]]` suivait ; un dossier de notes venu d'un autre outil perdait ses liens sans que rien ne le dise.
**Fichiers :** `packages/plateforme/server/transfer/{file-links,formats,inspect}.ts`, `tests/unit/import-liens-de-fichiers.test.ts`, `tests/integration/transfert-d-arborescence.test.ts`.
