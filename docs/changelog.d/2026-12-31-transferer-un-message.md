## [2026-12-31] — Transférer un message en brouillon, avec son contenu et ses pièces
**Quoi :** une fonction décrite peut reprendre un message du compte dans un brouillon (`request.message.forward`) : le moteur lit l'original et ses pièces, puis compose, tout ou rien. Le récapitulatif avant l'envoi montre aussi le titre d'une image vectorielle et le nombre de commentaires HTML.
**Pourquoi :** l'assistant devait recopier le texte et chaque pièce d'un message pour le transférer.
**Fichiers :** `packages/plateforme/server/connectors/forward-{declaration,read,text}.ts`, `message-{call,compose,declaration}.ts`, `catalog-function.ts`, `engine.ts`, `definition.ts`, `confirm-html.ts`, `docs/conception/connecteurs-et-comptes.md`.
