`20261127170000_platform_connecteurs_prives.sql` (version 2.1.0, sa seule migration, gardée sous son nom comme
`20261123150000` en 2.0.0 : un seul fichier par version, fiche D124 ; connecteurs privés, § Stockage) : les tables
`platform.private_connectors` (un connecteur privé par espace servi `custom_…`, unique dans l'organisation ; sa clé
interne `custom_<8 hex>`, unique dans l'instance ; sa version servie ; son retrait, qui garde clé et historique) et
`platform.private_connector_versions` (chaque version enregistrée, en ajout seul : le document validé, la version
qu'un retour reprend, sa purge, sa date ; clé composée qui la garde dans l'organisation de son connecteur ; seule la
commande `private-connector purge-version`, sous le rôle propriétaire, remplace un document par un tombeau `{}`). La
version servie existe toujours (clé étrangère contrôlée en fin de transaction). Lues par les membres
de l'organisation (`member_orgs()`) ; écrites sous le rôle du serveur seul (`platform_server` : `insert`, et
`update(version, removed_at)` sur la première), pour l'équipe plateforme sur une organisation qu'elle atteint
(`member_orgs()` et `is_staff()`) ; aucune suppression sous une session. Ni secret, ni colonne de personne ; jamais
exportées (`NEVER_EXPORTED`), supprimées avec l'organisation. Additif ; le paquet sans elles échoue sur
l'administration d'un connecteur privé. Rien à relancer avant.
