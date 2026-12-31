`20261017150000_platform_etat_des_comptes.sql` (état d'un compte, `marksAccount`) : la marque d'un compte (clé
refusée, crédits épuisés) dans `accounts.health`, sous `mark` (`{reason, at}`) ; `authenticated` perd l'insertion et
la mise à jour de `health`, qui ne s'écrit plus que par la fonction `security definer` `mark_account` : poser ou
lever la marque d'un compte d'une organisation de l'appelant, rien d'autre, sans écriture quand rien ne change.
