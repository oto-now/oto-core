### Assistants
- `call`: the summary of a sensitive function carries a `confirm_token` (in its fields and its text); call again with the same arguments and `confirm` set to it after the user's explicit approval.
- A `confirm_token` is bound to the person, the function, its arguments, the team and the account, and expires after an hour.
- `confirm: true`, an expired or altered token, or a token of another call returns a new summary, and nothing runs.
- `node.share` works in two steps: a summary of who would get what on which page, then the confirmation.
- `node.share` without approval refuses a vague name (`invalid_arguments`, the candidates listed) or a rule to remove that does not exist, instead of a summary.

### Hosts
- MCP: with `PLATFORM_VAULT_KEY` set, a sensitive function runs only on the `confirm_token` of its summary; without it, `confirm: true` is still accepted, and the server log says so once per process. The `confirm` field of `call` also accepts a string.
- Server: the summary of `node.share` raises `invalid_arguments` for a name that matches several members or teams (`details.candidates`, also in the message) and for `level: "remove"` on a subject without a rule here; the call with approval still answers them as before.
- Server: `callFunction` keeps `confirm: true`. The journal line of a sensitive call writes `confirm: true` only when it ran on an approval, and never keeps the token.
- Journal: a `confirm` sent as a string is masked as soon as the line opens, before the arguments are cut at 2,048 characters: a call refused before the decision (inactive function, invalid arguments, team or account refused), or to a function that is not sensitive, keeps `confirm: "[masked]"`.
