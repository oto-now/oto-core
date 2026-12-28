### Hosts
- CLI: `oto-platform transit purge` also removes the expired tree exports of every organisation. Its storage key needs the right to list the bucket, as `org delete` already does; a refused list is reported and exits 1.
