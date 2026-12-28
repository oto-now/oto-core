### Assistants
- `node.count` counts a folder and everything under it: pages, procedures, tables with their rows and filled cells, attached files, broken links. `node.import_tree` with `check_only` counts the same in the source, to compare.

### Hosts
- MCP: new catalog function `node.count` (class `read`). `node.import_tree` with `check_only` also answers `source` and `source_tables`. `node.check` reads every row of a table, no longer the first 5,000.
