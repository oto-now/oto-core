## [2026-12-29] — Import d'un ZIP : ses bornes contrôlées avant de le décompresser
**À appliquer :** rien.
**Quoi :** `node.import_tree` contrôle ce qu'un ZIP annonce avant d'en décompresser un fichier : 65 535 entrées, 4 000 `.md` et `.csv`, 100 dossiers l'un dans l'autre, 2 048 caractères par chemin, 100 Mo de texte. Un fichier se décompresse dans la taille qu'il déclare, sinon l'archive est refusée. Les dossiers et leurs titres se relèvent en une passe, et les 2 000 nœuds se comptent avant la lecture des textes. Le refus dit quoi faire, et rien n'est importé. Le résultat d'un import ne change pas.
**Pourquoi :** le travail d'un import se mesure à ce que l'archive contient.
**Surfaces nouvelles :** `server/transfer/zip.ts` (sans lui, ces contrôles ne pourraient se faire qu'après la décompression).
**Fichiers :** `packages/plateforme/server/transfer/{zip,formats}.ts`, `docs/conception/transfert-d-arborescence.md`, `tests/unit/import-d-un-zip.test.ts`.
