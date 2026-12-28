### Hosts

- An organisation can require a second factor. Name the boolean claim your issuer signs in `PLATFORM_OIDC_SECOND_FACTOR_CLAIM` (only `true` counts), or set `Caller.secondFactor` if you build the caller yourself; without the proof, every gate refuses with `forbidden` and `reason: "second_factor"`. Off by default. `readSecondFactor` and `setSecondFactor` read and change it, for an administrator who is a member and signed in with a second factor.
- `SupervisedOrg` is now `SupervisedDetails | WithheldOrg`: to a caller without a second factor, an organisation that requires it is only named. Check `withheld` before reading its figures.
- `PLATFORM_STAFF_SECOND_FACTOR=1` demands it from the platform team wherever it enters: organisations, admin MCP, cell status. Off by default. Have every member of the team enrol, with backup codes, and sign in again before you turn it on; remove it and restart to lift it without signing in. Call `checkStaffSecondFactor()` when your host starts: it throws on any other value, or without the claim.
- Migration `20261228203000` must be applied before this version. Do not turn the requirement on for any organisation until every instance serves this version.

### Assistants

- To a platform team member without a second factor, the lists of organisations only name one that requires it, and the admin journal leaves its lines out and says so.
- In an organisation that requires a second factor, every tool answers why access is refused until the person signs in again with their code and reconnects the assistant.
