`20261231100000_platform_commentaires_marques_lus.sql` (commentaires, § Marquer comme lu) : table `comment_reads`, les fils que chacun a marqués lus ou non lus,
lue et écrite par la personne seule, sur un fil qu'elle lit ; elle part avec la personne ou le fil (cascades). Fonction
`comment_digest_person_reads(commentaires)`, qui a marqué lu chaque commentaire tel qu'il est écrit, au rôle du serveur seul, en session sans
personne. Additive, aucune ligne réécrite. **Elle s'applique avant que le nouveau code serve** : sans elle, l'accueil et les
commentaires d'une page ne se lisent pas. Le paquet précédent marche avec, sauf `org export`, qui refuse une table inconnue. Rollback dans le fichier.
