### Hosts
- Server: `createPlatformDb({ caller, sql })` runs on your own postgres.js connection: same roles, same refusals. TLS off localhost; no `transform`, `types` or `fetch_types: false`.
