### Hosts
- A connector whose provider has one host by region can use the organisation's own OAuth application: `authorizeUrls`, `tokenUrls`, `revoke.urls`, `identity.urls` and `baseUrls`, with a single `choice` setting. The administrator chooses the region with the client id and secret.
- `identity.organization` also takes `{urls, path, more}`, a second read; `organizationHeader` carries the provider's organization on every call; `scopeSeparator: ","`.
- `identity.query` sends constant parameters to the identity address only. An unknown key of `identity` is now refused when connectors are registered.
- `OrgOauthApplication`: `accessTo` is new; `login` gains `choices` and `organization`, and its `host` may be `null`.
- New route `DELETE admin/oauth-applications/<provider>/organization`: an administrator forgets the provider's organization kept with the application; its accounts are then to connect again.
- Migration `20270102080000_platform_regions_d_une_application_oauth`, before the code.
