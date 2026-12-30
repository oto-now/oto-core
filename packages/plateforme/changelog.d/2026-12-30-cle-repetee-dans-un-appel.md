### Assistants
- `table.write` merges the rows of a call that have the same key into one row, and says which (`merged_rows`); if they contradict each other, the whole call is refused.
### Hosts
- Server: `table.write` reports one row per key, no longer one per row sent; with `create_only`, a key repeated in the call is no longer refused (`conflict`).
