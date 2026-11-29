### Hosts
- CLI: `oto-platform private-connector purge-version --org <slug> --namespace <custom_…> --version <n> [--yes --by <email>]` replaces the document of a private connector version that is not served by an empty tombstone (`purged_at`), on the administration connection, and writes it at the admin journal; a purged version can't be served again.
- Server: a private connector definition is refused on any address with user info, a query or a fragment, a port other than 443, and on any fixed header, query or body value that looks like a secret; `logo_domain` is judged like the other addresses.
- MCP: the admin journal keeps only the SHA-256 fingerprint and the size of a `definition` argument, never the definition.
- Server: the address guard of account settings also refuses IPv4-compatible IPv6 (`::/96`), 6to4 (`2002::/16`) and Teredo (`2001::/32`).
