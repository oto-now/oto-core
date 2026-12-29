### Hosts
- Migrations: apply `20261229153000_platform_depart_et_connecteur_ferme.sql`, before or after the new code serves.
- Server: on a connector closed to the platform team, its members neither see, delete nor unshare the personal account of a former member; an administrator of the organisation does. `departedAccountsView` returns `{ accounts, withheld? }`, as `GET admin/accounts/departed` does: `withheld` says that some accounts are not shown. `listDepartedAccounts` keeps its shape.
