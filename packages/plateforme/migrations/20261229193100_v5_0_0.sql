-- Version 5.0.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 4 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne des parties
-- n'est changée ; une est ajoutée ci-dessous, le plafond d'attente.

-- Au-delà de 5 s d'attente d'un verrou (`orgs`, `nodes`, `members` et `comment_threads`, que visent les clés étrangères des
-- deux tables neuves : leurs écritures attendent un instant, pas leurs lectures), la migration échoue sans rien écrire,
-- plutôt qu'attendre derrière une longue transaction en bloquant les autres ; elle se relance. Pour cette transaction seule :
-- la CLI applique chaque fichier dans la sienne.
SET LOCAL lock_timeout = '5s';

-- ====================================================================================================
-- Partie 1 sur 4 : écrite en 20261229190000_platform_taches_sous_le_role_du_serveur.sql.
-- ====================================================================================================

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

-- ====================================================================================================
-- Partie 2 sur 4 : écrite en 20261229191000_platform_favoris.sql.
-- ====================================================================================================

-- Migration : platform_favoris
-- Description : les favoris de chacun. Une ligne par personne et par contenu : le menu les montre en tête, à elle seule.
-- Sans elle, un contenu ouvert tous les jours se cherche dans tout l'arbre, ou se garde dans un seul navigateur.
--
-- La personne ne lit, n'ajoute et ne retire que ses propres lignes ; elle n'ajoute qu'un contenu de son organisation
-- qu'elle lit (`node_level_for` >= 1). Un favori n'ouvre aucun droit : devenu illisible, il ne se montre plus, et revient
-- avec la lecture. L'ordre est celui de l'ajout. Une personne retirée de l'organisation ou oubliée (`forget_user`) emporte
-- ses lignes (clé vers `members`, en cascade), un contenu purgé aussi (clé vers `nodes`). Jamais exportée.
-- Additive au sens de FR-INST-04 : une table, ses policies et ses privilèges ; aucune ligne réécrite, tout dans
-- `platform`. Portable : Supabase comme Postgres nu.

CREATE TABLE platform.node_favorites (
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    node_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON TABLE platform.node_favorites IS 'Favoris de chacun : une ligne par personne et par contenu, lue et écrite par elle seule.';

ALTER TABLE ONLY platform.node_favorites
    ADD CONSTRAINT node_favorites_pkey PRIMARY KEY (org_id, user_id, node_id);

ALTER TABLE ONLY platform.node_favorites
    ADD CONSTRAINT node_favorites_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.node_favorites
    ADD CONSTRAINT node_favorites_node_id_fkey FOREIGN KEY (node_id) REFERENCES platform.nodes(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.node_favorites
    ADD CONSTRAINT node_favorites_member_fkey FOREIGN KEY (org_id, user_id) REFERENCES platform.members(org_id, user_id) ON DELETE CASCADE;

-- La cascade d'un contenu supprimé (purge de la corbeille) : sans lui, chaque suppression parcourrait la table.
CREATE INDEX idx_node_favorites_node_id ON platform.node_favorites USING btree (node_id);

ALTER TABLE platform.node_favorites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS node_favorites_select_own ON platform.node_favorites;
CREATE POLICY node_favorites_select_own ON platform.node_favorites FOR SELECT TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

DROP POLICY IF EXISTS node_favorites_insert_own ON platform.node_favorites;
CREATE POLICY node_favorites_insert_own ON platform.node_favorites FOR INSERT TO authenticated WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = node_favorites.node_id) AND (n.org_id = node_favorites.org_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 1))))));

DROP POLICY IF EXISTS node_favorites_delete_own ON platform.node_favorites;
CREATE POLICY node_favorites_delete_own ON platform.node_favorites FOR DELETE TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

GRANT SELECT,DELETE ON TABLE platform.node_favorites TO authenticated;

GRANT INSERT(org_id),INSERT(user_id),INSERT(node_id) ON TABLE platform.node_favorites TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop table platform.node_favorites.

-- ====================================================================================================
-- Partie 3 sur 4 : écrite en 20261229191500_platform_commentaires_lus_par_l_assistant.sql.
-- ====================================================================================================

