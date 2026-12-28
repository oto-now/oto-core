### Assistants
- An account that signs in with a login and a password stops at the first refused password: calls send nothing and ask for the password to be entered again.

### Hosts
- Server: connectors accept `auth.kind: "session_login"`, a login and a password exchanged for a session cookie kept encrypted on the account. Shared connectors only: a connector of an organisation that declares it is refused.
