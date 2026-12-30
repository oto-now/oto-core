## [2026-12-30] — Recherche : un mot absent des contenus rendus est dit
**Quoi :** `find`, `GET /api/platform/search`, la palette, « @ » et le panneau « Lien » nomment les mots demandés qu'aucun contenu rendu ne porte, sans nommer la correction, dont le seuil ne change pas.
**Pourquoi :** un vrai mot absent des pages passe pour une faute de frappe (« subvention » rend « invention »), et ces pages se lisaient comme une réponse.
**Fichiers :** `packages/plateforme/server/{find-absent-words,find}.ts`, `packages/plateforme/mcp/{pseudonym,server}.ts`, `packages/plateforme/{api,schemas}/search.ts`, `packages/plateforme/ui/{api/use-recherche-de-contenus.ts,coque/palette-de-recherche.tsx,noeud/editeur/citer.tsx}`, `docs/conception/{routage-et-recherche,pseudonymisation}.md`, `tests/`.
