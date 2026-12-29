### Assistants
- The sending limits of a hosted account are shared by everyone who uses it. On someone else's account, the refusal says so, with the time to call again.

### Hosts
- Server: `send` and `sendLimits` need `accountIdentity` and the vault key, not `accountsNeverShared`. An account that can be shared has one count, whoever sends.
- Server: a hosted connector with `sendLimits`, yours included, needs `send` or `sends: false` on each sensitive function and does not take `sends: true`. Otherwise `registerConnectors` throws and says what to write.
- API: `connector-sends` returns the sends a person made, from their own account or one shared with them. `AccountView.sends` marks both.
- Database: apply `20261229170000_platform_envois_d_un_compte_partage.sql` before the code. It adds one column and one form of `reserve_send`, and replaces `purge_connector_sends` and `forget_user`.
