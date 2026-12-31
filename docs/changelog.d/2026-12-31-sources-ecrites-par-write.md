## [2026-12-31] — Sources d'une page : écrites par `write`
**Quoi :** `set_markdown` lit la clé `sources:` d'un frontmatter : une source s'ajoute, change ou part si on la nomme, les autres restent. La réponse le dit, avec le nombre de celles qu'on ne lit pas, et avertit quand des lecteurs de la page ne lisent pas une cible. Le journal masque les entrées.
**Pourquoi :** une page doit pouvoir dire d'où elle vient, sans révéler une source à qui ne la lit pas.
**Fichiers :** `packages/plateforme/schemas/sources.ts`, `packages/plateforme/server/nodes/{sources,ops,store,write,write-result,write-many}.ts`, `packages/plateforme/server/{access,journal,help}.ts`, `packages/plateforme/server/catalog/contracts.ts`.
