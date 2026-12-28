### Hosts
- MCP: `node.check` and `node.tree` no longer refuse a tree of more than 2,000 nodes. `node.check` may stop at a time limit and answer `continue_from`: call it again with that value.
- MCP: `node.import_tree` refuses a pivot whose node has an empty summary before writing anything, naming the node; it was refused node by node during the import.
