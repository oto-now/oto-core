### Assistants
- `admin_connector departed_accounts` lists the personal accounts of former members with their shares; `delete_account` deletes one, in two steps. An administrator never uses them.
- `admin_connector remove_account_rule` also removes a share of the account of a former member, for an administrator.

### Hosts
- API: `GET admin/accounts/departed` (`{ accounts: DepartedAccountView[] }`) and `DELETE admin/accounts/<id>` (`{ deleted: { id, label } }`), administrators only; no other account is deleted.
- Migrations: `20261216120731_platform_compte_d_un_membre_parti.sql` adds `platform.delete_departed_account`; apply it before the package, nothing to rerun.
- Schemas: `DepartedAccountView`, the account of a former member as an administrator sees it, with its shares.
- Server: `listDepartedAccounts` and `deleteAccount`, the services behind these routes.
