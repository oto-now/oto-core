### Hosts
- UI: the Connectors screen warns and asks to confirm before giving the whole organisation the management of an account; when adding one, before it is created. The focus returns to the control after the question.
- MCP: `admin_connector` `add_account_rule` gives the same warning in its answer (`warning`), also when it returns the host's notice.
- Schemas: `AccountView.ownerOnlyShare` marks a personal hosted account that only its owner shares; others who manage it may remove its shares.
