-- La révocation de l'équipe plateforme par un client entre dans la liste des effacements (base et portabilité, § Effacements
-- gardés hors de la base ; accès de l'équipe plateforme, § Une révocation du client tient). Sans elle, une sauvegarde
-- restaurée oublierait le blocage, et l'équipe pourrait de nouveau s'ouvrir un accès. Le blocage se refait ; sa levée se
-- revoit à la main, et ne se rejoue jamais seule.
-- Une ligne porte l'organisation et l'origine du blocage, sans la personne qui l'a posé.
-- Additive : trois déclencheurs, aucune table ni colonne ; le paquet précédent marche avec. Un seul bloc ROLLBACK en fin de
-- fichier.

-- Un verrou tenu ailleurs fait échouer la migration au bout de 5 s, sans rien écrire : elle se relance.
SET LOCAL lock_timeout = '5s';

-- Un blocage posé, ou une décision du client qui en remplace un repris par la migration `20261231133000` (`history`).
CREATE TRIGGER platform_access_blocks_record_block AFTER INSERT ON platform.platform_access_blocks FOR EACH ROW WHEN ((new.lifted_at IS NULL)) EXECUTE FUNCTION platform.record_erasure('platform_access_blocked', '', '', 'org_id', 'origin');
CREATE TRIGGER platform_access_blocks_record_decision AFTER UPDATE OF origin ON platform.platform_access_blocks FOR EACH ROW WHEN (((new.lifted_at IS NULL) AND (old.origin = 'history'::text) AND (new.origin <> 'history'::text))) EXECUTE FUNCTION platform.record_erasure('platform_access_blocked', '', '', 'org_id', 'origin');
CREATE TRIGGER platform_access_blocks_record_lifting AFTER UPDATE OF lifted_at ON platform.platform_access_blocks FOR EACH ROW WHEN (((old.lifted_at IS NULL) AND (new.lifted_at IS NOT NULL))) EXECUTE FUNCTION platform.record_erasure('platform_access_allowed', '', '', 'org_id');

-- Les blocages en cours, posés avant ces déclencheurs, à leur date : une sauvegarde plus vieille qu'eux les oublierait.
INSERT INTO platform.erasures (kind, subject, at)
  SELECT 'platform_access_blocked', pg_catalog.jsonb_build_object('org_id', b.org_id, 'origin', b.origin), b.blocked_at
    FROM platform.platform_access_blocks b
   WHERE b.lifted_at IS NULL AND b.blocked_at > pg_catalog.now() - interval '120 days';

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop trigger platform_access_blocks_record_block on platform.platform_access_blocks ;
--   drop trigger platform_access_blocks_record_decision on platform.platform_access_blocks ;
--   drop trigger platform_access_blocks_record_lifting on platform.platform_access_blocks ;
--   delete from platform.erasures where kind in ('platform_access_blocked', 'platform_access_allowed') (le paquet précédent
--     ne connaît pas ces natures).
