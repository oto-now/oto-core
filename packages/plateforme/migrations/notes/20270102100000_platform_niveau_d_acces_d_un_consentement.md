`20270102100000_platform_niveau_d_acces_d_un_consentement.sql` (connecteurs et comptes, § Consentement d'une personne) : deux
colonnes nullables, `connector_consents.access_level` et `accounts.access_level`, le niveau d'accès choisi au départ d'un
consentement puis gardé par le compte, chacune avec sa contrainte de forme. Aucune ligne réécrite : un compte déjà connecté
reste sans niveau gardé, et sert toutes ses fonctions comme avant. **À appliquer avant le code** : sans elle, la lecture des
comptes échoue. Le paquet précédent marche avec ; il ne lit pas ces colonnes, et un compte connecté en lecture y garde les
seuls droits que le tiers lui a accordés. 5 s d'attente d'un verrou au plus. Rollback dans le fichier : garder les colonnes.
