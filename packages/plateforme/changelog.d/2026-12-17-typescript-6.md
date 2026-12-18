### Hosts
- Install: the package's sources pass TypeScript 6, which refused `server/nodes/lookup.ts` (TS2769 on `sql([...NODE_SQL_COLUMNS, "deleted_at"])`, accepted by 5.8 and 5.9): a host that patched the line can drop its patch.
- Migrations: a database that already carries a host migration newer than those of a version sees them refused by `supabase db push` without `--include-all`; `migrations/README.md` says how to check the list first (`--dry-run`). `oto-platform migrations apply` is not concerned.
