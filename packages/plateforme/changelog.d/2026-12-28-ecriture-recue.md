### Assistants
- A connector function that writes also says to check first when the service answers without the expected result, with HTTP 408, or with an error under a 2xx that is not a refusal.

### Hosts
- Server: a failed `expect` of a function that writes is refused as `upstream_error` with `details.may_be_done: true`, instead of `not_found`; `details.refusal` is unchanged.
