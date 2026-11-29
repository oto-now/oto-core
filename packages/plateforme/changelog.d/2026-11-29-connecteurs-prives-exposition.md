### Assistants
- A private connector's functions are served to its organisation only, under its namespace: `find`, `read`, and `call` under an account of the organisation. Their connector is its internal key.
- A private connector's call is refused, nothing sent, when its address resolves to an internal host, or when it now sends elsewhere than where the key was set for (`reconnect`).

### Hosts
- Migrations: `20261129180000_platform_origine_du_secret.sql` adds `platform.accounts.secret_origin` (additive; written by the server role when a key is set). Apply it before deploying: without it, setting a key fails.
- Server: every request of a private connector goes through the guarded transport (function, next pages, token exchange, identity, probe), whatever transport the caller passes; its logo is never fetched.
- Server: `orgConnectorAccountForms(db, identity)` gives the account forms of the instance's connectors and of the organisation's private connectors; the Connectors screen uses it instead of `connectorAccountForms()`.
- Server: `loadClosedConnectors` is removed; `loadOpenConnectors` reads the closed connectors and the organisation's private connectors in one query.
- MCP: the first step of `admin_connector save_private_connector` says how many accounts must set their key again when the origin changes (`data.origin`); a namespace served by the API of the organisation's host is refused, and a host API refresh refuses the namespace of a private connector of the organisation.
