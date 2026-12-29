### Assistants
- In an organisation that masks people, any connector function that says it sends to someone is refused, with or without limits: send from the service itself.

### Hosts
- Server: a sensitive function says whether it sends: `send` (with limits), `sends: true` (without) or `sends: false` (nothing to anyone), never two. `sends: true` is refused where people are masked, on any connector.
- Server: with `accountsNeverShared: true`, each sensitive function needs one of them, and a hosted account does not take `sends: true`. Otherwise `registerConnectors` throws and says what to write.
- Server: `send.target` is optional, except for a kind with `perTargetPerDay`, given by the connector or by your `sendLimits`.
- Server: under `perTargetPerDay`, a phone number written with its country code (`+33…`, `0033…`) counts once, however it is spaced.
- API: a send whose recipient or message id cannot be decrypted no longer fails `connector-sends`: the value is `null` and `unreadable` names it.
