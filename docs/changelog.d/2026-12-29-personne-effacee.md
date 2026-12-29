## [2026-12-29] — Connecteurs : la trace des partages dit une personne effacée
**Quoi :** `oto-platform agreements read` écrit « personne effacée » / “erased person” à la place de qui a reçu ou posé un partage et a été oublié depuis ; la ligne garde ses dates, cinq ans après le débranchement, comme l'accord.
**Pourquoi :** un identifiant nul est aussi celui d'un partage à toute l'organisation ; la lecture distingue les deux.
**Fichiers :** `packages/plateforme/cli/agreements-read.mjs`, `docs/conception/connecteurs-et-comptes.md`, `tests/integration/trace-des-partages.test.ts`
