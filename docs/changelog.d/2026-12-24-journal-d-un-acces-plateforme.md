## [2026-12-24] — MCP d'administration : le texte d'un accès plateforme dit quel journal garde quels appels
**Quoi :** les réponses d'`admin_org create` et `admin_org grant_access` distinguent le journal de l'organisation (modifications à l'écran, appels à son MCP) du journal d'administration (appels au MCP d'administration). Aucun changement à l'exécution.
**Pourquoi :** un texte exact pour qui ouvre l'accès.
**Fichiers :** `packages/plateforme/mcp/admin/tools/org.ts`, `tests/unit/mcp-admin-ops.test.ts`.
