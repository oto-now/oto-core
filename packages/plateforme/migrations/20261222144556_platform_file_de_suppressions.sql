-- La file des objets à retirer du stockage (fichiers et stockage, § Durée de vie, duplication, purge). La ligne d'un
-- fichier part en base, puis son objet, après la validation : un stockage qui refuse, ou un processus arrêté entre les
-- deux, laissait l'objet sans rien qui le retrouve. Un déclencheur inscrit chaque ligne supprimée, quel que soit le chemin
-- (service, purge, cascade d'une page ou d'une organisation, SQL), dans la transaction qui la supprime : annulée, elle
-- n'inscrit rien. `oto-platform transit purge` vide la file, sur la connexion d'administration : l'objet, puis son
-- entrée ; un objet refusé garde la sienne et se reprend à la passe suivante. La requête qui a supprimé la ligne tente
-- encore l'objet aussitôt (`removeObjects`) et laisse l'entrée : supprimer un objet absent réussit.
-- Additive : le paquet de la version précédente marche avec, sans vider la file. Un seul bloc ROLLBACK en fin de fichier.

-- 1. La table. Aucune clé vers `orgs` ni `files` : une entrée survit à l'organisation supprimée en SQL. Aucune personne.
CREATE TABLE platform.file_removals (
    file_id uuid NOT NULL,
    org_id uuid NOT NULL,
    queued_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON TABLE platform.file_removals IS 'Objets du stockage à retirer : un par ligne `files` supprimée, sous la clé `<org_id>/<file_id>`. Inscrits par un déclencheur, retirés par `oto-platform transit purge` une fois l''objet parti.';

ALTER TABLE ONLY platform.file_removals
    ADD CONSTRAINT file_removals_pkey PRIMARY KEY (file_id);

-- Les entrées d'une organisation que l'hôte supprime (`org delete`).
CREATE INDEX idx_file_removals_org_id ON platform.file_removals USING btree (org_id);

ALTER TABLE platform.file_removals ENABLE ROW LEVEL SECURITY;

-- 2. Une lecture fermée, comme celle du grand livre (`usage_ledger_select_none`) : une session n'y voit aucune ligne et
--    n'y écrit pas ; seuls le déclencheur et la connexion d'administration la touchent.
DROP POLICY IF EXISTS file_removals_select_none ON platform.file_removals;
CREATE POLICY file_removals_select_none ON platform.file_removals FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.file_removals FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.file_removals TO authenticated;

-- 3. Le déclencheur. `security definer` : la session qui supprime la ligne n'a aucun droit d'écrire la file.
CREATE FUNCTION platform.files_queue_removal() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.file_removals (file_id, org_id) values (old.id, old.org_id)
  on conflict (file_id) do nothing;
  return old;
end
$$;

REVOKE ALL ON FUNCTION platform.files_queue_removal() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS files_queue_removal ON platform.files;
CREATE TRIGGER files_queue_removal AFTER DELETE ON platform.files FOR EACH ROW EXECUTE FUNCTION platform.files_queue_removal();

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop trigger files_queue_removal on platform.files ; drop function platform.files_queue_removal() ;
--   drop table platform.file_removals (les objets encore en file restent dans le stockage : lancer `transit purge` avant).
