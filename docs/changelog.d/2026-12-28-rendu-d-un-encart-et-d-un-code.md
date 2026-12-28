## [2026-12-28] — Rendu markdown : le ton d'un encart n'accepte que des lettres
**Quoi :** `renderBlocks` écrit le ton d'un encart quand c'est un mot de lettres, et le langage d'un bloc de code quand c'est un mot de langage ; sinon, l'encart ou le code s'écrit sans lui, son texte entier.
**Pourquoi :** le markdown rendu se relit en un bloc du même type, avec le même texte. Aucun bloc enregistré ne change.
**Fichiers :** `packages/plateforme/schemas/{blocks-render,blocks-words}.ts`, `tests/unit/{blocks-render,nodes-parse}.test.ts`.
