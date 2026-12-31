### Hosts
- Migrations: apply `20261231090000_platform_application_oauth_d_une_organisation.sql` before the new code serves.
- Server: `registerConnectors` takes `onOpening`, the connectors that exist for an organisation only once the platform team opens them, and `orgApplications`, the providers whose connectors an organisation may connect through its own OAuth application (`label`, `connectors`, `domainClaim`, `revocationGroup`). Without them nothing changes.
- Server: `orgOauthApplications`, `setOrgOauthApplication` and `removeOrgOauthApplication` let an administrator of the organisation read, register, replace and remove its OAuth application; writing it is refused to the platform team, except in its own organisations; the secret is never returned. No screen yet.
- MCP admin: `admin_connector` gains `openings`, `open_connector` and `close_connector`, for the platform team, with the fields `application` and `domains`. `close_connector` with `revoke` is refused for a connector whose accounts are closed to the platform team.
- File picker: an account connected through an organisation's application has none (`not_enabled`, `reason: organisation_application`).
- Operator: `HostedSends.connectors` takes the transaction and the organisation, and returns a promise of the connectors open to it. Hosts that pass `exportedSends` change nothing.
- An account connected through an organisation's application serves only its owner and people whose verified email address is in the opening's domains (`forbidden`, `reason: outside_domains`), at every use and when it is lent to a person.
