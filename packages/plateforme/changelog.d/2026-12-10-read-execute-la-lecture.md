### Assistants
- `read {path: "<function>", arguments: {...}}` runs a function that only reads and has no cost or effect; any other is refused with the `call` to make instead, and nothing runs.
- Without `arguments`, `read` still returns the contract; `team` and `account` choose the account of a read, as on `call`.

### Hosts
- MCP: `read` gains three optional fields, `arguments`, `team` and `account`, and its description grows. With `arguments`, `read` runs through `runCall` (same checks, journal with the function as target) a function of class `read` outside `<connector>_act` that is: from a described connector, marked `free_read` (`freeRead`); from the package, in the closed list `NATIVE_READ_RUNS` (not `node.export_tree` nor `job.read`); from the host, any. Any other is refused (`invalid_arguments`). `read` keeps `openWorldHint: false`. A client may allow `read` for good and keep asking for `call`.
- Server: `registerConnectors` accepts the function key `freeRead` (rule 28 of `connectors`), only `true` on a read outside `_act`, by `GET`, without `cost`, `background` or `async`; otherwise the function is refused. No shared description carries it yet: `read` runs no connector function until one does.
