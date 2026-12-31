`20261231110000_platform_retrait_anciennes_liaisons.sql` (retrait déclaré, plus lu depuis v3.6.0) : retire les signatures à
quatre et à cinq paramètres de `link_hosted_account`, gardées pour les paquets d'avant ; celle à six reste, inchangée.
Aucune ligne lue ni écrite. Un paquet d'avant la 3.6.0 ne lie plus de compte sur cette base. 5 s d'attente d'un verrou
au plus. Rollback dans le fichier.
