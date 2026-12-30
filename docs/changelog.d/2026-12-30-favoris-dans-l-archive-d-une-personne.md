## [2026-12-30] — Archive d'une personne : ses favoris, et ce que son assistant a lu des commentaires
**Quoi :** `org export --private-space` porte les favoris de la personne et les repères de lecture de son assistant, avec l'adresse et le titre des contenus qu'elle lit encore. L'archive de l'organisation ne change pas ; aucun import ne reprend ces lignes.
**Pourquoi :** ce sont ses données : une personne qui reprend les siennes les reçoit.
**Fichiers :** `packages/plateforme/cli/{org-own,org-map,org-scope,org-export,org-schema,org-folder,org-format,org-fields-content}.mjs`, `docs/conception/administration-et-cellule.md`, `docs/reference/schema-platform.md`, `tests/integration/{export-organisation,envois-dans-l-archive}.test.ts`, `tests/unit/champs-de-l-export.test.ts`.
