### Assistants
- The recap before a private connector is saved or restored says when its token address changes on the same host.

### Hosts
- UI: the Connectors screen still shows an administrator the OAuth application of a private connector that went back to a key, to remove it.
- Server: `orgConnectorApplications` gives a new state, `unused`, whose `sentTo` is `null`.