-- Ce que l'assistant d'une personne a lu des commentaires (`docs/conception/commentaires.md` § Ce que l'assistant a lu).
-- `comment_assistant_reads` : une ligne par fil et par personne, la date de la dernière écriture d'un autre (création ou
-- modification d'un commentaire) transmise à son assistant, et l'heure de cette transmission. Sans elle, la personne ne sait pas ce que son assistant a déjà lu, et
-- `comment.list` sans chemin resservirait toujours les mêmes fils.
--
-- Chacun lit et écrit ses seules lignes, sur un fil qu'il lit (`comment_threads_select_reader` s'applique dans la
-- policy) : l'auteur d'un commentaire n'apprend pas qu'il a été lu. La base ne sait pas si un assistant a lu : la ligne est
-- une indication, comme `via_assistant`. Une personne retirée ou oubliée (clé vers `members`), un fil supprimé ou sa page
-- purgée emportent leurs lignes. Jamais exportée. Aucune suppression sous une session.
--
-- Additif : une table, aucune ligne réécrite. S'applique avant le code qui la lit ; le paquet d'avant marche avec, sauf
-- `org export`, qui refuse une table inconnue jusqu'à sa mise à jour.
CREATE TABLE platform.comment_assistant_reads (
    thread_id uuid NOT NULL,
    user_id uuid NOT NULL,
    org_id uuid NOT NULL,
    last_comment_at timestamp with time zone NOT NULL,
    read_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON TABLE platform.comment_assistant_reads IS 'Les commentaires transmis à l''assistant d''une personne : par fil, la date de la dernière écriture d''un autre transmise et l''heure de la transmission. Lue et écrite par la personne seule.';

ALTER TABLE ONLY platform.comment_assistant_reads
    ADD CONSTRAINT comment_assistant_reads_pkey PRIMARY KEY (thread_id, user_id);

ALTER TABLE ONLY platform.comment_assistant_reads
    ADD CONSTRAINT comment_assistant_reads_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES platform.comment_threads(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.comment_assistant_reads
    ADD CONSTRAINT comment_assistant_reads_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.comment_assistant_reads
    ADD CONSTRAINT comment_assistant_reads_member_fkey FOREIGN KEY (org_id, user_id) REFERENCES platform.members(org_id, user_id) ON DELETE CASCADE;

-- La cascade d'un membre retiré ou oublié.
CREATE INDEX idx_comment_assistant_reads_org_id_user_id ON platform.comment_assistant_reads USING btree (org_id, user_id);

ALTER TABLE platform.comment_assistant_reads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS comment_assistant_reads_select_own ON platform.comment_assistant_reads;
CREATE POLICY comment_assistant_reads_select_own ON platform.comment_assistant_reads FOR SELECT TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

DROP POLICY IF EXISTS comment_assistant_reads_insert_own ON platform.comment_assistant_reads;
CREATE POLICY comment_assistant_reads_insert_own ON platform.comment_assistant_reads FOR INSERT TO authenticated WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (EXISTS ( SELECT 1
   FROM platform.comment_threads t
  WHERE ((t.id = comment_assistant_reads.thread_id) AND (t.org_id = comment_assistant_reads.org_id))
 OFFSET 0))));

DROP POLICY IF EXISTS comment_assistant_reads_update_own ON platform.comment_assistant_reads;
CREATE POLICY comment_assistant_reads_update_own ON platform.comment_assistant_reads FOR UPDATE TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)))) WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (EXISTS ( SELECT 1
   FROM platform.comment_threads t
  WHERE ((t.id = comment_assistant_reads.thread_id) AND (t.org_id = comment_assistant_reads.org_id))
 OFFSET 0))));

REVOKE ALL ON TABLE platform.comment_assistant_reads FROM PUBLIC, anon, authenticated, platform_server;

GRANT SELECT ON TABLE platform.comment_assistant_reads TO authenticated;

GRANT INSERT(thread_id),INSERT(user_id),INSERT(org_id),INSERT(last_comment_at) ON TABLE platform.comment_assistant_reads TO authenticated;

GRANT UPDATE(last_comment_at),UPDATE(read_at) ON TABLE platform.comment_assistant_reads TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop table platform.comment_assistant_reads.

-- ====================================================================================================
-- Partie 4 sur 4 : écrite en 20261229193000_platform_email_sans_ce_que_l_assistant_a_lu.sql.
-- ====================================================================================================

-- L'email groupé des commentaires ne cite plus ce que l'assistant de la personne a déjà lu
-- (`docs/conception/commentaires.md` § L'email groupé). `comment_digest_assistant_reads(commentaires)` rend, pour chaque
-- commentaire, les personnes dont l'assistant l'a reçu tel qu'il est écrit : comparé à sa dernière écriture, comme à
-- l'écran (`comment_assistant_reads`, `20261229191500`). La règle, une mention directe part toujours, est dans
-- `cli/comments-notify.mjs`. Au rôle du serveur seul, en session sans personne, comme les autres `comment_digest_*`
-- (`20261229190000`). Elle ne dit ni l'heure de la lecture ni le texte.
--
-- Additif : une fonction, rien d'autre. S'applique avant le code qui l'appelle ; le paquet d'avant marche avec elle, et
-- cite encore ce que l'assistant a lu.
CREATE FUNCTION platform.comment_digest_assistant_reads(p_comments uuid[])
    RETURNS TABLE(comment_id uuid, user_id uuid)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select c.id, r.user_id
      from platform.comments c
      join platform.comment_assistant_reads r on r.thread_id = c.thread_id and r.last_comment_at >= greatest(c.created_at, c.edited_at)
     where c.id = any (p_comments);
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_assistant_reads(p_comments uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_assistant_reads(p_comments uuid[]) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.comment_digest_assistant_reads(uuid[]).
