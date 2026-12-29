## [2026-12-28] — Connecteurs : une réponse porte l'identifiant demandé
**Quoi :** le contrôle `same_id` d'une réponse (`expect`) : un des identifiants qu'elle porte est celui de l'argument, sinon le refus nommé part à sa place. Un genre de contrôle inconnu du moteur est refusé à la déclaration.
**Pourquoi :** une description peut demander ce contrôle, joué de la même façon en Python et en TypeScript.
**Fichiers :** `packages/plateforme/server/connectors/{expectations,engine,declaration,definition}.ts`, `tests/unit/connectors-same-id.test.ts`, `tests/factories/same-id-cases.ts`, `docs/conception/connecteurs-et-comptes.md`.
