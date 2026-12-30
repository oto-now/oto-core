### Assistants
- `admin_connector activate` returns a notice naming the technical provider, for a connector whose host declares one, and activates only when its `provider_digest` is sent back.

### Hosts
- `registerConnectors` takes `providers`: the title, description and authorization text of the provider behind a connector on your own key, in `fr` and `en`. An administrator reads it before adopting or unblocking the connector, on every door (`needs_confirmation`, reason `provider_notice`, until `providerDigest` is sent). Without it, nothing changes; organisations that already adopted the connector keep it.
- Migration `20261230233000`: `platform.provider_authorizations` keeps who opened such a connector, when, and the text shown. Apply it before the code. It is part of the organisation export and is deleted with the organisation.
