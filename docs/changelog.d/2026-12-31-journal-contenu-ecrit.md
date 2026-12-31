## [2026-12-31] — Journal : ce qui est écrit dans une page se lit avec le niveau de l'écriture
**Quoi :** au journal, les arguments d'un `write`, ou d'une fonction native qui écrit dans une page, se montrent à un autre que leur auteur s'il a le niveau de l'écriture sur elle. Sinon la ligne reste, sans son contenu. Vaut pour les lignes déjà écrites. Sans migration.
**Pourquoi :** la même règle pour un brouillon et pour son journal.
**Fichiers :** `packages/plateforme/server/journal-access.ts`, `docs/conception/journal-et-retours.md`, `tests/integration/journal-contenu-ecrit.test.ts`, `tests/unit/journal-refusal.test.ts`.
