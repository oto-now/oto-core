## [2026-12-29] — Connecteurs fermés : le compte d'un membre parti suit la règle
**Quoi :** l'équipe plateforme ne voit, ne supprime ni ne départage le compte personnel d'un membre parti sur un connecteur qui lui est fermé, dans le service comme en base. La liste lui dit qu'il existe des comptes non montrés, sans les décrire. L'administrateur de l'organisation garde ces gestes.
**Pourquoi :** une seule règle pour tous les comptes d'un connecteur fermé.
**Fichiers :** migration `20261229153000`, `packages/plateforme/server/access-levels.ts`, `server/connectors/departed-accounts.ts`, `server/rules.ts`, `mcp/admin/tools/departed-accounts.ts`, `api/admin/accounts.ts`.
