## [2026-12-31] — Connecteurs : bibliothèque à jour, avec les clés gardées imbriquées
**Quoi :** l'épingle de développement de `@otomata_tech/connectors` monte de `8f042c87` à `8530f162` : Nextmotion 5.0.0 (le patient d'un rendez-vous réduit à son nom), et les cas communs de `keep` où un objet réduit en embarque un autre. L'essai de `output.keep` les joue tous, sans écarter l'ancien cas.
**Pourquoi :** le moteur et la bibliothèque appliquent la même règle, prouvée sur les mêmes cas. Nextmotion n'a pas été essayé auprès du service réel.
**Hôtes :** rien à changer ; une description qui imbrique ses clés gardées demande ce paquet, un plus ancien la refuse à la déclaration.
**Fichiers :** `package.json`, `packages/plateforme/package.json`, `pnpm-lock.yaml`, `.method/conventions/tech-stack.md`, `tests/unit/connectors-keep.test.ts`.
