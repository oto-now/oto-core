### Assistants
- `node.check` stops cleanly on a very large table and says how far it read (`partial`).
### Hosts
- Server: `node.import_tree` checks the write level of a page before it downloads its files.
- Migrations: `20261229133500_platform_fichiers_droit_d_ecriture.sql` asks for the write level on a page to insert a file on it, as the service does. Additive.
