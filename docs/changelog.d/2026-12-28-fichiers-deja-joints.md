## [2026-12-28] — Une page réimportée réutilise ses fichiers déjà joints
**À appliquer :** rien.
**Quoi :** `node.import_tree` compare chaque fichier de la source à ceux que la page porte déjà (nom, taille, SHA-256 de l'objet relu) et réutilise le même au lieu d'en joindre une seconde copie. Des octets changés font une copie neuve ; l'ancienne reste à l'historique de la page.
**Pourquoi :** refaire une page en `overwrite`, ou reprendre une étape coupée, laissait des copies que la page ne citait plus.
**Fichiers :** `packages/plateforme/server/files/{same,service}.ts`, `packages/plateforme/server/transfer/files.ts`, `docs/conception/transfert-d-arborescence.md`, `tests/integration/import-fichiers-deja-joints.test.ts`.
