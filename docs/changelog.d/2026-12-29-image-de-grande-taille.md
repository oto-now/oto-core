## [2026-12-29] — Connecteurs : une image de grande taille est lue
**Quoi :** un fichier que le tiers encode en base64 dans sa réponse est lu jusqu'à la taille admise.
**Pourquoi :** les images des modèles pèsent plusieurs mégaoctets.
**Fichiers :** `packages/plateforme/server/connectors/file-output.ts`, `tests/unit/connectors-file-output.test.ts`.
