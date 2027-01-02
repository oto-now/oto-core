### Assistants
- A `date` or `datetime` column stores a year `2026`, a month `2026-09` or a day `2026-09-24` as written; the number `2026` is still refused.
- A CSV also reads `09/2026` as a month; "Read day first" counts only the dates that have a day.
- A new column becomes `date` if it holds at least a day, `datetime` at least an instant; months alone stay a text.
### Hosts
- Server: do not skip the version before this one: it reads years, months and days alone in `datetime`. Going back below it leaves such values unread.
