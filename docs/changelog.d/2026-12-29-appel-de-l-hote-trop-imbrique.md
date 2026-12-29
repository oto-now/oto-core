## [2026-12-29] — Appel d'une fonction par l'hôte : arguments trop imbriqués refusés
**Quoi :** `callFunction` refuse (`too_large`) des arguments de plus de 32 niveaux d'imbrication, et l'écrit au journal sans eux. Leur taille n'est pas bornée.
**Pourquoi :** le même refus lisible qu'au MCP et à l'API des écrans, au lieu d'une erreur interne.
**Fichiers :** `packages/plateforme/server/{function-call,json}.ts`, `tests/unit/function-call.test.ts`.
