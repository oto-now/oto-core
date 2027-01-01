### Assistants
- A row claimed three times with nothing written to it is set aside, and the table says so.
- If you regularly go over the same rows, have the assistant write the date and time of its pass: writing the same value again is not a write.
- `table.claim` serves the rows served least recently first, a new row ranking by its creation; a row whose lease expired no longer comes first.
- `table.claim` counts and names the rows set aside; `table.rows` and `table.release` return `unwritten_claims` and `set_aside`.
### Hosts
- Migrations: apply `20270101120000` before the package; `blocks` waits while its index is built (0.45 s for 500,000 rows).
- Migrations: the previous package works with it, except `org export` (refused) and `grants check` (exits with 3).
- Migrations: switch every server at once; until then, a write by the previous package leaves a row set aside.
- Schemas: a stored table header may carry `lifecycle.max_unwritten_claims` (1 to 20), read without effect; no door writes it.
