## [2026-12-24] — Journal : lecture selon les droits
**Quoi :** le contenu d'une ligne du journal se montre à un autre que son auteur s'il lit aujourd'hui les pages qu'elle nomme ; même règle à l'écran, dans `read journal`, l'usage, l'accueil et `admin_journal`. Rien ne change à l'écriture. Sans migration.
**Pourquoi :** une seule règle pour une page et pour son journal.
**Fichiers :** `packages/plateforme/server/{journal-access,journal-read,journal-rows,usage,activities}.ts`, `packages/plateforme/server/admin/journal.ts`, `tests/integration/journal-toutes-les-fonctions.test.ts`.
