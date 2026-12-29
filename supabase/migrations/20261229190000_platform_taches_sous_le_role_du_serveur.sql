-- Les deux tâches planifiées du paquet sous le rôle du serveur (base et portabilité, § Port de base) :
-- `oto-platform journal purge` et `oto-platform comments notify` tournaient sur la connexion d'administration, sous le
-- propriétaire des tables, que l'hôte devait donc laisser dans l'environnement de ses tâches. Elles se connectent
-- désormais par la connexion du serveur (`PLATFORM_DATABASE_URL`, rôle `platform_app`), qui ne fait que devenir
-- `platform_server`, sans personne (`request.jwt.claims` sans `sub`). Sous ce rôle, la RLS ne montre aucune ligne de
-- `comments`, `members` ni `nodes`, et rien n'accorde la suppression dans `journal`, `admin_journal`, `feedback` ni
-- `usage_ledger` : chaque geste des deux tâches passe par une fonction `security definer`, `search_path` vide, accordée
-- au rôle du serveur seul, en session sans personne (une transaction qui porte une personne lève 42501, comme
-- `host_seats_usage`). Aucune n'admet de DDL ni d'écriture hors des lignes de la tâche. Les deux tâches n'ont plus
-- besoin de l'URL du propriétaire, qui reste aux migrations et à l'outillage (`transit purge` l'exige toujours, elle
-- reste donc dans les secrets de l'hôte) ; sur elle, les deux tâches restent admises le temps que l'hôte change d'URL (la même fonction,
-- exécutée par son propriétaire).
--
-- 1. `purge_retention(jours du journal, jours des retours, mois du grand livre)` : `purge_expired` et `purge_usage`, aux
--    durées de l'hôte, leurs bornes comprises (1 à 36 500 jours, 1 à 1 200 mois, 22023 sinon) ; une durée nulle laisse sa
--    table telle quelle. Rend le nombre de lignes retirées par table. Plancher : sous le rôle du serveur, aucune durée
--    sous 12 mois (365 jours pour le journal, le journal de l'équipe plateforme et les retours, 12 mois pour le grand
--    livre ; 22023 « below the server floor » sinon), pour que l'URL de l'application ne suffise pas à vider le journal
--    ou le grand livre. Une rétention plus courte passe par la connexion du propriétaire, qui appelle `purge_expired` et
--    `purge_usage`, sans plancher.
--    `purge_at_term()` : `purge_terms_agreements` et `purge_connector_sends`, dont le terme est fixé par la base, à chaque
--    passage et sans durée : les accords donnés avant un branchement et les envois depuis un compte hébergé. La commande
--    l'appelle dans sa propre transaction : son échec n'annule pas la purge du journal. Les quatre fonctions appelées
--    restent exécutables par aucun rôle de session.
-- 2. L'email groupé des commentaires, en lecture (`stable`) : `comment_digest_pending()`, les commentaires des fils
--    ouverts sur une page hors corbeille, de toutes les organisations, avec ce que lit `recipientsOf` et ceux à qui
--    chacun est déjà parti (`mailed_to`) ; `comment_digest_members(organisations, personnes)`, l'email, le nom et le
--    dernier email des membres ; `comment_digest_readers(nœuds, personnes)`, les paires dont la personne lit encore le
--    nœud (`node_level_of` ≥ 1) ; `comment_digest_orgs(organisations)`, le nom, le logo et les adresses.
-- 3. L'email groupé des commentaires, en écriture, sur ses seules tables : `comment_digest_claim(organisation, personne,
--    heure, échéance)` prend l'heure d'un membre si son dernier email la laisse partir ; `comment_digest_failed(…)` la
--    rend et écrit au journal de l'équipe plateforme la seule ligne `cli` · `comments` · `notify` de l'échec, sans
--    adresse ; `comment_digest_mark(organisation, personne, commentaires, heure)` marque les commentaires envoyés. Une
--    organisation, un membre ou un commentaire supprimé au même instant n'arrête pas le passage : chacune verrouille
--    d'abord l'organisation (`for key share`, dans l'ordre d'`org delete`, donc sans interblocage), puis les lignes que
--    ses clés étrangères visent, et n'écrit rien pour ce qui n'existe plus ; une clé refusée malgré tout, un verrou
--    attendu au-delà du `lock_timeout` de la session ou un interblocage, rend de même « rien d'écrit » au lieu d'une erreur.
-- Additive : aucune table, colonne, policy ni index ; aucune ligne réécrite. Le paquet sans elle échoue sur ces deux
-- commandes seules ; un paquet plus ancien avec elle ne les appelle pas. Rien à relancer avant.

CREATE FUNCTION platform.purge_retention(p_journal_days integer, p_feedback_days integer, p_usage_months integer)
    RETURNS TABLE(journal bigint, admin_journal bigint, feedback bigint, usage bigint)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_journal bigint := 0;
  v_admin bigint := 0;
  v_feedback bigint := 0;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_journal_days < 365 or p_feedback_days < 365 or p_usage_months < 12 then
    raise exception 'retention below the server floor: 365 days for the journal and the feedback, 12 months for the ledger'
      using errcode = '22023', hint = 'a shorter retention runs on the owner connection (purge_expired, purge_usage)';
  end if;
  if p_journal_days is not null or p_feedback_days is not null then
    select e.journal, e.admin_journal, e.feedback into v_journal, v_admin, v_feedback
      from platform.purge_expired(p_journal_days, p_feedback_days) e;
  end if;
  return query select v_journal, v_admin, v_feedback, platform.purge_usage(p_usage_months);
end
$$;

REVOKE ALL ON FUNCTION platform.purge_retention(p_journal_days integer, p_feedback_days integer, p_usage_months integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.purge_retention(p_journal_days integer, p_feedback_days integer, p_usage_months integer) TO platform_server;

CREATE FUNCTION platform.purge_at_term()
    RETURNS TABLE(disconnected bigint, never_connected bigint, sends bigint)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select t.disconnected, t.never_connected, platform.purge_connector_sends() from platform.purge_terms_agreements() t;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_at_term() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.purge_at_term() TO platform_server;

-- Le propriétaire effectif d'une page est porté par elle ou par son ancêtre le plus proche, comme `platform.node_owner` ;
-- un « Accès complet » vise une personne, son équipe ou toute l'organisation, sur la page ou un ancêtre. Un commentaire
-- plus ancien que son organisation est venu d'ailleurs (`org import` la date de son arrivée) : il ne prévient personne.
CREATE FUNCTION platform.comment_digest_pending()
    RETURNS TABLE(id uuid, org_id uuid, thread_id uuid, author uuid, mentions text[], text text, via_assistant boolean,
                  thread_author uuid, node_id uuid, path text, title text, first boolean, earlier_authors text[],
                  owner_kind text, owner_user text, team_leads text[], admins text[], full_access text[], mailed_to text[])
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select c.id, c.org_id, c.thread_id, c.author, c.mentions::text[], c.text, c.via_assistant,
           t.created_by, n.id, n.path, n.title,
           not exists (select 1 from platform.comments e where e.thread_id = c.thread_id and (e.created_at, e.id) < (c.created_at, c.id)),
           coalesce((select pg_catalog.array_agg(distinct e.author::text) from platform.comments e
                      where e.thread_id = c.thread_id and e.author is not null and (e.created_at, e.id) < (c.created_at, c.id)), '{}'),
           o.owner_kind, o.owner_user_id::text,
           coalesce((select pg_catalog.array_agg(tm.user_id::text) from platform.team_members tm
                      where tm.role = 'lead' and o.owner_kind = 'team' and tm.team_id = o.owner_team_id), '{}'),
           coalesce((select pg_catalog.array_agg(m.user_id::text) from platform.members m where m.org_id = n.org_id and m.role = 'admin'), '{}'),
           coalesce((select pg_catalog.array_agg(distinct m.user_id::text)
                       from platform.nodes a
                       join platform.access_rules r on r.node_id = a.id and r.level = 'manage'
                       join platform.members m on m.org_id = a.org_id
                      where a.org_id = n.org_id and a.lpath operator(extensions.@>) n.lpath
                        and (r.subject_user_id = m.user_id or r.subject_org
                             or exists (select 1 from platform.team_members tm where tm.team_id = r.subject_team_id and tm.user_id = m.user_id))), '{}'),
           coalesce((select pg_catalog.array_agg(i.user_id::text) from platform.comment_mail_items i where i.comment_id = c.id), '{}')
      from platform.comments c
      join platform.orgs g on g.id = c.org_id and c.created_at >= g.created_at
      join platform.comment_threads t on t.id = c.thread_id and t.status = 'open'
      join platform.nodes n on n.id = t.node_id and n.org_id = t.org_id and n.deleted_at is null
      left join lateral (select a.owner_kind, a.owner_team_id, a.owner_user_id from platform.nodes a
                          where a.org_id = n.org_id and a.lpath operator(extensions.@>) n.lpath and a.owner_kind is not null
                          order by extensions.nlevel(a.lpath) desc limit 1) o on true
     order by c.created_at, c.id;
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_pending() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_pending() TO platform_server;

-- Le nom d'un membre : celui de son profil, sinon de son compte, nul sinon (jamais le début de son email). `sent_at_text`
-- garde la microseconde que la date de JavaScript perd, pour rendre l'heure telle quelle après un échec.
CREATE FUNCTION platform.comment_digest_members(p_orgs uuid[], p_users uuid[])
    RETURNS TABLE(org_id uuid, user_id uuid, email text, name text, sent_at timestamp with time zone, sent_at_text text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select m.org_id, m.user_id, m.email, coalesce(nullif(m.profile ->> 'name', ''), nullif(m.name, '')),
           s.sent_at, s.sent_at::text
      from platform.members m
      left join platform.comment_mails s on s.org_id = m.org_id and s.user_id = m.user_id
     where m.org_id = any (p_orgs) and m.user_id = any (p_users);
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_members(p_orgs uuid[], p_users uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_members(p_orgs uuid[], p_users uuid[]) TO platform_server;

-- Les paires (nœud, personne), rangées terme à terme dans les deux tableaux, dont la personne lit le nœud : le niveau
-- que la RLS des commentaires applique (`node_level_of` ≥ 1).
CREATE FUNCTION platform.comment_digest_readers(p_nodes uuid[], p_users uuid[])
    RETURNS TABLE(node_id uuid, user_id uuid)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select p.node_id, p.user_id
      from unnest(p_nodes, p_users) as p(node_id, user_id)
      join platform.nodes n on n.id = p.node_id
     where platform.node_level_of(p.user_id, n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 1;
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_readers(p_nodes uuid[], p_users uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_readers(p_nodes uuid[], p_users uuid[]) TO platform_server;

CREATE FUNCTION platform.comment_digest_orgs(p_orgs uuid[])
    RETURNS TABLE(id uuid, slug text, name text, logo_url text, hosts text[])
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select o.id, o.slug, o.name, o.brand ->> 'logo_url',
           coalesce((select pg_catalog.array_agg(d.host) from platform.org_domains d where d.org_id = o.id), '{}')
      from platform.orgs o where o.id = any (p_orgs);
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_orgs(p_orgs uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_orgs(p_orgs uuid[]) TO platform_server;

-- Prend l'heure d'un membre en une instruction : `comment_mails` passe à `p_now` si son dernier email date d'avant
-- `p_due_before`. Faux sans ligne écrite : un autre passage vient de le servir, il n'est plus membre, ou son
-- organisation est supprimée au même instant.
CREATE FUNCTION platform.comment_digest_claim(p_org uuid, p_user uuid, p_now timestamp with time zone, p_due_before timestamp with time zone)
    RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  perform 1 from platform.orgs g where g.id = p_org for key share;
  insert into platform.comment_mails as s (org_id, user_id, sent_at)
  select m.org_id, m.user_id, p_now from platform.members m where m.org_id = p_org and m.user_id = p_user for key share of m
  on conflict (org_id, user_id) do update set sent_at = excluded.sent_at where s.sent_at <= p_due_before;
  return found;
exception when foreign_key_violation or lock_not_available or deadlock_detected then
  return false;
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_claim(p_org uuid, p_user uuid, p_now timestamp with time zone, p_due_before timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_claim(p_org uuid, p_user uuid, p_now timestamp with time zone, p_due_before timestamp with time zone) TO platform_server;

-- Un envoi en échec : l'heure prise à `p_now` revient à `p_previous` (supprimée s'il n'y en avait pas), et la ligne de
-- l'échec s'écrit au journal de l'équipe plateforme, la personne par son identifiant, l'erreur par son code. Rien pour
-- une organisation supprimée pendant l'envoi : l'heure est partie avec elle.
CREATE FUNCTION platform.comment_digest_failed(p_org uuid, p_user uuid, p_now timestamp with time zone, p_previous timestamp with time zone,
                                               p_error text, p_duration_ms integer)
    RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  perform 1 from platform.orgs g where g.id = p_org for key share;
  if not found then
    return;
  end if;
  if p_previous is null then
    delete from platform.comment_mails s where s.org_id = p_org and s.user_id = p_user and s.sent_at = p_now;
  else
    update platform.comment_mails s set sent_at = p_previous where s.org_id = p_org and s.user_id = p_user and s.sent_at = p_now;
  end if;
  insert into platform.admin_journal (org_id, method, tool, op, target, is_error, error, duration_ms)
  values (p_org, 'cli', 'comments', 'notify', 'user:' || p_user::text, true, p_error, p_duration_ms);
exception when foreign_key_violation or lock_not_available or deadlock_detected then
  return;
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_failed(p_org uuid, p_user uuid, p_now timestamp with time zone, p_previous timestamp with time zone, p_error text, p_duration_ms integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_failed(p_org uuid, p_user uuid, p_now timestamp with time zone, p_previous timestamp with time zone, p_error text, p_duration_ms integer) TO platform_server;

-- Marque les commentaires envoyés à un membre ; un commentaire supprimé entre-temps, ou une personne qui n'est plus
-- membre, n'écrit aucune ligne, sans faire perdre la marque des autres (`for key share` relit la ligne après
-- l'attente) ; un commentaire déjà marqué reste tel quel. Rend le nombre de lignes écrites.
CREATE FUNCTION platform.comment_digest_mark(p_org uuid, p_user uuid, p_comments uuid[], p_now timestamp with time zone)
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_marked integer;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  perform 1 from platform.orgs g where g.id = p_org for key share;
  insert into platform.comment_mail_items (comment_id, user_id, org_id, sent_at)
  select c.id, m.user_id, c.org_id, p_now
    from platform.comments c join platform.members m on m.org_id = c.org_id and m.user_id = p_user
   where c.org_id = p_org and c.id = any (p_comments)
     for key share of c, m
  on conflict do nothing;
  get diagnostics v_marked = row_count;
  return v_marked;
exception when foreign_key_violation or lock_not_available or deadlock_detected then
  return 0;
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_mark(p_org uuid, p_user uuid, p_comments uuid[], p_now timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_mark(p_org uuid, p_user uuid, p_comments uuid[], p_now timestamp with time zone) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne les appelle pas)
--   drop function platform.comment_digest_mark(uuid, uuid, uuid[], timestamptz) ;
--   drop function platform.comment_digest_failed(uuid, uuid, timestamptz, timestamptz, text, integer) ;
--   drop function platform.comment_digest_claim(uuid, uuid, timestamptz, timestamptz) ;
--   drop function platform.comment_digest_orgs(uuid[]) ; drop function platform.comment_digest_readers(uuid[], uuid[]) ;
--   drop function platform.comment_digest_members(uuid[], uuid[]) ; drop function platform.comment_digest_pending() ;
--   drop function platform.purge_at_term() ; drop function platform.purge_retention(integer, integer, integer).
