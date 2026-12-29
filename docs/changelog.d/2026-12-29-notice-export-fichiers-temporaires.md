## [2026-12-29] — Export d'une organisation : la notice dit les fichiers temporaires
**Quoi :** la notice et le manifeste d'`org export` disent que les fichiers temporaires, déposés pour un envoi sans être rangés dans une page, et ceux dont l'envoi n'est pas allé au bout n'y sont pas. Ce que l'export contient ne change pas.
**Pourquoi :** la notice énumère ce que l'export laisse ; ces fichiers y manquaient.
**Fichiers :** `packages/plateforme/cli/org-folder.mjs`, `tests/integration/export-organisation.test.ts`.
