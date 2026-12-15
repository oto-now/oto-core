-- L'aperçu de la mise au plafond des sièges par le serveur de l'hôte (connecteurs et comptes, § Sièges désignés) : avant
-- de baisser un plafond, l'hôte dit combien de désignations `syncHostSeats` retirerait et combien de comptes il
-- désactiverait (`previewHostSeats`). Sans personne connectée, la RLS ne montre aucune ligne au rôle du serveur, et l'hôte
-- n'a aucun droit sur `platform` : la lecture passe par une fonction.
-- `preview_host_seats(organisation, connecteur, plafond)`, accordée au rôle du serveur seul, en lecture (`stable`), sans
-- appelant (session du serveur sans personne, `withRunnerSession`) : les désignations au-delà du plafond, rangées comme
-- `trim_host_seats` les garde (date de désignation puis personne, les premières gardées), et les comptes de ces personnes
-- sur ce connecteur dans l'organisation que leur retrait passerait `disabled` (ceux qui ne le sont pas déjà, comme
-- `release_seat_holder`). Rien n'est écrit : ni désignation, ni compte, ni `hosted_releases`, ni journal ; aucun verrou
-- n'est pris, l'aperçu est un instantané qu'une désignation ou un retrait simultanés peuvent changer. Une organisation
-- inconnue lève P0002 ; un plafond absent ou négatif, 22023 ; une transaction qui porte une personne, 42501.
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue sur `previewHostSeats` seul.

CREATE FUNCTION platform.preview_host_seats(p_org uuid, p_connector text, p_max integer) RETURNS TABLE(removed_designations integer, disabled_accounts integer)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- La session du serveur sans personne seule (`withRunnerSession`), comme `trim_host_seats` : `platform_server` sert aussi
  -- aux transactions faites au nom d'une personne, qui n'appellent pas cette fonction.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_max is null or p_max < 0 then
    raise exception 'preview_host_seats needs a ceiling of 0 or more' using errcode = '22023';
  end if;
  if not exists (select 1 from platform.orgs o where o.id = p_org) then
    raise exception 'organisation not found' using errcode = 'P0002';
  end if;
  return query
    with beyond as (
      select s.user_id from platform.connector_seats s
       where s.org_id = p_org and s.connector = p_connector
       order by s.assigned_at, s.user_id
       offset p_max
    )
    select (select count(*)::integer from beyond),
           (select count(*)::integer from platform.accounts a
             where a.org_id = p_org and a.connector = p_connector and a.owner_kind = 'user'
               and a.owner_user_id in (select b.user_id from beyond b) and a.status <> 'disabled');
end
$$;

REVOKE ALL ON FUNCTION platform.preview_host_seats(p_org uuid, p_connector text, p_max integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.preview_host_seats(p_org uuid, p_connector text, p_max integer) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne l'appelle pas)
--   drop function platform.preview_host_seats(uuid, text, integer).
