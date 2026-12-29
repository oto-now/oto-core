## [2026-12-29] — L'export d'une arborescence dit ce qu'il laisse
**Quoi :** `node.export_tree` rend le nombre de contenus que la personne ne lit pas (`unreadable`), et le texte dit que l'export est incomplet.
**Pourquoi :** la conception le demandait ; l'export les écartait en silence.
**Fichiers :** `packages/plateforme/server/transfer/{collect,functions}.ts`, `tests/integration/transfert-d-arborescence.test.ts`.
