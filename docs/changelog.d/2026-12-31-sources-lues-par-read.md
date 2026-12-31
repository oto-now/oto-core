## [2026-12-31] — Sources d'une page : lues par `read`
**Quoi :** `read` montre les sources d'une page et les pages qui la citent, avec le seul nombre des sources que l'appelant ne lit pas. `citation.cited_by` liste les pages qui citent une page, un fichier ou une adresse.
**Pourquoi :** savoir d'où vient une page et ce qui dépend d'une source, sans révéler un contenu à qui ne le lit pas.
**Fichiers :** `packages/plateforme/server/nodes/{sources,source-lines,cited-by,link-lines,read,read-pages,read-format,duplicate}.ts`, `packages/plateforme/server/transfer/{functions,inspect}.ts`, `packages/plateforme/server/{help,journal-access}.ts`, `packages/plateforme/server/catalog/registry.ts`, `packages/plateforme/schemas/sources.ts`, `packages/plateforme/ui/noeud/historique/libelles.ts`.
