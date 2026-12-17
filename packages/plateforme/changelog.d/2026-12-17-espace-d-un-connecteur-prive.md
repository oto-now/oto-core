### Assistants
- `connector.connect` and `read {"path": "functions", "section"}` take a private connector by the namespace of its functions (`custom_crm`) as well as by its key.
- The account refusal in the contract of a private connector's function names its key, as the refusal of a call and the connection link do.

### Hosts
- MCP: `admin_connector` `activate`, `deactivate`, `accounts` and `create_account` take a private connector by its declared namespace as well as by its key, resolved in the target organisation.
