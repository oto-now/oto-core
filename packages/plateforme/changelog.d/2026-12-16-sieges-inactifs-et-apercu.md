### Hosts
- Server: `previewHostSeats(orgId, connector, max?)` returns `{ max, removedDesignations, disabledAccounts }`: what `syncHostSeats` would remove at a projected ceiling, writing nothing.
- Server: `orgConnectorSeats` also gives an administrator an inactive connector that keeps designations; `OrgConnectorSeats.active` is required (test doubles add it).
- UI: the Connectors screen keeps the seats island of an inactive connector while designations remain: list and removal only, no assignment.
- Migrations: `20261215230016_platform_apercu_des_sieges.sql` adds `platform.preview_host_seats`, read-only, server role only. Additive; without it, only `previewHostSeats` fails.
