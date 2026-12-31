## [2026-12-31] — Connecteurs décrits : `keepOptional` exige `projection`
**Quoi :** une description qui dit un objet de `keep` facultatif déclare aussi `projection`, et ne nomme qu'un objet de premier niveau ; sinon elle est refusée à la déclaration (`keep_optional_unprojected`).
**Pourquoi :** la même règle que la fabrique, pour les connecteurs privés, qui ne passent pas par elle.
**Fichiers :** `packages/plateforme/server/connectors/{output,definition}.ts`, `docs/conception/connecteurs-et-comptes.md`.
