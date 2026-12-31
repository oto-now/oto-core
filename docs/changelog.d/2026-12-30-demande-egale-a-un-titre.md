## [2026-12-30] — Routage : une demande égale au titre d'une procédure la route
**Quoi :** `context` décide la procédure lisible dont le titre est la demande, casse et accents ignorés, quel que soit son score ; plusieurs du même titre sont nommées (50 au plus, et la réponse le dit à 50), aucune n'est choisie. Le seuil et l'écart ne changent pas.
**Pourquoi :** le prompt MCP d'une procédure envoie son titre ; d'un seul mot, absent du résumé, il restait sous le seuil et la procédure choisie n'était pas routée.
**Fichiers :** `packages/plateforme/server/routing.ts`, `packages/plateforme/server/context/blocks/code.ts`, `docs/conception/routage-et-recherche.md`, `tests/integration/routing.test.ts`.
