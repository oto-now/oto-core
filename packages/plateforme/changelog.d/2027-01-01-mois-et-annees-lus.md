### Assistants
- A filter on a `date` or `datetime` column takes a day, a month `2026-09` or a year `2026`; writing a month, a year, or a day alone in `datetime` is still refused.
- `table.rows`, `table.aggregate` and `table.claim` name the rows whose date is too imprecise for a bound, in text and in `left_out`.
### Hosts
- UI: a month or a year is shown as such; the foot of a table says how many rows a date filter could not place.
