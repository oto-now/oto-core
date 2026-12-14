## [2026-12-14] — L'écran d'attente d'une nouvelle organisation bascule enfin vers elle
**Quoi :** l'écran « Votre espace se prépare » sonde `/favicon.ico` de la nouvelle organisation, non plus sa racine.
**Pourquoi :** la racine redirige vers l'authentification, dont la réponse (`Cross-Origin-Resource-Policy: same-origin`) fait bloquer le `fetch` par le navigateur : la sonde valait toujours « ne répond pas » et l'écran ne partait jamais.
**Fichiers :** `packages/plateforme/ui/inscription/depart-vers-l-organisation.tsx`, `packages/plateforme/ui/api/client.ts`, `tests/integration/components/e12s01-inscription.test.tsx`.
