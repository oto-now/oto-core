### Hosts
- Server: when a `sameNumberAs` condition could not compare the two numbers, the summary starts with `Number not compared: <argument> <value>.` and the call runs only with the `confirm_token` of that summary. `callFunction` with `confirm: true` is refused (`needs_confirmation`, reason `number_not_compared`); without `PLATFORM_VAULT_KEY` there is no token, so such a call never runs. Numbers that match: `confirm: true` still runs the call.

### Assistants
- A call whose phone number could not be compared with the service's runs only with the confirm_token of its summary; confirm: true is refused (number_not_compared).
