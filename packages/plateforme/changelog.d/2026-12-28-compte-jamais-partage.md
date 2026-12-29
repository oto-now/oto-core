### Assistants
- A connector can declare that its accounts are never shared: only the person who connected one uses it, and a rule on it is refused with the reason `never_shared`.
- Admin MCP: `admin_connector` gains `unshared_accounts`, the accounts of other members that are never shared, and `disable_account` disables one of them.

### Hosts
- Server: `accountsNeverShared: true` in a connector definition. No organisation or team account, no access rule, and rules already stored stop serving. Refused with the mode `byo_org`. `listUnsharedAccounts` and `GET admin/accounts/unshared` list these accounts to an organisation administrator, who may disable them.
- Database: apply `20261229134000_platform_debranchement_d_un_compte.sql` before the code. It only adds a function.
