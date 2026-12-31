`20261231130000_platform_revocation_du_client.sql` : une révocation faite par le client bloque toute ouverture
d'accès de l'équipe plateforme (`platform_access_blocks`), jusqu'à `allow_platform_access` ; retirer ou rétrograder une
personne ferme ses accès. Reprend les révocations d'avant, sauf où un accès a été ouvert depuis. À appliquer avant le
paquet, dont l'écran des accès échoue sans elle ; le paquet précédent continue de servir, sauf `org export`, qui refuse
une table inconnue. Rollback dans le fichier.
