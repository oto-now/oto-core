## [2026-12-24] — Fichiers : une adresse d'envoi ne sert qu'une fois
**À appliquer :** avant la livraison, sur chaque bucket, admettre l'en-tête `if-none-match` dans les règles CORS ; sans lui, le navigateur bloque tout envoi de fichier. `oto-platform storage check --origin <adresse de l'application>` le vérifie et donne la règle à poser.
**Quoi :** l'adresse d'envoi signe `if-none-match: *` : le stockage prend le premier envoi et refuse les suivants (412). L'écran confirme sur un 412 et dit un envoi que le navigateur bloque, et `transit purge` garde l'entrée d'un objet supprimé 10 minutes, le temps que son adresse expire.
**Pourquoi :** l'objet servi est celui que la confirmation a lu.
**Fichiers :** `packages/plateforme/server/files/{store,s3,memory}.ts`, `packages/plateforme/ui/noeud/editeur/envoi-de-fichier.ts`, `packages/plateforme/cli/transit-purge.mjs`, `packages/plateforme/README.md`, `docs/conception/fichiers-et-stockage.md`.
