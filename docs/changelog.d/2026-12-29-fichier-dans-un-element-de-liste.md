## [2026-12-29] — Connecteurs : un fichier rendu dans un élément de liste sans place fixe
**Quoi :** `output.file.within`, facultatif, avec `from: base64` et `base64url` : l'élément d'où part `path` est désigné par ce qu'il dit de lui (le dernier dont `type` vaut `image`), et non par sa place.
**Pourquoi :** la réponse d'un modèle est une liste d'étapes et de blocs dont l'ordre n'est pas fixe ; un indice prendrait un jour le mauvais bloc.
**Fichiers :** `packages/plateforme/server/connectors/{file-encoded,file-output,file-output-type,definition}.ts`, `docs/conception/connecteurs-et-comptes.md`, `tests/unit/connectors-file-within.test.ts`.
