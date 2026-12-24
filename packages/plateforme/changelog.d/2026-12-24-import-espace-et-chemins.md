### Hosts
- MCP: `node.import_tree` takes `space` (`everyone`, `private`; without it, nothing changes) and `check_only` (writes nothing, tells what the import would do). Its answer says who sees the tree (`spaces`), gives the ids (`ids`), and cuts its lists to what an answer carries, naming them in `cut`.
- MCP: `node.tree` answers up to 200 nodes, fewer when their paths are long, so that the ids are always there: follow `continue_from`, do not count by 200.
