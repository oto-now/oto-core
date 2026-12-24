-- Un fichier en transit peut avoir son objet sous `transit/<org_id>/<file_id>` (fichiers et stockage, § Adresse d'un
-- fichier en transit) : l'hôte y pose une règle d'expiration qui ne vise que ce préfixe, versions comprises. La ligne dit
-- où est l'objet, jamais l'état seul : un fichier entré avant garde `<org_id>/<file_id>` jusqu'à son échéance.
-- Garder un tel fichier sur une page copie d'abord l'objet à `<org_id>/<file_id>` ; `keep_copied_transit_file` rattache
-- ensuite la ligne et dit la nouvelle adresse, dans la même instruction.
-- Additive : toute ligne vaut `false`, l'adresse d'aujourd'hui ; le paquet de la version précédente marche avec, tant
-- qu'aucune ligne ne vaut `true`. Un seul bloc ROLLBACK en fin de fichier.

-- 1. Où est l'objet. Un fichier joint n'est jamais sous le préfixe qui expire : la contrainte le garde, quel que soit le chemin.
ALTER TABLE platform.files ADD COLUMN transit_object boolean DEFAULT false NOT NULL;

ALTER TABLE platform.files
    ADD CONSTRAINT files_transit_object_check CHECK (((NOT transit_object) OR (node_id IS NULL)));

COMMENT ON COLUMN platform.files.transit_object IS 'Vrai : l''objet est sous `transit/<org_id>/<id>` ; faux : sous `<org_id>/<id>`.';

GRANT INSERT(transit_object) ON TABLE platform.files TO authenticated;

-- 2. La file des objets à retirer : vrai, les deux adresses sont à retirer, celle du transit et la copie qu'une garde
--    interrompue aurait laissée. Jamais l'adresse d'une ligne présente (`oto-platform transit purge`). Une entrée reprise
--    change d'heure : la purge, qui n'efface que l'entrée qu'elle a lue, laisse celle-ci à la passe suivante.
ALTER TABLE platform.file_removals ADD COLUMN transit_object boolean DEFAULT false NOT NULL;

COMMENT ON COLUMN platform.file_removals.transit_object IS 'Vrai : l''objet `transit/<org_id>/<file_id>` est à retirer, en plus de `<org_id>/<file_id>`.';

CREATE OR REPLACE FUNCTION platform.files_queue_removal() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.file_removals as r (file_id, org_id, transit_object) values (old.id, old.org_id, old.transit_object)
  on conflict (file_id) do update
    set transit_object = r.transit_object or excluded.transit_object, queued_at = pg_catalog.clock_timestamp();
  return old;
end
$$;

REVOKE ALL ON FUNCTION platform.files_queue_removal() FROM PUBLIC, anon, authenticated;

-- 3. Garder sans copie : seulement un fichier déjà à l'adresse d'un fichier joint ; le reste au corps de 20261023120000.
CREATE OR REPLACE FUNCTION platform.keep_transit_file(p_file uuid, p_node uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.files f
     set node_id = n.id, expires_at = null
    from platform.nodes n
   where f.id = p_file
     and f.node_id is null
     and not f.transit_object
     and f.status = 'ready'
     and f.expires_at > now()
     and f.created_by = (select auth.uid())
     and f.org_id in (select platform.member_orgs())
     and n.id = p_node
     and n.org_id = f.org_id
     and n.deleted_at is null
     and n.kind <> 'table'
     and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2;
  if not found then
    raise exception 'transit file not kept' using errcode = '42501';
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.keep_transit_file(p_file uuid, p_node uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION platform.keep_transit_file(p_file uuid, p_node uuid) TO authenticated;

-- 4. Garder après la copie : mêmes conditions, pour un fichier sous `transit/`. L'objet d'origine entre en file.
--    `clock_timestamp()` : la transaction a pu attendre la ligne ; un fichier échu entre-temps est refusé. Appelée
--    sous la session de l'auteur, comme la précédente : sans copie, il ne perdrait que son propre fichier.
CREATE FUNCTION platform.keep_copied_transit_file(p_file uuid, p_node uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
begin
  update platform.files f
     set node_id = n.id, expires_at = null, transit_object = false
    from platform.nodes n
   where f.id = p_file
     and f.node_id is null
     and f.transit_object
     and f.status = 'ready'
     and f.expires_at > pg_catalog.clock_timestamp()
     and f.created_by = (select auth.uid())
     and f.org_id in (select platform.member_orgs())
     and n.id = p_node
     and n.org_id = f.org_id
     and n.deleted_at is null
     and n.kind <> 'table'
     and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2
  returning f.org_id into v_org;
  if v_org is null then
    raise exception 'transit file not kept' using errcode = '42501';
  end if;
  insert into platform.file_removals as r (file_id, org_id, transit_object) values (p_file, v_org, true)
  on conflict (file_id) do update set transit_object = true, queued_at = pg_catalog.clock_timestamp();
end
$$;

REVOKE ALL ON FUNCTION platform.keep_copied_transit_file(p_file uuid, p_node uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION platform.keep_copied_transit_file(p_file uuid, p_node uuid) TO authenticated;

-- 5. La purge des échus d'une organisation, qui rend aussi l'adresse ; la purge est celle de `purge_transit_files`, que le
--    paquet de la version précédente appelle encore.
CREATE FUNCTION platform.purge_transit_objects(p_org uuid) RETURNS TABLE(file_id uuid, in_transit_folder boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not coalesce(p_org in (select platform.member_orgs()), false) then
    raise exception 'organisation not reachable' using errcode = '42501';
  end if;
  delete from platform.erased_files e where e.org_id = p_org and e.keep_until <= now();
  return query
    delete from platform.files f
     where f.org_id = p_org and f.node_id is null and f.expires_at <= now()
    returning f.id, f.transit_object;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_transit_objects(p_org uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.purge_transit_objects(p_org uuid) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; seulement quand aucune ligne de `files` ni de `file_removals` ne vaut `true`)
--   drop function platform.purge_transit_objects(uuid) ; drop function platform.keep_copied_transit_file(uuid, uuid) ;
--   keep_transit_file : le corps de 20261023120000 ; files_queue_removal : le corps de 20261222165359 ;
--   alter table platform.file_removals drop column transit_object ;
--   alter table platform.files drop constraint files_transit_object_check, drop column transit_object.
