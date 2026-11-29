### Hosts
- MCP: `admin_connector private_connector` serves the definition as compact JSON, whole when it fits, otherwise in parts (the connector, then each function) with `next_cursor` (new `cursor` field); the admin contract is at 1.1.0.
- Server: two first saves of a private connector at once give one connector and two versions; a removal of a connector already removed is `not_found`; a restore reads its source again under lock and is refused if it was purged; the previews of a restore or a removal are refused outside the platform team.
- CLI: `private-connector purge-version` also purges the versions with the same content, and is refused when one of them is served.
- Server: a private connector definition is refused on a `logo_domain` that is not a bare host name, and on any absolute address in the connector or its auth outside `base_url`, `token_url`, `authorize_url` and the identity address.
- Server: the address guard also refuses IPv4-mapped and translated IPv6 (`::ffff:0:0/96`, `::ffff:0:0:0/96`) and site-local (`fec0::/10`), and always judges a NAT64 address (`64:ff9b::/96`) by its last 32 bits.
