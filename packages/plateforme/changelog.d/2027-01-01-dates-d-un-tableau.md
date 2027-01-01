### Assistants
- A `datetime` column also takes a space for `T`, and an offset written `+0200` or `+02`; the value is stored in UTC.
- A CSV reads `24/09/2026` and `24/09/2026 14:30 +0200` day first, and the answer says it; `table.write`, keys and filters refuse them.
- A refused date says what to write instead.
- A date or key sent exactly as stored designates what is stored, in every function that takes a key: an export imported back changes no date.
- `table.aggregate` groups two forms of one instant together.
### Hosts
- UI: a text that is not of the type of its date column is shown as stored, on the public page too; the CSV import says which dates it reads day first.
