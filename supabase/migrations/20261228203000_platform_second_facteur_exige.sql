-- Migration : platform_second_facteur_exige
-- Description : une organisation peut exiger un second facteur de toute personne qui y entre
-- (`docs/conception/second-facteur-exige.md`). La base garde l'exigence et qui peut la changer ; la preuve d'un second facteur
-- est lue dans le jeton par le serveur, qui refuse l'entrée (`identityInOrg`). Éteinte partout par défaut.
-- Additive au sens de FR-INST-04 : une table et deux fonctions neuves. Le paquet précédent continue de servir, sans connaître
-- l'exigence : aucune ne se pose avant que toutes les instances servent ce paquet.
-- Portable : Supabase comme Postgres nu.
SET LOCAL lock_timeout = '5s';

-- 1. L'exigence : une ligne par organisation qui l'a posée. Aucune colonne de personne : qui l'a posée ou levée est au journal
--    de l'organisation, écrit dans la même transaction.
CREATE TABLE platform.second_factor_orgs (
    org_id uuid PRIMARY KEY REFERENCES platform.orgs(id) ON DELETE CASCADE,
    required_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE platform.second_factor_orgs ENABLE ROW LEVEL SECURITY;
-- Une lecture fermée : une ligne cachée par la RLS se lirait « rien d'exigé », et ouvrirait. Seule la fonction ci-dessous répond.
CREATE POLICY second_factor_orgs_select_none ON platform.second_factor_orgs FOR SELECT TO authenticated USING (false);
REVOKE ALL ON TABLE platform.second_factor_orgs FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.second_factor_orgs TO authenticated;

-- 2. Depuis quand l'organisation l'exige ; nul : elle ne l'exige pas. Répond à toute session, membre ou non.
CREATE FUNCTION platform.second_factor_since(p_org uuid) RETURNS timestamp with time zone
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select s.required_at from platform.second_factor_orgs s where s.org_id = p_org
$$;
REVOKE ALL ON FUNCTION platform.second_factor_since(p_org uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.second_factor_since(p_org uuid) TO authenticated;

-- 3. Poser ou lever l'exigence, et l'écrire au journal, d'un seul tenant : sans la ligne, rien ne change. Réservée au rôle du
--    serveur, qui a lu la preuve de l'appelant. Un administrateur membre de l'organisation ; jamais une personne de l'équipe
--    plateforme, ni qui a tenu ou accordé un de ses accès. Rend `true` si quelque chose a changé.
CREATE FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_caller uuid := (select auth.uid());
begin
  if p_required is null or v_caller is null
     or not exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = v_caller and m.role = 'admin')
     or exists (select 1 from platform.platform_staff s where s.user_id = v_caller)
     or exists (select 1 from platform.platform_grants g where v_caller in (g.user_id, g.granted_by)) then
    raise exception 'set_second_factor is reserved to an administrator who is a member of the organisation, not of the platform team' using errcode = '42501';
  end if;
  if p_required then
    insert into platform.second_factor_orgs (org_id) values (p_org) on conflict do nothing;
  else
    delete from platform.second_factor_orgs s where s.org_id = p_org;
  end if;
  if not found then
    return false;
  end if;
  insert into platform.journal (org_id, user_id, method, tool)
  values (p_org, v_caller, 'api', case when p_required then 'second factor required' else 'second factor lifted' end);
  return true;
end;
$$;
REVOKE ALL ON FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; les organisations qui l'exigent se rouvrent : les relever avant)
--   drop function platform.set_second_factor(uuid, boolean) ; drop function platform.second_factor_since(uuid) ;
--   drop table platform.second_factor_orgs.
