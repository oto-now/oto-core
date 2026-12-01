### Hosts
- Server: `registerConnectors` accepts the connector field `logo` that the `connectors` library carries (a 64x64 PNG of 16 KB at most, in standard base64), refused by name otherwise; `GET connectors/<name>/logo` serves it first, without any network call, and reads the favicon of `logoDomain` only without it.
- Schemas: `OrgConnector.hasLogo` says the tool has a logo, declared or from its domain; the declared logo itself is never in the list. The Connectors screen asks for the logo on it. Bump the `connectors` pin past its logos (1.259 and later) to show them.
