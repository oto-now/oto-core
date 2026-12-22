### Assistants
- Platform team only: `private_api.read` shows a private connector of the organisation, `private_api.save` saves its whole definition in two steps.

### Hosts
- Server: `private_api.read` and `private_api.save` join the package functions, served to the platform team only (`staffOnly`). A host that declares its surface (`registerHostSurface`) names them to serve them.
- Server: a private connector definition passed to `call` or `callFunction` is journaled as its SHA-256 and size, and each save adds a line to `admin_journal`.
- Admin MCP: the first step of `save_private_connector` also names the functions added, removed and changed, or, for a new connector, the address its keys go to and its functions.
