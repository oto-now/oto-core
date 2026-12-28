### Hosts
- Members screen: a person of the platform team who is a member of an organisation now carries an « Équipe Oto » badge, seen by every member, except in the platform team's own organisations. `listMembers` returns `platformTeam: true` for them. Apply migration `20261229100500` before deploying: the members list fails without it. No right changes.
