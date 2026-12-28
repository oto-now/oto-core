## [2026-12-23] — Connecteurs : identifiants de chemin validés
**Quoi :** le moteur (`server/connectors/engine.ts`) et l'adresse d'un compte rattaché (`settings.ts`) valident un argument placé dans le chemin par `pathSegment` (`@otomata_tech/connectors/path-segment`). Une description dit les barres obliques d'une valeur qui en porte (`pathSlashes`).
**Pourquoi :** une seule règle, la même en Python et en TypeScript.
**Fichiers :** `packages/plateforme/server/connectors/{path-argument,engine,declaration,cost-declaration,definition,settings}.ts`, `tests/unit/connectors-path-argument.test.ts`, `tests/unit/connectors-engine.test.ts`, `tests/factories/body-cases.ts`, `docs/conception/connecteurs-et-comptes.md`.
