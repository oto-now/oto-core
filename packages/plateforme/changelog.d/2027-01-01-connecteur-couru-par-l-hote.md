### Hosts
- Connectors: a new authentication, `host_session`, for a service that one HTTP request per call cannot read (a WebSocket, several reads for one answer). The host passes `runners: { <connector>: { signIn, run } }` to `registerConnectors`; the package keeps the account (vault, rights, terms, mark, journal) and runs that code for functions of class `read` only. Nothing to do for the connectors already declared.
- Types: `ConnectorRunner` is exported by `/server`.
