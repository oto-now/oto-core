### Assistants
- `admin_connector departed_accounts` lists the personal accounts of former members with their shares; `delete_account` deletes one, in two steps. An administrator never uses them.
- `admin_connector remove_account_rule` also removes a share of the account of a former member, for an administrator.

### Hosts
- API: `GET admin/accounts/departed` (`{ accounts: DepartedAccountView[] }`) and `DELETE admin/accounts/<id>` (`{ deleted: { id, label } }`), administrators only; no other account is deleted.
- Migrations: `20261218013706_platform_compte_d_un_membre_parti.sql` adds `platform.delete_departed_account` and the `members_entry_serialized` trigger (deletion and return of a member serialized); apply it before the package, nothing to rerun.
- Accounts: the personal account of a former member can no longer be probed, renamed, disabled, enabled or given a new secret, whatever rule was set before the departure (`forbidden`).
- Rights: deleting the account of a former member and removing its shares are open to the organisation's administrator and to the platform team under a current access, never under a revoked one.
- Schemas: `DepartedAccountView`, the account of a former member as an administrator sees it, with its shares.
- Server: `listDepartedAccounts` and `deleteAccount`, the services behind these routes.
