### Assistants
- One write can now delete a block and add another under its key, or give a block the key another block leaves: it no longer fails on a key already used.

### Hosts
- API: `POST nodes/restore` of a whole page no longer fails with `conflict` when a block created since holds the key of a block of the chosen version: the version takes the key back, and the block that held it is deleted with the rest of what came after. Nothing to do.
- Server: the draft write (`writeNode`, `restoreRevision`) first takes a key away from a block that leaves it in the same write (deleted, or its key changes), then writes the block that takes it. Nothing to do.
