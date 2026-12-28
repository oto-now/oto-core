### Screens
- A page, procedure or table taken over from another platform shows its original dates and names (« D'origine : créée le … par … ») next to the date and author of the last change made here.

### Hosts
- Migration `20261228043000_platform_origine_des_contenus`: two tables (`node_origins`, `row_origins`) and two functions. Additive; apply it before starting this version.
- MCP: `node.import_tree` reads version 2 of the pivot, where a node and a table row may carry `origin` (`created_at`, `updated_at`, `created_by`, `updated_by`), and takes `take_over` (administrators only; a source that carries origins is refused without it). `read` and `table.rows` answer `origin` on such content.
- CLI: `oto-platform origins forget --org <slug> [--yes]` removes a person's name, read on standard input, from these origins. An original name is a text, linked to no account: run it when you forget a person.
