### Hosts
- Breaking: the simulated `mail` connector (`mail.create_draft`, `mail.send_draft`) is no longer part of the package: no instance lists, activates or calls it. An existing simulated account keeps its row and has no function to call. A host that names these functions in `registerHostSurface` removes them. No migration.
