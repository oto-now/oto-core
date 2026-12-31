### Hosts
- UI: `EcranConnecteurs` disables adding a connector at `accounts_per_owner_max` when the page passes `orgLimitsView(db, identity)` as `donnees.limites`, for every member. Without it, nothing changes.
- Schemas: `OrgLimitsView.accountsPerOwnerMax`, optional: the limit set by the host, absent without one.
