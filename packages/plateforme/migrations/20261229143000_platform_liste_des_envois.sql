-- La liste des envois d'une personne depuis ses comptes hébergés (`docs/conception/connecteurs-et-comptes.md` § Liste des
-- envois ; proposé), sur la table des plafonds (`connector_sends`, 20261229135500).
-- 1. `target_ciphertext`, `message_ciphertext` : le destinataire et l'identifiant du message, chiffrés par l'application
--    sous la clé du coffre, liés à la ligne ; lus par le rôle du serveur seul, sous la politique de la personne. Le texte
--    d'un message ne s'écrit nulle part.
-- 2. `note_send` : les pose, chacun une fois, sur un envoi de l'appelant.
-- 3. `purge_connector_sends`, re-versionnée à signature identique : quatre-vingt-dix jours au lieu de deux, le temps qu'une
--    personne relise et conteste ce qui est parti de son compte. Les plafonds ne lisent que vingt-quatre heures.
--
-- Additif : deux colonnes nulles, aucune ligne réécrite. S'applique avant le code qui y écrit ; le paquet d'avant marche avec.
ALTER TABLE platform.connector_sends ADD COLUMN target_ciphertext text;
ALTER TABLE platform.connector_sends ADD COLUMN message_ciphertext text;

GRANT SELECT(target_ciphertext,message_ciphertext) ON TABLE platform.connector_sends TO platform_server;

CREATE FUNCTION platform.note_send(p_id uuid, p_target text, p_message text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.connector_sends s
     set target_ciphertext = coalesce(s.target_ciphertext, p_target), message_ciphertext = coalesce(s.message_ciphertext, p_message)
   where s.id = p_id and s.user_id = (select auth.uid());
  return found;
end
$$;

REVOKE ALL ON FUNCTION platform.note_send(p_id uuid, p_target text, p_message text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.note_send(p_id uuid, p_target text, p_message text) TO platform_server;

CREATE OR REPLACE FUNCTION platform.purge_connector_sends() RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_purged bigint;
begin
  delete from platform.connector_sends s where s.reserved_at < pg_catalog.now() - interval '90 days';
  get diagnostics v_purged = row_count;
  return v_purged;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_connector_sends() FROM PUBLIC, anon, authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet ; la liste perd ses destinataires, les plafonds restent)
--   purge_connector_sends : reprendre son corps de 20261229135500 ;
--   drop function platform.note_send(uuid, text, text) ;
--   alter table platform.connector_sends drop column target_ciphertext, drop column message_ciphertext.
