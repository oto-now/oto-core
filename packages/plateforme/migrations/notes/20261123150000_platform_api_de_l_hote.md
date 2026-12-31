`20261123150000_platform_api_de_l_hote.sql` (version 2.0.0, sa seule migration, gardée sous son nom comme
`20261122184838` en 1.10.0 : un seul fichier par version, fiche D124 ; fonctions d'un hôte, § Source par
organisation) : la table
`platform.host_apis`, une ligne par organisation au plus : l'adresse `https` de l'API de l'hôte, le document OpenAPI
servi (validé par le profil hôte de la lib de connecteurs), sa version, son `ETag`, les dates de service et de
rafraîchissement, et le dernier refus (adresse, date, problèmes) ; un refus ne remplace jamais le document servi.
Lue par les membres de l'organisation (`member_orgs()`), écrite par l'équipe plateforme (`member_orgs()` et
`is_staff()`) ; ni secret, ni colonne de personne ; jamais exportée (`NEVER_EXPORTED`). Additif ; le paquet sans elle
échoue sur le catalogue d'une organisation. Rien à relancer avant.
