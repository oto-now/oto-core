### Hosts
- Migrations: `20261228180000_platform_compte_reactive_hors_file.sql` adds `platform.keep_hosted_account`, server role only, and clears once from `hosted_releases` the ids an account in use still carries. Enabling a linked account now takes its id out of the queue read by `pendingHostedReleases`. Without it, enabling an account fails.
