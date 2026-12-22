### Assistants
- A private connector can ask each person to connect their own account.
- Until an administrator registers its OAuth application, refusals and `connector.connect` say so, and give the administrators and the address of the Connectors screen.
- The recap before a private connector is saved says whether its OAuth application is still to be registered.
- `admin_connector restore_private_connector`: before confirming, it says how many accounts stop serving, and names the problems of a version that no longer passes the checks.
- `admin_connector accounts` shows `outdated` on an account its private connector no longer serves since its last version.

### Hosts
- Migrations: one migration, `20261222150000_platform_application_oauth_d_un_connecteur_prive.sql`, applied with the package.
- Server: a private connector accepts `oauth2_user` with `modes: ["byo_user"]`. `orgConnectorApplications(db, identity, { origin })` gives an administrator the state of each application; `POST` and `DELETE /api/platform/admin/connector-applications/<key>` register and remove it. The secret is never returned.
- UI: pass `applications: await orgConnectorApplications(db, identity, { origin })` in the `donnees` of `EcranConnecteurs`. Without it, the « Application OAuth de … » block does not appear and no administrator can register an application.
- Server: a private connector has its own return addresses, `connector-consent/private-callback/<key>` and, with `consentReturnOrigin`, `connector-consent/private-return/<key>`: your route must answer them, and each is declared at the third party.
- Server: `connectorConsentRedirectUri(origin, privateKey?)` takes the key of a private connector as an optional second argument; `connectorConsentRedirectUri(origin)` still gives the address for the connectors of the instance.
- Server: `authorizeParams` refuses `request` and `request_uri`.
- CLI: `oto-platform accounts reseal` also reseals the secrets of these applications after a rotation of the vault key.
