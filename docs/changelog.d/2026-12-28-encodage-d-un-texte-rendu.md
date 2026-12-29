## [2026-12-28] — Connecteurs : un texte en Windows-1252 se range en UTF-8
**Quoi :** `output.file.fallbackEncoding: "windows-1252"`, facultatif, pour le corps d'une réponse rendu en `txt`, `csv` ou `md` : un corps qui n'est pas de l'UTF-8 valide se convertit avant d'être rangé, sous la même borne ; de l'UTF-8 ne change pas. Un corps à octet nul ou à marque d'ordre UTF-16 est gardé tel quel.
**Pourquoi :** un tel texte était gardé mais illisible par `read {file}`, qui ne lit que l'UTF-8.
**Fichiers :** `packages/plateforme/server/connectors/{text-encoding,file-output,definition}.ts`, `docs/conception/connecteurs-et-comptes.md`, `tests/unit/connectors-text-encoding.test.ts`, `tests/cases/text-encoding.json`.
