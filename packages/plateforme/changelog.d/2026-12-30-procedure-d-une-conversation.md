### Assistants
- `read journal` and `admin_journal` name the first procedure routed in a conversation, else the first one read directly, among those the caller sees; `procedure_origin` says `routed` or `read`.
### Hosts
- UI: the Journal screen names the procedure routed by any `context` call of a conversation, else the first one read directly, marked « (lue) ».
- Schemas: `ConversationSummary` gains the optional `procedureOrigin` (`routed` or `read`).
