### Assistants
- `admin_connector activate` does not open a connector whose technical provider the host names: the refusal gives the address of the page where an administrator of the organisation opens it.

### Hosts
- `registerConnectors` takes `providers`: the title, description and authorization text of the provider behind a connector on your own key, in `fr` and `en`. An administrator reads it before adopting or unblocking the connector, on every door (`needs_confirmation`, reason `provider_notice`, until `providerDigest` is sent). Only an administrator of the organisation opens it, from the web session: not the platform team, except in its own organisations. At an OIDC issuer, set `PLATFORM_OIDC_CLIENT_ID`, or the opening is refused. Without `providers`, nothing changes; organisations that already adopted the connector keep it.
- Migration `20261230233000`: `platform.provider_authorizations` keeps, for each opening of such a connector, the date and the text shown, and names no person: the journal says who opened it; `platform.may_open_provider` says who may. Apply it before the code. It is part of the organisation export and is deleted with the organisation.
