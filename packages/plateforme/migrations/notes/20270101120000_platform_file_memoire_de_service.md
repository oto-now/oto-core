`20270101120000_platform_file_memoire_de_service.sql` (tableaux, § File de travail : mémoire de service et plafond de
reprises) : deux colonnes de `platform.blocks`, `last_claimed_at` et `unwritten_claims` (0 au départ, jamais négatif),
l'index `idx_blocks_node_id_last_claimed_at` qui range la file, et la modification des deux colonnes à `authenticated`,
sans l'ajout. Ni policy, ni déclencheur, ni ligne réécrite. **Elle s'applique avant que le nouveau code serve** ; le
paquet précédent marche avec, sauf `org export`, qui refuse deux colonnes inconnues, et `grants check`, qui y voit deux
droits en trop. Le passage se fait d'un trait : une écriture du paquet précédent ne remet pas le compte à 0. Lectures et
écritures de `blocks` attendent la création de l'index : environ 0,06 s pour 50 000 lignes, 0,2 s pour 200 000, 0,45 s
pour 500 000 ; au-delà, la mesure se refait à ce volume, sur des lignes inventées. 5 s d'attente d'un verrou au plus.
Rollback dans le fichier.
