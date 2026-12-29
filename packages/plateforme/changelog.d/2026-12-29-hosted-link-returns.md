### Assistants
- A request to connect a hosted account closes at its fifth refused return; the person starts again.
### Hosts
- Migrations: `20261229161500_platform_retours_d_un_branchement.sql` adds `hosted_link_requests.return_count`, `platform.take_hosted_return` and `platform.settle_hosted_return`, server role only. Additive; without it, every return of a hosted link fails.
