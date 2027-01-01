### Assistants
- `table.write` and `table.import` take `time_zone`, e.g. `Europe/Paris`, for the times written without one; the answer says how many.
- A time that happens twice or does not exist when the clocks change is refused, with what to write instead.
- `table.import` with `create`, an upload link and a ZIP import name the columns left as text because their times have no time zone.
### Hosts
- UI: the CSV import reads the times without a time zone in Paris time, and says it before sending; how dates are read is announced to screen readers.
- API: `POST tables/import` takes `time_zone`, an IANA name, and answers `read_in` when a time was read in it.
