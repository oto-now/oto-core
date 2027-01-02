### Hosts
- Migrations: apply `20270102100000` before the package: without it, reading connector accounts fails. The previous package works with it.
- Connectors: when a described connector declares `accessLevels`, the person now chooses the level (for instance read only, or full) before authorizing their account; the consent asks for the scopes of that level only. `connector-consent` and `startConnectorConsent` take an optional `level`, `full` by default; the choices are in `ConnectorAccountForm.levels`, the kept level in `AccountView.accessLevel`. Accounts already connected keep every function. If your own screen starts a consent, send `level` when reconnecting a restricted account: without it the start is refused.
### Assistants
- Connectors: a function outside the access level of the user's account is marked "connected for less" and refused (`access_level_denied`) with the link to connect it again at a wider level.
