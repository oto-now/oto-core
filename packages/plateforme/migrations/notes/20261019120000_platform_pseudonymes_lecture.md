`20261019120000_platform_pseudonymes_lecture.sql` (pseudonymisation, J2) : `select` sur `platform.pseudonym_orgs`
pour `authenticated`, sous la politique `pseudonym_orgs_select_member` (les organisations de l'appelant) : toute
table de `platform` porte la RLS et une politique (suite d'isolation). La ligne ne nomme personne et ne porte aucune
clé ; aucune session ne l'écrit.
