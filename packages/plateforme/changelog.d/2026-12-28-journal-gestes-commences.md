### Assistants
- A call that writes, sends or deletes is recorded in the journal before it runs. When it cannot be recorded, nothing is done and the refusal says so: retry in a moment.
- `read journal` and `admin_journal` show such a call whose end was never recorded as "STARTED, end unknown" (`is_error: null`, `unfinished: true`): check what was done before retrying.
### Hosts
- Every call is journaled as soon as it ends, whether or not the client waited for the answer; `defer` only keeps the process alive until the last line is written. No migration.
- A call that writes has two lines in `platform.journal` (and `platform.admin_journal`): one whose `method` ends with `:started`, then its outcome, both with the same `args._started`. A query of your own that counts calls must filter `method = 'tools/call'`.
- A host admin tool without `readOnly: true` is recorded before it runs. Usage gains `totals.unfinished`.
