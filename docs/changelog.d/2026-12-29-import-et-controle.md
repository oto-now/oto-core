## [2026-12-29] — L'import et `node.check` : droit d'écriture lu d'abord, contrôle borné
**À appliquer :** la migration `20261229133500_platform_fichiers_droit_d_ecriture` (additive : une policy remplacée), avant ou après le code.
**Quoi :** l'import relit l'écriture sur la page avant ses fichiers, et la base la demande à l'insertion d'un fichier joint ; `node.check` est borné par appel et dit une lecture partielle ; un lien vers un contenu qu'on ne lit pas se dit comme un lien sans cible.
**Pourquoi :** une même règle dans le service et en base, et un contrôle qui finit sur un grand tableau.
**Fichiers :** `packages/plateforme/server/transfer/`, `packages/plateforme/migrations/20261229133500_platform_fichiers_droit_d_ecriture.sql`, `tests/integration/fichiers-droit-d-ecriture.test.ts`.
