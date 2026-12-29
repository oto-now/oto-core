### Hosts
- Server: `exportOrganization`, from `/operator`, takes `exportedSends` of `/server` and exports like `oto-platform org export`. The archive of one person (`privateSpace`) then holds `envois.jsonl`, the sends of the last ninety days the screen shows them, without the text. Call it from a script that declares your connectors, with `PLATFORM_VAULT_KEY`.
- CLI: `oto-platform org export --private-space` now refuses a person who has a send or a linked hosted account, and names `exportOrganization`.
- CLI: the notice of an organisation's archive says what the usage statement names. With `exportOrganization`, it also says that the agreements and the sends of hosted accounts are left out, naming only the connectors you give a `hostedLinks` port.
