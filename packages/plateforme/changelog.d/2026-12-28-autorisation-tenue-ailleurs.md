### Hosts
- Server: `disconnectAccount` and `deleteAccount` refuse (`not_enabled`, reason `revocation_unavailable`) an account that holds an authorization at a provider when this process does not declare how to revoke it; nothing is deleted. Before retiring for good a connector that declares `auth.revoke`, withdraw the authorizations of its accounts.
