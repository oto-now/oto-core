### Assistants
- Arguments nested more than 32 levels deep, with an array of more than 10,000 items or more than 100,000 values in all are refused `too_large` before anything else is read.

### Hosts
- API: the JSON body of a `POST` or `PATCH` under `/api/platform/*` is read up to 10 MB (`too_large`, 413, beyond; a larger `Content-Length` is refused unread), then refused `too_large` if nested more than 32 levels deep, with an array of more than 10,000 items or more than 100,000 values in all.
- MCP: the same shape bounds apply to the arguments of every tool, before any other guard; the journal line of such a refusal keeps neither the arguments nor their size (`args` empty, `args_chars` null). The admin MCP does the same.
- MCP: `/api/mcp` and `/api/mcp-admin` read the JSON-RPC body of an authenticated request up to 4 MiB and stop there, with the same 413 as the MCP transport; a copy of the whole body was read before.
- Server: `setOpenEntry` checks that the caller administers the organisation before reading the setting sent: a member who does not gets `forbidden`, whatever the body.
