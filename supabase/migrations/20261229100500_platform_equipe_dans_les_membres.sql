-- Migration : platform_equipe_dans_les_membres
-- Description : les membres d'une organisation qui sont de l'équipe plateforme, pour que la liste des membres le dise à tous
-- (`docs/conception/acces-de-l-equipe-plateforme.md` § La mention dans la liste des membres). `platform_staff` ne se lit que
-- de l'équipe : la fonction n'en rend que les membres de cette organisation, à qui en est.
-- Additive au sens de FR-INST-04 : une fonction neuve, aucun droit changé. Le paquet précédent ne l'appelle pas.
-- Portable : Supabase comme Postgres nu.
SET LOCAL lock_timeout = '5s';

-- Dans une organisation de l'équipe elle-même (`platform_orgs`), personne : la mention n'y apprendrait rien.
CREATE FUNCTION platform.staff_among_members(p_org uuid) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select m.user_id from platform.members m
    join platform.platform_staff s on s.user_id = m.user_id
   where m.org_id = p_org and p_org in (select platform.member_orgs()) and not platform.is_platform_org(p_org)
$$;
REVOKE ALL ON FUNCTION platform.staff_among_members(p_org uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_among_members(p_org uuid) TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.staff_among_members(uuid).
