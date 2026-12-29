## [2026-12-28] — Connecteurs : une lecture comptée admise avant l'accord
**Quoi :** `confirm.reads` admet une lecture dont le coût est `per: request` sans unité ; sur la clé de l'hôte, elle est inscrite au grand livre comme tout appel de la même fonction. Un coût facturé reste refusé, et `require: null` aussi.
**Pourquoi :** ce coût ne fait que compter l'appel, et la plupart des lectures des connecteurs partagés le déclarent.
**Fichiers :** `packages/plateforme/server/connectors/{cost,confirm-read,catalog-function,definition}.ts`.
