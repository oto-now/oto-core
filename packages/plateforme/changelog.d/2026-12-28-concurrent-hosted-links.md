### Assistants
- Several people can connect their own hosted account at the same time: a connection someone left unfinished no longer blocks the others.
### Hosts
- Migrations: `20261228165000_platform_liaisons_simultanees.sql` adds an overload of `platform.link_hosted_account` with `p_named`, server role only; the previous signature stays. Additive; without it, every return of a hosted link fails.
