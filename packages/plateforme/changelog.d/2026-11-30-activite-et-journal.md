### Assistants
- `read journal` no longer serves a conversation's request: a conversation without a served procedure says "no procedure", and its `request` field is always null.

### Hosts
- Server: the journal never keeps the phrase of `context` nor the words of `find` (`[masked]` in `args`, real size in `args_chars`); older lines no longer show them when read.
- Schemas: `ConversationSummary.request` is always `null` and `UsageSummary.unmatched.items[].phrase` always empty; both stay for compatibility, the screens of the package no longer read them.
- Server: statistics count an assistant call as a connection, a procedure served or read once per conversation, and a conversation by the code that opened it (`ctx.root`).
- Server: pending invitations count those without an end date; under a team filter, invitations and public links are the team's; most read contents count successful reads only.
- Migrations: `20261130150000_platform_conversation_d_un_ctx.sql` adds `ctx.root`, written when a code replaces another; additive, without it issuing a code fails.
