`20270102060700_platform_purge_du_transit_sous_le_role_du_serveur.sql` (base et portabilité, § Port de base ; fichiers et stockage,
§ Fichier en transit) : quatre fonctions `security definer`, `search_path` vide, accordées au rôle du serveur seul, en session
sans personne (une transaction qui porte une personne lève 42501), par lesquelles `oto-platform transit purge` tourne sous
`platform_server` sur la connexion du serveur (`PLATFORM_DATABASE_URL`). `transit_purge_rows(organisations)` retire les lignes
échues ; `transit_purge_queue(heure, après, jusqu'à, organisations)`, en lecture, rend huit entrées au plus de la file des objets
à retirer ; `transit_purge_settle(fichier, heure, objet à part, ligne présente, heure de la passe)` efface une entrée lue ;
`transit_purge_orgs(organisations)`, en lecture, rend les identifiants des organisations. Les délais (24 heures, 10 minutes)
sont fixés et jugés en base. Additive : aucune table, colonne, policy ni index, aucun verrou de table, aucune ligne réécrite.
**Elle s'applique avant que le nouveau code serve** : le paquet sans elle échoue sur cette commande seule, sans rien supprimer,
et dit d'appliquer les migrations. Le paquet précédent marche avec, sur la connexion d'administration ; son `grants check` y
sort en code 3, base plus récente. Rollback dans le fichier.
