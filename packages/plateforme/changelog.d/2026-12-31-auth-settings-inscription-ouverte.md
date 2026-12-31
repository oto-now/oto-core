### Hosts
- CLI: from a clone, `pnpm auth:settings --open-signup` turns off the Supabase hook that refuses accounts without an invitation, and keeps « Confirm email » on.
- CLI: `pnpm auth:settings` always wants « Confirm email » on and « Allow unverified email sign in » off, whatever the `--from` project says.
