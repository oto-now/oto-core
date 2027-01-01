### Hosts
- MCP: `admin_org add_host` also calls `orgCreation.addresses` with the organisation's slug and that address: a refusal is served as is, returned addresses are not added. A host that calls `addHost` itself must pass `orgCreation`; otherwise the address is not checked.
