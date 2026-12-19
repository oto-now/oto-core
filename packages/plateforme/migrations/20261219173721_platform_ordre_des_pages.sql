-- retrait: platform.nodes.position ; plus lu depuis v3.2.0
--
-- L'ordre des pages d'un dossier (nœuds et arbre, § Ordre des frères ; E05-S10, AC-b9) : toute page a une position, dès sa
-- création (refonte demandée par Alexis le 18/12/2026). Avant, une page naissait sans position et se rangeait par son
-- chemin après les pages placées ; le premier rangement d'un dossier, puis le premier après chaque création, renumérotait
-- toutes ses pages pour figer l'ordre servi (`positionAfter`).
--
-- 1. `nodes_position_at_end`, déclencheur avant chaque ligne : une page ajoutée sans position, ou dont le parent change
--    sans que l'écriture pose sa position, prend la fin de la liste de son dossier, 1 024 après la plus grande position de
--    ses frères, ceux de la corbeille compris : une page restaurée à sa place n'en retrouve aucune à la sienne (1 024 dans
--    un dossier vide). Une position écrite est gardée (la copie rangée juste après son
--    original, `duplicateNode`). Les descendants d'une page déplacée gardent la leur : leur parent ne change pas. Il couvre
--    toutes les créations, celles du service (`insertNode` : `write`, `node.write_many`, l'import d'une arborescence) comme
--    celles de la base (dossiers d'équipe, espaces personnels, Contextes, `duplicate_subtree`), et tous les changements de
--    parent (`node.move`, la restauration sous un autre parent, le passage dans un autre espace par un déplacement). Il lit
--    les frères sous l'appelant : la RLS de `nodes` n'isole que l'organisation, il les voit tous. `security invoker` ;
--    aucun droit, aucune garde : il ne juge rien et ne touche que la position de la ligne écrite.
-- 2. Rattrapage, sous la connexion qui applique la migration (aucune garde de session ne la juge) : chaque page sans
--    position en reçoit une, dans l'ordre servi jusqu'ici (`compareSiblings` : les positions, puis les pages sans
--    position par chemin, en unités de code, soit l'ordre binaire `collate "C"` des chemins ASCII), à la suite de la plus
--    grande position de son dossier, pages à la corbeille comprises : 1 024 × rang de plus. Les positions posées ne
--    bougent pas ; l'ordre servi ne change pas. Corbeille et racine comprises. `updated_at` ne bouge pas
--    (`set_updated_at_position`).
-- 3. `nodes.position` obligatoire. Les paquets 3.2.0 et 3.3.0 n'écrivent jamais une position nulle que ce déclencheur ne
--    remplace : une page créée sans position, ou une copie passée à `duplicate_subtree` avec `p_position` nul, reçoit la
--    fin de la liste. D'où la mention de retrait depuis v3.2.0, en un temps. `set not null` prend un verrou exclusif sur
--    `nodes` et parcourt la table, comme le rattrapage : `lock_timeout` (5 s, pour cette transaction seule, la CLI
--    appliquant chaque fichier dans la sienne) fait échouer la migration, sans rien écrire, plutôt qu'attendre derrière
--    une longue transaction en bloquant toute lecture de l'arbre ; elle se relance à un moment calme.
--
-- `nodes_gesture_guard` ne change pas : il juge la position comme l'écrit 20261219033238, partie 3 (l'écriture du parent), et
-- passe avant ce déclencheur (`nodes_guard_gesture` < `nodes_position_at_end`) : la position posée au changement de
-- parent ne lui est pas soumise, le changement de parent exigeant déjà l'écriture du parent d'arrivée. Aucune autre
-- table, colonne ni fonction re-versionnée. Le paquet sans elle : une page créée sans position se range après les autres par chemin, et ranger
-- n'écrit plus que la page rangée (l'ordre d'avant ne se fige plus). Un seul bloc ROLLBACK en fin de fichier.

SET LOCAL lock_timeout = '5s';

-- 1. La fin de la liste de son dossier, pour une page ajoutée sans position ou qui change de parent.
-- Sa sûreté tient à `nodes_gesture_guard` (déclencheur `nodes_guard_gesture`), qui passe avant lui : les déclencheurs
-- `before` d'une même ligne partent dans l'ordre alphabétique de leur nom (`nodes_guard_gesture` < `nodes_position_at_end`).
-- La position qu'il pose n'est donc pas jugée par la garde ; elle n'a pas à l'être : il ne la pose qu'à une création, que
-- la garde soumet au niveau 2 sur le parent, ou à un changement de parent, qu'elle soumet déjà au niveau 2 sur le parent
-- d'arrivée. Une position fournie par l'appelant n'est jamais écrasée : la garde l'a jugée (l'écriture du parent,
-- 20261219033238, partie 3), elle reste telle quelle. Renommer l'un des deux déclencheurs peut changer cet ordre : à relire alors.
CREATE FUNCTION platform.nodes_position_at_end() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'INSERT' and new.position is not null then
    return new;
  end if;
  if tg_op = 'UPDATE' and (new.parent_id is not distinct from old.parent_id or new.position is distinct from old.position) then
    return new;
  end if;
  -- La racine n'a pas de frère : `parent_id = null` ne trouve rien, elle prend 1 024.
  new.position := 1024 + coalesce((select max(n.position) from platform.nodes n
                                     where n.org_id = new.org_id and n.parent_id = new.parent_id and n.id <> new.id), 0);
  return new;
end;
$$;

REVOKE ALL ON FUNCTION platform.nodes_position_at_end() FROM PUBLIC;

CREATE TRIGGER nodes_position_at_end BEFORE INSERT OR UPDATE OF parent_id ON platform.nodes FOR EACH ROW EXECUTE FUNCTION platform.nodes_position_at_end();

-- 2. Rattrapage : une position à chaque page qui n'en a pas, dans l'ordre servi, à la suite de son dossier.
-- >>> rattrapage des positions (relu par tests/integration/ordre-des-pages.test.ts)
UPDATE platform.nodes AS n
   SET position = r.position
  FROM (SELECT c.id,
               coalesce(m.last, 0) + 1024 * row_number() OVER (PARTITION BY c.org_id, c.parent_id ORDER BY c.path COLLATE "C") AS position
          FROM platform.nodes c
          LEFT JOIN (SELECT p.org_id, p.parent_id, max(p.position) AS last
                       FROM platform.nodes p
                      WHERE p.position IS NOT NULL
                      GROUP BY p.org_id, p.parent_id) m
            ON m.org_id = c.org_id AND m.parent_id IS NOT DISTINCT FROM c.parent_id
         WHERE c.position IS NULL) r
 WHERE n.id = r.id;
-- <<< fin du rattrapage des positions

-- 3. Une position, toujours.
ALTER TABLE platform.nodes ALTER COLUMN position SET NOT NULL;


-- ROLLBACK: (jamais exécuté depuis le paquet)
--   alter table platform.nodes alter column position drop not null ;
--   drop trigger nodes_position_at_end on platform.nodes ; drop function platform.nodes_position_at_end() ;
--   les positions posées par le rattrapage restent écrites (elles rendent l'ordre servi avant elle) ; et `positionAfter`
--   du paquet précédent, qui renumérote un dossier dont une page n'a pas de position.
