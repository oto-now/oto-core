### Hosts
- Server: connecting an account again through another OAuth application (this application's or the organisation's) withdraws its former authorization at the provider when no other account holds it. Without a favourable answer it is asked again by `runJobs`, for seven days: a host that declares an organisation's application must run it.
- Server: `unrevokedAuthorizations` lists, to a person, their former authorizations the provider never confirmed withdrawn, with the page where they withdraw them.
- Server: `deleteOrganization`, `forgetPerson` and `oto-platform org delete` count the authorizations still to be withdrawn as accounts.
- MCP admin: `close_connector` takes `revoke`, to withdraw the authorizations of the connector's accounts at the provider.
