`20261231140000_platform_sources_d_une_page.sql` (sources d'une page, § La table et § Les droits) : la table `citations`,
lue par qui lit la page et la cible, écrite par ses fonctions seules ; `hidden_citations` et `set_citations`, neuves ;
`open_draft`, `publish_node`, `discard_draft` et `duplicate_subtree` re-versionnées (mêmes signatures, mêmes privilèges) :
elles emportent les sources. Additive, aucune ligne réécrite. **Elle s'applique avant le code qui s'en sert** ; le paquet
précédent marche avec, sauf `org export`, qui refuse une table inconnue, et `grants check`, qui sort en 3 (base plus
récente). 5 s d'attente d'un verrou au plus. Rollback dans le fichier.
