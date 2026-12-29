## [2026-12-29] — Archive d'une personne : ses propres appels, avec ce qu'elle a demandé
**Quoi :** `org export --private-space` porte les lignes de journal de la personne, et le contenu de ses demandes si elle est encore membre. L'archive de l'organisation ne change pas.
**Pourquoi :** une personne qui reprend ses données reprend aussi ce qu'elle a demandé, avec les mêmes champs que l'écran « Usage », sur toute la durée gardée.
**Fichiers :** `packages/plateforme/cli/{org-scope,org-export,org-folder,org-format,org-fields,org-map}.mjs`, `tests/integration/export-organisation.test.ts`, `tests/unit/champs-de-l-export.test.ts`.
