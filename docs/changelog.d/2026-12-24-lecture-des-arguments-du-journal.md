## [2026-12-24] — Journal : lecture des arguments d'un appel
**Quoi :** les arguments et le message d'un appel refusé, et les arguments d'un appel qui ne dit pas sa page, se lisent par leur auteur ; les autres lecteurs voient l'outil, l'heure, l'issue et le code. Sans migration.
**Pourquoi :** une seule règle de lecture, à l'écran, par `read journal`, dans l'usage et dans l'administration.
**Fichiers :** `packages/plateforme/server/{journal-rows,journal-refusal,journal}.ts`, `packages/plateforme/mcp/admin/server.ts`, `tests/integration/journal-lecture-des-arguments.test.ts`.
