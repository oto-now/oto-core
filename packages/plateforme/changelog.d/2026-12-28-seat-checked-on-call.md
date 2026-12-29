### Assistants
- A call served by a hosted account now needs its owner to hold a seat when the host sells seats for that connector: without one, it is refused and names the administrators to ask.
### Hosts
- Server: `registerOrgLimits`' `read` is also called on every call served by a hosted account of a connector with seats: keep it fast. The current `host_seats_max` applies to each call. When `read` fails, or answers without the connector's key, the call is refused and says to retry. Without `registerOrgLimits`, nothing changes. Before upgrading, check that everyone who uses such an account is designated: an account linked before seats were sold is refused without a designation. No migration.
