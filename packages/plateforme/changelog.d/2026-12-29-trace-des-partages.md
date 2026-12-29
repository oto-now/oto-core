### Hosts
- Database: apply `20261229170300_platform_trace_des_partages.sql` before the code. When a personal account connected under an agreement is deleted, its share history is kept in `account_share_proofs` as long as that agreement. Until the package is updated, `org export` refuses the unknown table.
- Command: `oto-platform agreements read` also returns `shares`, the history of who received the accounts of these people. `org delete` counts what it leaves.
