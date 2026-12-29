### Hosts
- Server: `registerConnectors` takes `sharingNotices`, a text per connector to confirm before a personal account is shared. `{name}` stands for who receives the share.
- Server, API: with a notice, `setAccountRule` and `POST admin/account-rules` throw `needs_confirmation` (`details.reason` `sharing_notice`, `details.notice` in `fr` and `en`) unless `confirm: true` comes with a new rule or a higher level.
- Admin MCP: `add_account_rule` returns that notice and changes nothing until `confirm: true`.
- Screen: the Connectors screen shows the notice with "Partager" and "Annuler".
