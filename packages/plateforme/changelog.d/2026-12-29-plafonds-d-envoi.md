### Assistants
- A direct message from a hosted account has limits per account: a reached one is refused before approval and before anything is sent, with the time to call again (`rate_limited`, `send_limit`).
- A direct message from a hosted account is refused in an organisation that masks people: the real recipient cannot be shown. Send it from the service itself.

### Hosts
- Server: a described function can declare `send`, and its connector `sendLimits`. `registerConnectors` takes `sendLimits` to change any value at startup. Both need `accountIdentity`, `accountsNeverShared: true` and the vault key.
- Server: a function with `send` is refused where people are masked (`forbidden`, `pseudonymized_recipient`), through `callFunction` too. Other functions do not change.
- Database: apply `20261229135500_platform_plafonds_d_envoi.sql` before the code. It adds one table and three functions, and replaces `forget_user`.
- Command line: `journal purge` also removes sends at their term, with no option.
