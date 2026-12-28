### Hosts
- Migrations: **apply `20261224113000_platform_adresse_des_fichiers_en_transit.sql` before the new code serves**: without it, no file in transit is accepted or read. Additive: two columns with a default, one constraint, two functions re-versioned with the same signatures, two new ones.
- Server: a file in transit whose object is under `transit/<org>/<file>` is read, kept on a page and purged; new ones are still written under `<org>/<file>`. Kept on a page, the object is first copied to `<org>/<file>` and both are compared (size, SHA-256); the id and the link do not change.
- CLI: `transit purge` and `org delete` also remove the objects under `transit/`.
