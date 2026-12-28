### Assistants
- A `confirm_token` runs its call once and lasts ten minutes. Used again, it runs nothing and says what became of the call: done and when, queued, maybe running, or unknown.
- A summary to approve is shown whole, or refused over 45,000 characters, and says when an identical call was confirmed within the hour.
- If what a summary shows has changed at the second call, nothing runs and the new summary is returned.

### Hosts
- Migrations: `20261229103000_platform_usage_unique_des_accords.sql` adds `platform.confirmation_uses` and three functions. Additive. Apply it BEFORE the package: without it, a sensitive function called by an assistant fails and runs nothing.
- Server: with `PLATFORM_VAULT_KEY` set, `summarize` (and the first step of an operation confirmed by the host) runs again before the call: it must have no effect and return the same summary while the action is the same, with no clock time nor moving counter. An `upstream_error` it raises when running is reported as an unknown outcome.
- `callFunction`, background jobs and a host without `PLATFORM_VAULT_KEY` keep `confirm: true`.
