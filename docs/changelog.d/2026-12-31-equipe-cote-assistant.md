## [2026-12-31] — L'équipe plateforme se voit aussi côté assistant
**Quoi :** `member.list` dit qui est de l'équipe plateforme (`platform_team`), comme le badge de l'écran. La fiche d'une organisation du MCP d'administration montre les vingt derniers accès clos, au lieu de cinq, et dit combien il y en a en tout.
**Pourquoi :** un assistant qui liste les membres répond comme l'écran ; avec des accès de sept jours, cinq lignes ne couvrent plus un mois.
**Fichiers :** `packages/plateforme/server/member-functions.ts`, `packages/plateforme/server/admin/orgs.ts`, `packages/plateforme/mcp/admin/tools/org.ts`.
