### Hosts
- Server: `orgConnectorSeats(db, identity)` reads, per active connector with seats, the seats for an administrator (`max: null` when unread) and, for a member, only whether they hold one (`held`).
- Server: the platform team no longer passes `host_seats_max`: at the ceiling, `assignConnectorSeat` refuses it like any administrator (`forbidden`, `reason: "limit"`), with no `limit passed` line.
- UI: the Connectors screen shows a "Sièges" island when the page passes `donnees.sieges`: an administrator assigns and removes seats; a member sees whether they have one.

### Assistants
- Admin MCP: `admin_connector seats`, `assign_seat` (a member by email or user id) and `remove_seat` (two steps) manage the seats of an organisation, within its ceiling.
