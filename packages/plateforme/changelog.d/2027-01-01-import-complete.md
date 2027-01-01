### Assistants
- `node.import_tree`: `collision: "complete"` finishes an import that was cut, when `continue_from` is lost: it adds the rows a table lacks.
- `complete` leaves the rows and pages already there as they are. A row removed on purpose comes back.
- `node.import_tree` never loosens a table already there: it adds the queue, closing and proof rules of the source, and keeps those the table has. Only `overwrite` replaces its work queue.
- `node.import_tree` tells again, at every import, an attached file that never arrived.
- `node.export_tree` keeps its address and its counts in the data of its answer, however long its lists are; `cut` names the lists cut.
