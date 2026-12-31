### Hosts
- Migrations: `20261231110000_platform_retrait_anciennes_liaisons.sql` drops the four- and five-parameter signatures of `platform.link_hosted_account`, unused since 3.6.0. On a shared database, apply it once every running package is 3.6.0 or later.
