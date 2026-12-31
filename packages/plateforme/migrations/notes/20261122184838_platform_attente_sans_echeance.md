`20261122184838_platform_attente_sans_echeance.sql` (version 1.10.0, sa seule migration, gardée sous
son nom comme `20261028090000` en 1.6.2 : un seul fichier par version, fiche D124 ; identité et connexion, § Personne en attente, sans email) : `invitations.expires_at` facultatif, sa valeur
par défaut (sept jours) gardée pour l'invitation envoyée par email ; nul, l'inscription sans email de `member.add`
(`registerInvitation`), qui n'expire pas. `authenticated` reçoit `insert(expires_at)`. Six fonctions recréées,
privilèges redits à l'identique, où une échéance nulle compte comme ouverte : `invitations_guard`
(`already_invited`), `accept_invitations`, `identity_for_caller`, `hook_before_user_created`, `org_usage` et
`join_org` (plafond des membres). Aucune ligne réécrite ; le paquet sans elle échoue sur `member.add`. Rien à
relancer avant. Rollback dans le fichier.
