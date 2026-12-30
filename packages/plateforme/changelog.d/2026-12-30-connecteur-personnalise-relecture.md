### Hosts
- Server: a new version of a private connector is refused when a `DELETE` function is not `sensitive` with `effect: destroy`, or a `PUT` or `PATCH` function is `read`. Saved versions stay served as they are; restoring one that breaks the rule is refused, and `org import` brings its connector in removed.
- Server: an `api_key` connector may send its key in a header whose name has an underscore.
- Schemas: `PrivateConnectorChanges` gains `writes`, `ProposedFunction` gains `servedInput`, `PrivateConnectorDraft` gains `query_arrays`.
- UI: the custom connector window shows the parameters of each function, asks before a draft is lost, and gives the steps of an OAuth application in order.
### Assistants
- Saving a private connector: a `DELETE` function must be `sensitive` with `effect: destroy`; a `PUT` or `PATCH` function is never `read`.
