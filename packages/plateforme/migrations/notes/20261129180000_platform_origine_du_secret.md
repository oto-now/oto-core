`20261129180000_platform_origine_du_secret.sql` (version 2.2.0, sa seule migration, gardée sous son nom comme
`20261127170000` en 2.1.0 : un seul fichier par version, fiche D124 ; connecteurs privés, exposition, § Origine d'un secret) : la colonne
`platform.accounts.secret_origin`, l'origine de la définition servie d'un connecteur privé quand le secret d'un de ses
comptes est posé ; à l'appel, une origine changée depuis refuse le compte jusqu'à une nouvelle saisie. Nulle pour un
compte d'un connecteur de l'instance. Lue par `authenticated`, mise à jour sous le rôle du serveur seul
(`platform_server`), avec le secret. Additif ; le paquet sans elle échoue sur la saisie d'un secret et sur l'appel
d'un compte. Rien à relancer avant.
