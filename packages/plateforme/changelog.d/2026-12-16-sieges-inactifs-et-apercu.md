### Hosts
- Breaking: `OrgConnectorSeats.active` and `OrgConnectorSeats.adopted` are required (`adopted: false`: never adopted in the organisation); a test double of `orgConnectorSeats` adds them.
- Breaking: a host that shows `orgConnectorSeats` now receives inactive connectors (`active: false`) for an administrator: it must not offer to assign their seats, only to list and remove them.
- Server: `previewHostSeats(orgId, connector, max?)` returns `{ max, removedDesignations, disabledAccounts }`: what `syncHostSeats` would remove at a projected ceiling, writing nothing.
- UI: the Connectors screen keeps the seats island of an inactive connector while designations remain (list and removal only) and says whether it was disabled or never adopted.
- Migrations: `20261215230016_platform_apercu_des_sieges.sql` adds `platform.preview_host_seats`, read-only, server role only. Additive; without it, only `previewHostSeats` fails.
