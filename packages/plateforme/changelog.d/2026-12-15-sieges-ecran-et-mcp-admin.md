### Hosts
- Server: `orgConnectorSeats(db, identity)` reads, per connector with a host ceiling, the seats for an administrator and, for a member, whether they hold one (`held`).
- UI: the Connectors screen shows a "Sièges" island when the page passes `donnees.sieges`: an administrator assigns and removes seats; a member sees whether they have one.

### Assistants
- Admin MCP: `admin_connector seats`, `assign_seat` (a member by email or user id) and `remove_seat` (two steps) manage the seats of an organisation.
