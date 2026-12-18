### Assistants
- `write` creating under a shared folder of your private space first answers `needs_confirmation`, who would see it, and writes nothing: ask the user, then call again with `confirm: true`.
- `node.write_many` does the same page by page: a page created under a shared private folder is refused until it carries `confirm: true`.
- `read` of a content of your private space says with whom it is shared, under `owner:` (`shared with: team Sales (read), through …`, or `shared with: no one`).

### Hosts
- MCP: `write` takes an optional `confirm` (boolean, default false, added last to its input schema), and so does each page of `node.write_many`; `read` serves `data.shared_with` on the caller's own private content.
- Server: an agent `WriteOrigin` takes `confirmable: true` when its gate carries `confirm`; a creation under a shared folder of the author's private space then throws `needs_confirmation` until `confirm: true`. `node.import_tree`, `table.import` and upload links still create in one step. No migration.
