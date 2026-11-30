### Assistants
- A table created by `table.import` keeps each CSV header as its column's label when it differs from the column name (« Montant estimé » for `montant_estime`).

### Hosts
- Schemas: `inferTable(rows, names, headers?)` takes the header line as an optional third argument, and sets `label` on each column whose trimmed header differs from its name and holds 1 to 100 characters; `ImportColumn` gains `label` (optional).
- UI: a table created by importing a CSV on screen, or by converting a simple table, keeps the same labels; a type chosen in the import dialog keeps the label.
- UI: the grid of a table screen shows its column headers in sentence case, no longer in mono capitals; the grid sets the existing opt-in `data-compacte` of `table.css`, whose sorted or hovered column header now takes the ink color, and no other table changes.
