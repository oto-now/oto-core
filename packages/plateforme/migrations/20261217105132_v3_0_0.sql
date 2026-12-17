-- Version 3.0.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 12 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne n'est changée.

-- ====================================================================================================
-- Partie 1 sur 12 : écrite en 20261211141649_platform_sieges_des_connecteurs.sql.
-- ====================================================================================================

-- Les sièges désignés d'un connecteur à clé de l'hôte (connecteurs et comptes, § Compte de l'hôte et compte rattaché) :
-- un hôte qui paie chaque compte rattaché d'un connecteur borne, par organisation, le nombre de personnes qui peuvent
-- en brancher un (`host_seats_max`, capacité de l'hôte) ; un siège est une personne désignée par un administrateur.
-- 1. `connector_seats` : une ligne par personne désignée (organisation, connecteur, personne, qui l'a désignée et
--    quand). Sa clé vers `members` (`org_id`, `user_id`, en cascade) refuse un non-membre et libère le siège d'une
--    personne retirée de l'organisation, dans la transaction qui la retire ; sa clé vers `connectors`, comme les autres
--    références à un connecteur. Lecture : les membres de l'organisation. Écriture : sous le rôle du serveur seulement
--    (`platform_server`), une fois que le service a décidé (l'administrateur, la limite comptée sous le verrou des
--    limites) ; le retrait passe par `release_seat_accounts` seule ; aucune mise à jour, une désignation se pose ou se
--    retire.
-- 2. `hosted_releases` : les identifiants chez le tiers libérés, en attente de suppression chez le tiers par l'hôte
--    (connecteur, identifiant, raison, date). Sans clé vers `orgs` : une ligne survit à la suppression de l'organisation
--    dont un compte la portait. Remplie par les seules fonctions ci-dessous ; lue par le rôle du serveur seul.
-- 3. `hosted_ids_released(connecteur, identifiants)`, `security definer` sur le modèle de `hosted_linked_elsewhere`
--    (20261017090000) : ceux des identifiants chez le tiers qu'aucun compte en usage de ce connecteur ne porte plus,
--    dans aucune organisation, que l'appelant ne voit pas toutes (RLS). En usage : non désactivé, et, pour un compte
--    personnel, dont la personne est encore membre de son organisation (un compte laissé par une personne retirée avant
--    ce déclencheur ne retient rien). Appelée par les fonctions de libération seules.
-- 4. `queue_hosted_releases(connecteur, identifiants, raison)` : sous le verrou de chaque identifiant, celui de
--    `link_hosted_account` (7601, `connecteur/identifiant`, pris dans l'ordre), les identifiants libérés mis en attente
--    et rendus ; une liaison concurrente du même identifiant dans une autre organisation attend ou se voit. Appelée par
--    les fonctions et déclencheurs ci-dessous seuls.
-- 5. `release_seat_accounts(organisation, personne, connecteur)`, accordée au rôle du serveur seul, le retrait d'une
--    désignation : sous le verrou de la ligne de membre de la personne, pris avant tout (comme le retrait d'un membre ;
--    une liaison concurrente attend, ou a fini avant), la désignation supprimée, les comptes de la personne sur ce
--    connecteur dans l'organisation passent `disabled` (`seat_removed`) ; les identifiants libérés sont mis en attente
--    et rendus ; `null` sans désignation, rien n'est écrit. Une organisation hors de portée de l'appelant lève 42501.
-- 6. Déclencheur `members_release_hosted`, après le retrait d'un membre (`removeMember`, `forget_user`, tout autre
--    chemin) : ses comptes reliés chez un tiers dans l'organisation passent `disabled` (`member_removed`) et leurs
--    identifiants libérés sont mis en attente. Sans effet quand l'organisation entière part : le déclencheur des comptes
--    s'en charge.
-- 7. Déclencheur `accounts_release_hosted`, après la suppression d'un compte relié (un compte supprimé, les comptes
--    d'une organisation supprimée, `forget_user`) : son identifiant, s'il est libéré, est mis en attente
--    (`account_deleted`).
-- 8. `link_hosted_account`, re-versionnée à signature identique (corps de 20261017090000) : la ligne de membre de la
--    personne verrouillée en partage au contrôle d'appartenance, lue dans `members` (un accès de l'équipe plateforme
--    n'est pas une appartenance ; un retrait concurrent attend la liaison et la désactive, ou s'est vu avant elle) ; l'identifiant relié sort de `hosted_releases`, sous son
--    verrou 7601 : relié de nouveau, il sert. Aucun geste ne vide encore la file autrement : la fonction qui supprimera
--    chez le tiers viendra ensuite.
-- 9. Reprise unique (`release_orphan_hosted_accounts`) : les comptes en usage, reliés chez un tiers, d'une personne qui
--    n'est plus membre de leur organisation (retirée avant ce déclencheur) passent `disabled` (`member_removed`) et leurs
--    identifiants libérés entrent en file.
-- 10. `forget_user`, re-versionnée à signature identique (corps de 20261117220000_v1_8_0.sql, partie 2, point 2) : les
--    sièges de la personne partent, qui a désigné s'efface (`assigned_by`).
-- Additive, sauf la reprise unique des comptes orphelins (point 9 : les comptes reliés en usage d'une personne déjà
-- retirée de leur organisation passent `disabled`, `member_removed`) ; le paquet sans elle échoue sur les seules routes
-- des sièges.

CREATE TABLE platform.connector_seats (
    org_id uuid NOT NULL,
    connector text NOT NULL,
    user_id uuid NOT NULL,
    assigned_by uuid,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON TABLE platform.connector_seats IS 'Sièges désignés d''un connecteur à clé de l''hôte : une personne de l''organisation, qui l''a désignée et quand. Lus par les membres, écrits sous le rôle du serveur.';

ALTER TABLE ONLY platform.connector_seats
    ADD CONSTRAINT connector_seats_pkey PRIMARY KEY (org_id, connector, user_id);

ALTER TABLE ONLY platform.connector_seats
    ADD CONSTRAINT connector_seats_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

-- Un membre seulement ; retiré de l'organisation, son siège part avec lui.
ALTER TABLE ONLY platform.connector_seats
    ADD CONSTRAINT connector_seats_member_fkey FOREIGN KEY (org_id, user_id) REFERENCES platform.members(org_id, user_id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.connector_seats
    ADD CONSTRAINT connector_seats_connector_fkey FOREIGN KEY (connector) REFERENCES platform.connectors(name) ON UPDATE CASCADE ON DELETE RESTRICT;

-- La cascade depuis `members` cherche les sièges d'une personne dans son organisation.
CREATE INDEX idx_connector_seats_member ON platform.connector_seats USING btree (org_id, user_id);

ALTER TABLE platform.connector_seats ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS connector_seats_select_member ON platform.connector_seats;
CREATE POLICY connector_seats_select_member ON platform.connector_seats FOR SELECT TO authenticated USING ((org_id IN ( SELECT platform.member_orgs() AS member_orgs)));

DROP POLICY IF EXISTS connector_seats_insert_server ON platform.connector_seats;
CREATE POLICY connector_seats_insert_server ON platform.connector_seats FOR INSERT TO platform_server WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (assigned_by = ( SELECT auth.uid() AS uid))));


GRANT SELECT ON TABLE platform.connector_seats TO authenticated;
GRANT INSERT(org_id,connector,user_id,assigned_by) ON TABLE platform.connector_seats TO platform_server;

CREATE TABLE platform.hosted_releases (
    connector text NOT NULL,
    linked_id text NOT NULL,
    reason text NOT NULL,
    queued_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT hosted_releases_reason_check CHECK ((reason = ANY (ARRAY['seat_removed'::text, 'member_removed'::text, 'account_deleted'::text])))
);

COMMENT ON TABLE platform.hosted_releases IS 'Identifiants chez le tiers libérés (aucun compte en usage ne les porte plus), en attente de suppression chez le tiers par l''hôte. Sans organisation : une ligne survit à la suppression de l''organisation. Lus par le rôle du serveur seul.';

ALTER TABLE ONLY platform.hosted_releases
    ADD CONSTRAINT hosted_releases_pkey PRIMARY KEY (connector, linked_id);

ALTER TABLE ONLY platform.hosted_releases
    ADD CONSTRAINT hosted_releases_connector_fkey FOREIGN KEY (connector) REFERENCES platform.connectors(name) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE platform.hosted_releases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS hosted_releases_select_server ON platform.hosted_releases;
CREATE POLICY hosted_releases_select_server ON platform.hosted_releases FOR SELECT TO platform_server USING (true);

GRANT SELECT ON TABLE platform.hosted_releases TO platform_server;

CREATE FUNCTION platform.hosted_ids_released(p_connector text, p_ids text[]) RETURNS SETOF text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select distinct i.id from unnest(p_ids) as i(id)
   where i.id is not null
     and not exists (
       select 1 from platform.accounts a
        where a.connector = p_connector and a.linked_id = i.id and a.status <> 'disabled'
          and (a.owner_kind <> 'user'
               or exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id)))
$$;

REVOKE ALL ON FUNCTION platform.hosted_ids_released(p_connector text, p_ids text[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION platform.queue_hosted_releases(p_connector text, p_ids text[], p_reason text) RETURNS SETOF text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_id text;
  v_released text[];
begin
  -- Le verrou de `link_hosted_account` pour chaque identifiant, dans un ordre fixe : deux libérations s'attendent sans
  -- s'interbloquer, une liaison concurrente finit avant l'évaluation ou attend après elle.
  for v_id in select distinct i.id from unnest(p_ids) as i(id) where i.id is not null order by 1 loop
    perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_connector || '/' || v_id));
  end loop;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_released from platform.hosted_ids_released(p_connector, p_ids) as r(id);
  insert into platform.hosted_releases (connector, linked_id, reason)
  select p_connector, r.id, p_reason from unnest(v_released) as r(id)
  on conflict (connector, linked_id) do nothing;
  return query select r.id from unnest(v_released) as r(id);
end
$$;

REVOKE ALL ON FUNCTION platform.queue_hosted_releases(p_connector text, p_ids text[], p_reason text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION platform.release_seat_accounts(p_org uuid, p_user uuid, p_connector text) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_ids text[];
  v_id text;
begin
  if not coalesce(p_org in (select platform.member_orgs()), false) then
    raise exception 'organisation not reachable' using errcode = '42501';
  end if;
  -- La ligne de membre de la personne d'abord, comme le retrait d'un membre (sa ligne, puis la cascade vers son siège) :
  -- les deux retraits simultanés s'attendent sans s'interbloquer. Une liaison en cours (`link_hosted_account`, qui la
  -- partage) finit avant, une liaison suivante attend la fin du retrait ; aucun compte ne se relie entre la lecture et
  -- la désactivation.
  perform 1 from platform.members m where m.org_id = p_org and m.user_id = p_user for no key update;
  delete from platform.connector_seats s where s.org_id = p_org and s.connector = p_connector and s.user_id = p_user;
  if not found then
    return null;
  end if;
  -- Les identifiants de ses comptes de ce connecteur, désactivés avant compris, verrouillés avant de désactiver.
  select coalesce(array_agg(a.linked_id order by a.linked_id), '{}') into v_ids from platform.accounts a
   where a.org_id = p_org and a.connector = p_connector and a.owner_kind = 'user' and a.owner_user_id = p_user
     and a.linked_id is not null;
  foreach v_id in array v_ids loop
    perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_connector || '/' || v_id));
  end loop;
  update platform.accounts a set status = 'disabled', status_reason = 'seat_removed'
   where a.org_id = p_org and a.connector = p_connector and a.owner_kind = 'user' and a.owner_user_id = p_user
     and a.status <> 'disabled';
  return (select coalesce(array_agg(r.id order by r.id), '{}') from platform.queue_hosted_releases(p_connector, v_ids, 'seat_removed') as r(id));
end
$$;

REVOKE ALL ON FUNCTION platform.release_seat_accounts(p_org uuid, p_user uuid, p_connector text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.release_seat_accounts(p_org uuid, p_user uuid, p_connector text) TO platform_server;

CREATE FUNCTION platform.members_release_hosted() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_connector text;
  v_ids text[];
  v_id text;
begin
  -- L'organisation entière part : ses comptes partent aussi, `accounts_release_hosted` met leurs identifiants en attente.
  if not exists (select 1 from platform.orgs o where o.id = old.org_id) then
    return old;
  end if;
  for v_connector, v_ids in
    select a.connector, array_agg(a.linked_id order by a.linked_id) from platform.accounts a
     where a.org_id = old.org_id and a.owner_kind = 'user' and a.owner_user_id = old.user_id and a.linked_id is not null
     group by a.connector order by a.connector
  loop
    foreach v_id in array v_ids loop
      perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(v_connector || '/' || v_id));
    end loop;
    update platform.accounts a set status = 'disabled', status_reason = 'member_removed'
     where a.org_id = old.org_id and a.connector = v_connector and a.owner_kind = 'user' and a.owner_user_id = old.user_id
       and a.linked_id is not null and a.status <> 'disabled';
    perform platform.queue_hosted_releases(v_connector, v_ids, 'member_removed');
  end loop;
  return old;
end
$$;

REVOKE ALL ON FUNCTION platform.members_release_hosted() FROM PUBLIC;

-- Après `members_cleanup` (ordre alphabétique des déclencheurs d'un même moment) : indépendants l'un de l'autre.
CREATE TRIGGER members_release_hosted AFTER DELETE ON platform.members FOR EACH ROW EXECUTE FUNCTION platform.members_release_hosted();

CREATE FUNCTION platform.accounts_release_hosted() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform platform.queue_hosted_releases(old.connector, array[old.linked_id], 'account_deleted');
  return old;
end
$$;

REVOKE ALL ON FUNCTION platform.accounts_release_hosted() FROM PUBLIC;

CREATE TRIGGER accounts_release_hosted AFTER DELETE ON platform.accounts FOR EACH ROW WHEN ((old.linked_id IS NOT NULL)) EXECUTE FUNCTION platform.accounts_release_hosted();

CREATE OR REPLACE FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text) RETURNS TABLE(account_id uuid, refusal text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_request platform.hosted_link_requests%rowtype;
  v_account uuid;
begin
  if v_user is null then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  if p_linked_id is null or p_linked_id !~ '^[A-Za-z0-9_-]{1,128}$' then
    return query select null::uuid, 'invalid_arguments'::text;
    return;
  end if;
  select r.* into v_request from platform.hosted_link_requests r
   where r.id = p_request and r.user_id = v_user and r.org_id in (select platform.member_orgs());
  if not found then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  -- Sa ligne de membre partagée jusqu'à la fin : un retrait concurrent de la personne attend la liaison, puis désactive
  -- le compte qu'elle a relié (`members_release_hosted`) ; un retrait déjà fait se voit à la relecture qui suit.
  -- Lue dans `members` même (un accès de l'équipe plateforme n'est pas une appartenance) : absente, ou partie pendant
  -- l'attente du verrou, la liaison est refusée.
  perform 1 from platform.members m where m.org_id = v_request.org_id and m.user_id = v_user for share;
  if not found then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  -- Toutes les demandes ouvertes de l'appelant pour ce connecteur, verrouillées dans un ordre fixe avant le verrou de
  -- l'identifiant : deux liaisons de la même personne s'attendent sans s'interbloquer, la seconde trouve la sienne
  -- consommée.
  perform 1 from platform.hosted_link_requests r
   where r.user_id = v_user and r.connector = v_request.connector and r.consumed_at is null
   order by r.id
     for update;
  select r.* into v_request from platform.hosted_link_requests r where r.id = p_request;
  if v_request.consumed_at is not null then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  if v_request.expires_at <= now() then
    return query select null::uuid, 'expired'::text;
    return;
  end if;
  perform pg_advisory_xact_lock(7601, hashtext(v_request.connector || '/' || p_linked_id));
  if exists (select 1 from platform.accounts a
              where a.connector = v_request.connector and a.linked_id = p_linked_id and a.owner_user_id is distinct from v_user) then
    return query select null::uuid, 'forbidden'::text;
    return;
  end if;
  if not exists (select 1 from platform.accounts a
                  where a.connector = v_request.connector and a.linked_id = p_linked_id and a.owner_kind = 'user' and a.owner_user_id = v_user) then
    if p_created_at is null or p_created_at < v_request.created_at - interval '5 minutes' then
      return query select null::uuid, 'no_candidate'::text;
      return;
    end if;
    if exists (select 1 from platform.hosted_link_requests r
                where r.connector = v_request.connector and r.user_id <> v_user and r.consumed_at is null and r.expires_at > now()
                  and p_created_at >= r.created_at - interval '5 minutes') then
      return query select null::uuid, 'ambiguous_candidates'::text;
      return;
    end if;
  end if;
  select a.id into v_account from platform.accounts a
   where a.org_id = v_request.org_id and a.connector = v_request.connector and a.owner_kind = 'user' and a.owner_user_id = v_user
     and (a.linked_id = p_linked_id or lower(a.label) = lower(p_label))
   order by (a.linked_id is not distinct from p_linked_id) desc
   limit 1
     for update;
  if v_account is null then
    insert into platform.accounts (org_id, connector, owner_kind, owner_team_id, owner_user_id, label, mode, status)
    values (v_request.org_id, v_request.connector, 'user', null, v_user, p_label, 'reel', 'active')
    returning id into v_account;
  end if;
  update platform.accounts set linked_id = p_linked_id, linked_at = now(), status = 'active', status_reason = null where id = v_account;
  update platform.hosted_link_requests set consumed_at = now()
   where user_id = v_user and connector = v_request.connector and consumed_at is null;
  -- Relié de nouveau, l'identifiant sert : il sort de la file des identifiants à supprimer chez le tiers, sous le même
  -- verrou que la libération qui l'y a mis.
  delete from platform.hosted_releases h where h.connector = v_request.connector and h.linked_id = p_linked_id;
  return query select v_account, null::text;
end
$$;

-- Les droits de 20261019130000, redits : au rôle du serveur seul.
REVOKE ALL ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text) TO platform_server;

CREATE FUNCTION platform.release_orphan_hosted_accounts() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_connector text;
  v_ids text[];
  v_id text;
  v_disabled integer := 0;
  v_count integer;
begin
  for v_connector, v_ids in
    select a.connector, array_agg(distinct a.linked_id order by a.linked_id) from platform.accounts a
     where a.owner_kind = 'user' and a.linked_id is not null and a.status <> 'disabled'
       and not exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id)
     group by a.connector order by a.connector
  loop
    foreach v_id in array v_ids loop
      perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(v_connector || '/' || v_id));
    end loop;
    update platform.accounts a set status = 'disabled', status_reason = 'member_removed'
     where a.connector = v_connector and a.owner_kind = 'user' and a.linked_id = any (v_ids) and a.status <> 'disabled'
       and not exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id);
    get diagnostics v_count = row_count;
    v_disabled := v_disabled + v_count;
    perform platform.queue_hosted_releases(v_connector, v_ids, 'member_removed');
  end loop;
  return v_disabled;
end
$$;

REVOKE ALL ON FUNCTION platform.release_orphan_hosted_accounts() FROM PUBLIC, anon, authenticated;

-- La reprise, une fois, à l'application.
SELECT platform.release_orphan_hosted_accounts();

CREATE OR REPLACE FUNCTION platform.forget_user(p_user uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_others text;
  -- les organisations où partent des nœuds de la personne : leur lexique se reconstruit (E01-S13)
  v_orgs uuid[];
begin
  if p_user is null then
    raise exception 'forget_user needs the id of a person' using errcode = '22023';
  end if;
  -- Le verrou d'abord : les nœuds que la personne possède ne changent ni de propriétaire ni de place
  -- avant la fin de la transaction. Un nœud rangé dessous entre-temps reste possible : la suppression
  -- l'épargne, et la clé refuse.
  perform 1 from platform.nodes s where s.owner_user_id = p_user order by s.id for no key update;
  -- Fiche D19, option A : le privé part avec la personne, pas ce que d'autres possèdent dessous. Un
  -- nœud d'équipe déplacé dans un espace personnel garde son propriétaire (H71) : il le reste ici.
  -- Cette lecture ne sert qu'à nommer les chemins : le refus tient à la clé.
  select string_agg(distinct o.slug || ':' || n.path, ', ' order by o.slug || ':' || n.path)
    into v_others
    from platform.nodes s
    join platform.nodes n on n.org_id = s.org_id and n.lpath operator(extensions.<@) s.lpath
    join platform.orgs o on o.id = n.org_id
   where s.owner_user_id = p_user
     and n.owner_kind is not null
     and n.owner_user_id is distinct from p_user;
  if v_others is not null then
    raise exception 'forget_user: nodes of other owners lie under the nodes of this person, move them first: %', v_others
      using errcode = '23503';
  end if;
  -- Ne partent que les nœuds dont la personne est la propriétaire effective : ni un nœud d'un autre
  -- propriétaire explicite, ni ce qui est dessous. Un tel nœud présent à la fin de l'instruction, même
  -- rangé après la lecture, garde son parent : `nodes_parent_id_fkey` refuse (23503). La condition sur
  -- `n` lui-même se relit sur sa dernière version quand une autre transaction l'a changé entre-temps.
  -- Les organisations des nœuds supprimés, rendues par la suppression même (E01-S13).
  with gone as (
    delete from platform.nodes n
     using platform.nodes s
     where s.owner_user_id = p_user
       and n.org_id = s.org_id
       and n.lpath operator(extensions.<@) s.lpath
       and (n.owner_kind is null or n.owner_user_id is not distinct from p_user)
       and not exists (select 1 from platform.nodes x
                        where x.org_id = s.org_id
                          and x.lpath operator(extensions.<@) s.lpath
                          and n.lpath operator(extensions.<@) x.lpath
                          and x.owner_kind is not null
                          and x.owner_user_id is distinct from p_user)
    returning n.org_id
  )
  select array_agg(distinct gone.org_id) into v_orgs from gone;
  -- ses mots aussi : le lexique de ces organisations, reconstruit depuis ce qui reste (E01-S13)
  perform platform.lexicon_rebuild(o.id) from unnest(v_orgs) as o(id);
  -- autrefois en cascade
  delete from platform.members where user_id = p_user;
  delete from platform.team_members where user_id = p_user;
  delete from platform.access_rules where subject_user_id = p_user;
  delete from platform.accounts where owner_user_id = p_user;
  delete from platform.ctx where user_id = p_user;
  delete from platform.platform_grants where user_id = p_user;
  delete from platform.platform_staff where user_id = p_user;
  -- ses correspondances chez les émetteurs (E01-S11)
  delete from platform.identities where user_id = p_user;
  -- autrefois `set null`
  update platform.teams set lead_user_id = null where lead_user_id = p_user;
  update platform.journal set user_id = null where user_id = p_user;
  update platform.invitations set invited_by = null where invited_by = p_user;
  update platform.invitations set accepted_by = null where accepted_by = p_user;
  update platform.nodes set created_by = null where created_by = p_user;
  update platform.nodes set updated_by = null where updated_by = p_user;
  update platform.access_rules set created_by = null where created_by = p_user;
  update platform.platform_staff set added_by = null where added_by = p_user;
  update platform.platform_grants set granted_by = null where granted_by = p_user;
  update platform.platform_grants set revoked_by = null where revoked_by = p_user;
  update platform.admin_journal set user_id = null where user_id = p_user;
  update platform.node_drafts set created_by = null where created_by = p_user;
  update platform.node_drafts set updated_by = null where updated_by = p_user;
  update platform.blocks set claimed_by_user = null where claimed_by_user = p_user;
  update platform.blocks set created_by = null where created_by = p_user;
  update platform.blocks set updated_by = null where updated_by = p_user;
  update platform.node_versions set author = null where author = p_user;
  update platform.node_aliases set created_by = null where created_by = p_user;
  update platform.feedback set user_id = null where user_id = p_user;
  update platform.feedback set handled_by = null where handled_by = p_user;
  update platform.connector_activations set activated_by = null where activated_by = p_user;
  -- qui a fermé un connecteur (écran Connecteurs, lot 2)
  update platform.connector_activations set closed_by = null where closed_by = p_user;
  update platform.sim_outbox set created_by = null where created_by = p_user;
  update platform.sim_outbox set sent_by = null where sent_by = p_user;
  -- l'auteur d'un lien public (E05-S10, ADR-013)
  update platform.node_shares set created_by = null where created_by = p_user;
  -- l'auteur d'un fichier joint (E10-S02)
  update platform.files set created_by = null where created_by = p_user;
  -- ses tickets de dépôt par lien (E10-S02 lot f, ADR-018)
  delete from platform.upload_tickets where user_id = p_user;
  -- ses exclusions (entrée sans invitation) : aucune ligne nominative ne reste ; l'auteur d'une exclusion s'efface
  delete from platform.member_exclusions where user_id = p_user;
  update platform.member_exclusions set excluded_by = null where excluded_by = p_user;
  -- ses commentaires et ses fils (commentaires d'une page) restent, sans elle ; elle sort des mentions
  update platform.comments set author = null where author = p_user;
  update platform.comments set mentions = array_remove(mentions, p_user) where p_user = any(mentions);
  update platform.comment_threads set created_by = null where created_by = p_user;
  update platform.comment_threads set resolved_by = null where resolved_by = p_user;
  -- le journal des partages (partage des comptes) : en dernier, après les règles retirées plus haut, que le
  -- déclencheur y a écrites ; la personne n'y reste ni comme auteur ni comme sujet, la ligne garde le geste
  update platform.account_share_events set actor_user_id = null where actor_user_id = p_user;
  update platform.account_share_events set subject_id = null where subject_kind = 'user' and subject_id = p_user;
  -- ses sièges désignés sur un connecteur (sièges des connecteurs), partis déjà avec ses lignes `members` ; qui a désigné
  -- une personne s'efface
  delete from platform.connector_seats where user_id = p_user;
  update platform.connector_seats set assigned_by = null where assigned_by = p_user;
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_user(p_user uuid) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne lit pas ces tables)
--   forget_user : reprendre le corps de 20261117220000_v1_8_0.sql (partie 2, point 2) ;
--   link_hosted_account : reprendre le corps de 20261017090000_platform_comptes_rattaches.sql ;
--   drop function platform.release_orphan_hosted_accounts() (les comptes qu'elle a désactivés le restent) ;
--   drop trigger accounts_release_hosted on platform.accounts ; drop trigger members_release_hosted on platform.members ;
--   drop function platform.accounts_release_hosted() ; drop function platform.members_release_hosted() ;
--   drop function platform.release_seat_accounts(uuid, uuid, text) ; drop function platform.queue_hosted_releases(text, text[], text) ;
--   drop function platform.hosted_ids_released(text, text[]) ;
--   drop table platform.hosted_releases (les identifiants encore en attente sont perdus : les supprimer chez le tiers avant) ;
--   drop table platform.connector_seats.

-- ====================================================================================================
-- Partie 2 sur 12 : écrite en 20261215004835_platform_date_du_jeton.sql.
-- ====================================================================================================

-- La date d'obtention du jeton d'un compte (connecteurs et comptes, § Comptes à plusieurs champs et réglages) : posée à
-- chaque écriture de `token_ciphertext`, effacée avec lui. Après un 401, le jeton d'un échange obtenu depuis moins d'une
-- minute ne se renouvelle pas : le refus du tiers se rend tel quel. Lue par `authenticated` (aucun secret), écrite sous
-- le rôle du serveur seul, avec le jeton. Additif : le paquet sans elle échoue sur l'appel d'un compte à jeton ; un
-- paquet plus ancien avec elle la laisse telle quelle, et un jeton gardé sans date se renouvelle comme avant.

ALTER TABLE platform.accounts ADD COLUMN token_obtained_at timestamp with time zone;

COMMENT ON COLUMN platform.accounts.token_obtained_at IS 'Date d''obtention du jeton rangé dans token_ciphertext ; nulle sans jeton. Écrite sous le rôle du serveur avec le jeton.';

GRANT SELECT(token_obtained_at) ON TABLE platform.accounts TO authenticated;
GRANT UPDATE(token_obtained_at) ON TABLE platform.accounts TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne lit pas la colonne)
--   alter table platform.accounts drop column token_obtained_at.

-- ====================================================================================================
-- Partie 3 sur 12 : écrite en 20261215154439_platform_grand_livre.sql.
-- ====================================================================================================

-- Le grand livre de la clé de l'hôte (oto-now/oto-core#353, point 4 ; #70) : une ligne par unité de chaque appel servi par
-- la clé de l'hôte (`holder: host`) d'une fonction qui déclare un `cost`, réservée au pire cas avant l'appel au tiers,
-- puis réglée au réel. Des quantités, jamais un prix : l'hôte tient son barème. Un appel servi par la clé du client n'y
-- entre pas.
-- 1. `platform.usage_ledger` : l'appel (`call_id`), l'organisation, la personne (`null` : un appel sans personne), le
--    compte qui a servi l'appel, le connecteur, la fonction (nom déclaré `<connecteur>.<fonction>`), l'unité, le pire
--    cas, la quantité (le pire cas tant que la ligne est réservée), l'état (`held` ou `settled`), d'où vient la quantité
--    réglée (`response`, `requests`, `worst_case`, `unreadable` comme `settledQuantities` ; `unknown_outcome`, un envoi
--    resté sans réponse, délai ou coupure ; `swept`, le balayage), et les dates de réservation, d'échéance et de
--    règlement. Lecture accordée aux personnes mais fermée par sa politique (`usage_ledger_select_none`, `false`, comme
--    le lexique) : aucune ligne visible ; aucun droit d'écriture ; seules les fonctions ci-dessous la touchent.
--    Supprimer une organisation efface son grand livre (cascade) : l'hôte facture avant.
-- 2. `hold_usage`, `settle_usage`, `release_usage`, `sweep_usage`, `read_usage` : `security definer`, accordées au rôle
--    du serveur seul, en session sans personne (`withRunnerSession`) ; une transaction qui porte une personne lève 42501.
--    Réserver vérifie que le compte est de l'organisation et du connecteur ; régler ne touche qu'une réservation en cours
--    (une réservation déjà balayée garde son pire cas) ; libérer supprime la réservation ; le balayage règle au pire cas
--    les réservations échues (`swept`) ; la lecture rend les quantités réglées d'un mois (à la date de règlement) et les
--    réservations en cours.
-- 3. `forget_user`, re-versionnée à signature identique (corps de 20261211141649) : la personne s'efface du grand livre
--    (`user_id` à nul), les quantités restent.
-- Purement additive : une table, cinq fonctions, une fonction re-versionnée.

CREATE TABLE platform.usage_ledger (
    call_id uuid NOT NULL,
    org_id uuid NOT NULL,
    user_id uuid,
    account_id uuid NOT NULL,
    connector text NOT NULL,
    function text NOT NULL,
    unit text NOT NULL,
    worst numeric NOT NULL,
    quantity numeric NOT NULL,
    state text NOT NULL,
    settled_from text,
    held_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    settled_at timestamp with time zone,
    CONSTRAINT usage_ledger_names_check CHECK (((char_length(connector) BETWEEN 1 AND 200) AND (char_length(function) BETWEEN 1 AND 400) AND (char_length(unit) BETWEEN 1 AND 100))),
    CONSTRAINT usage_ledger_quantities_check CHECK (((worst >= (0)::numeric) AND (worst < 'Infinity'::numeric) AND (quantity >= (0)::numeric) AND (quantity < 'Infinity'::numeric))),
    CONSTRAINT usage_ledger_state_check CHECK (((state = 'held'::text) AND (settled_from IS NULL) AND (settled_at IS NULL)) OR ((state = 'settled'::text) AND (settled_from = ANY (ARRAY['response'::text, 'requests'::text, 'worst_case'::text, 'unreadable'::text, 'unknown_outcome'::text, 'swept'::text])) AND (settled_at IS NOT NULL)))
);

COMMENT ON TABLE platform.usage_ledger IS 'Grand livre de la clé de l''hôte : une ligne par unité de chaque appel servi par la clé de l''hôte, réservée au pire cas puis réglée au réel ; des quantités, jamais un prix. Touchée par les fonctions du rôle du serveur seules.';

ALTER TABLE ONLY platform.usage_ledger
    ADD CONSTRAINT usage_ledger_pkey PRIMARY KEY (call_id, unit);

ALTER TABLE ONLY platform.usage_ledger
    ADD CONSTRAINT usage_ledger_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

CREATE INDEX usage_ledger_settled_idx ON platform.usage_ledger USING btree (org_id, settled_at) WHERE (state = 'settled'::text);

CREATE INDEX usage_ledger_held_idx ON platform.usage_ledger USING btree (expires_at) WHERE (state = 'held'::text);

ALTER TABLE platform.usage_ledger ENABLE ROW LEVEL SECURITY;

-- Une lecture fermée, comme celle du lexique (`lexicon_select_none`) : une session lit la table sans jamais y voir une
-- ligne ; aucune n'y écrit. Seules les fonctions ci-dessous la lisent et l'écrivent.
DROP POLICY IF EXISTS usage_ledger_select_none ON platform.usage_ledger;
CREATE POLICY usage_ledger_select_none ON platform.usage_ledger FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.usage_ledger FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.usage_ledger TO authenticated;

CREATE FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- La session du serveur sans personne seule (`withRunnerSession`) : `platform_server` sert aussi aux transactions faites
  -- au nom d'une personne, qui n'appellent pas cette fonction.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_units is null or pg_catalog.cardinality(p_units) = 0 or pg_catalog.cardinality(p_units) <> pg_catalog.cardinality(p_worst) then
    raise exception 'hold_usage needs one worst case per unit' using errcode = '22023';
  end if;
  if p_seconds is null or p_seconds < 1 or p_seconds > 604800 then
    raise exception 'hold_usage needs a hold of 1 second to 7 days' using errcode = '22023';
  end if;
  if not exists (select 1 from platform.accounts a where a.id = p_account and a.org_id = p_org and a.connector = p_connector) then
    raise exception 'account not of this organisation and connector' using errcode = '42501';
  end if;
  insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, expires_at)
  select p_call, p_org, p_user, p_account, p_connector, p_function, u.unit, u.worst, u.worst, 'held', pg_catalog.now() + pg_catalog.make_interval(secs => p_seconds)
    from unnest(p_units, p_worst) as u(unit, worst);
end
$$;

REVOKE ALL ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) TO platform_server;

CREATE FUNCTION platform.settle_usage(p_call uuid, p_units text[], p_quantities numeric[], p_from text[]) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_settled integer;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if pg_catalog.cardinality(p_units) <> pg_catalog.cardinality(p_quantities) or pg_catalog.cardinality(p_units) <> pg_catalog.cardinality(p_from) then
    raise exception 'settle_usage needs one quantity and one source per unit' using errcode = '22023';
  end if;
  -- Une réservation déjà réglée (balayée à son échéance) garde son pire cas : rien ne se règle deux fois.
  update platform.usage_ledger l
     set quantity = s.quantity, state = 'settled', settled_from = s.source, settled_at = pg_catalog.now()
    from unnest(p_units, p_quantities, p_from) as s(unit, quantity, source)
   where l.call_id = p_call and l.unit = s.unit and l.state = 'held';
  get diagnostics v_settled = row_count;
  return v_settled;
end
$$;

REVOKE ALL ON FUNCTION platform.settle_usage(p_call uuid, p_units text[], p_quantities numeric[], p_from text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_usage(p_call uuid, p_units text[], p_quantities numeric[], p_from text[]) TO platform_server;

CREATE FUNCTION platform.release_usage(p_call uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_released integer;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  delete from platform.usage_ledger l where l.call_id = p_call and l.state = 'held';
  get diagnostics v_released = row_count;
  return v_released;
end
$$;

REVOKE ALL ON FUNCTION platform.release_usage(p_call uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.release_usage(p_call uuid) TO platform_server;

CREATE FUNCTION platform.sweep_usage() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_swept integer;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  -- Une réservation échue : le processus qui la tenait est tombé pendant l'appel, que le tiers a peut-être servi.
  update platform.usage_ledger l
     set state = 'settled', settled_from = 'swept', settled_at = pg_catalog.now()
   where l.state = 'held' and l.expires_at < pg_catalog.now();
  get diagnostics v_swept = row_count;
  return v_swept;
end
$$;

REVOKE ALL ON FUNCTION platform.sweep_usage() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.sweep_usage() TO platform_server;

CREATE FUNCTION platform.read_usage(p_org uuid, p_month date) RETURNS TABLE(state text, connector text, function text, user_id uuid, account_id uuid, unit text, quantity numeric, calls bigint)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_from timestamp with time zone;
  v_to timestamp with time zone;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_month is null or pg_catalog.date_trunc('month', p_month) <> p_month then
    raise exception 'read_usage needs the first day of a month' using errcode = '22023';
  end if;
  if not exists (select 1 from platform.orgs o where o.id = p_org) then
    raise exception 'organisation not found' using errcode = 'P0002';
  end if;
  -- Le mois civil UTC, compté à la date de règlement.
  v_from := p_month::timestamp at time zone 'UTC';
  v_to := (p_month + interval '1 month')::timestamp at time zone 'UTC';
  return query
    select 'settled'::text, l.connector, l.function, l.user_id, l.account_id, l.unit, sum(l.quantity), count(*)
      from platform.usage_ledger l
     where l.org_id = p_org and l.state = 'settled' and l.settled_at >= v_from and l.settled_at < v_to
     group by l.connector, l.function, l.user_id, l.account_id, l.unit;
  -- Les réservations en cours se régleront maintenant ou plus tard : elles ne comptent qu'au mois en cours.
  if pg_catalog.now() >= v_from and pg_catalog.now() < v_to then
    return query
      select 'held'::text, l.connector, l.function, null::uuid, null::uuid, l.unit, sum(l.quantity), count(*)
        from platform.usage_ledger l
       where l.org_id = p_org and l.state = 'held'
       group by l.connector, l.function, l.unit;
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.read_usage(p_org uuid, p_month date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.read_usage(p_org uuid, p_month date) TO platform_server;

CREATE OR REPLACE FUNCTION platform.forget_user(p_user uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_others text;
  -- les organisations où partent des nœuds de la personne : leur lexique se reconstruit (E01-S13)
  v_orgs uuid[];
begin
  if p_user is null then
    raise exception 'forget_user needs the id of a person' using errcode = '22023';
  end if;
  -- Le verrou d'abord : les nœuds que la personne possède ne changent ni de propriétaire ni de place
  -- avant la fin de la transaction. Un nœud rangé dessous entre-temps reste possible : la suppression
  -- l'épargne, et la clé refuse.
  perform 1 from platform.nodes s where s.owner_user_id = p_user order by s.id for no key update;
  -- Fiche D19, option A : le privé part avec la personne, pas ce que d'autres possèdent dessous. Un
  -- nœud d'équipe déplacé dans un espace personnel garde son propriétaire (H71) : il le reste ici.
  -- Cette lecture ne sert qu'à nommer les chemins : le refus tient à la clé.
  select string_agg(distinct o.slug || ':' || n.path, ', ' order by o.slug || ':' || n.path)
    into v_others
    from platform.nodes s
    join platform.nodes n on n.org_id = s.org_id and n.lpath operator(extensions.<@) s.lpath
    join platform.orgs o on o.id = n.org_id
   where s.owner_user_id = p_user
     and n.owner_kind is not null
     and n.owner_user_id is distinct from p_user;
  if v_others is not null then
    raise exception 'forget_user: nodes of other owners lie under the nodes of this person, move them first: %', v_others
      using errcode = '23503';
  end if;
  -- Ne partent que les nœuds dont la personne est la propriétaire effective : ni un nœud d'un autre
  -- propriétaire explicite, ni ce qui est dessous. Un tel nœud présent à la fin de l'instruction, même
  -- rangé après la lecture, garde son parent : `nodes_parent_id_fkey` refuse (23503). La condition sur
  -- `n` lui-même se relit sur sa dernière version quand une autre transaction l'a changé entre-temps.
  -- Les organisations des nœuds supprimés, rendues par la suppression même (E01-S13).
  with gone as (
    delete from platform.nodes n
     using platform.nodes s
     where s.owner_user_id = p_user
       and n.org_id = s.org_id
       and n.lpath operator(extensions.<@) s.lpath
       and (n.owner_kind is null or n.owner_user_id is not distinct from p_user)
       and not exists (select 1 from platform.nodes x
                        where x.org_id = s.org_id
                          and x.lpath operator(extensions.<@) s.lpath
                          and n.lpath operator(extensions.<@) x.lpath
                          and x.owner_kind is not null
                          and x.owner_user_id is distinct from p_user)
    returning n.org_id
  )
  select array_agg(distinct gone.org_id) into v_orgs from gone;
  -- ses mots aussi : le lexique de ces organisations, reconstruit depuis ce qui reste (E01-S13)
  perform platform.lexicon_rebuild(o.id) from unnest(v_orgs) as o(id);
  -- autrefois en cascade
  delete from platform.members where user_id = p_user;
  delete from platform.team_members where user_id = p_user;
  delete from platform.access_rules where subject_user_id = p_user;
  delete from platform.accounts where owner_user_id = p_user;
  delete from platform.ctx where user_id = p_user;
  delete from platform.platform_grants where user_id = p_user;
  delete from platform.platform_staff where user_id = p_user;
  -- ses correspondances chez les émetteurs (E01-S11)
  delete from platform.identities where user_id = p_user;
  -- autrefois `set null`
  update platform.teams set lead_user_id = null where lead_user_id = p_user;
  update platform.journal set user_id = null where user_id = p_user;
  update platform.invitations set invited_by = null where invited_by = p_user;
  update platform.invitations set accepted_by = null where accepted_by = p_user;
  update platform.nodes set created_by = null where created_by = p_user;
  update platform.nodes set updated_by = null where updated_by = p_user;
  update platform.access_rules set created_by = null where created_by = p_user;
  update platform.platform_staff set added_by = null where added_by = p_user;
  update platform.platform_grants set granted_by = null where granted_by = p_user;
  update platform.platform_grants set revoked_by = null where revoked_by = p_user;
  update platform.admin_journal set user_id = null where user_id = p_user;
  update platform.node_drafts set created_by = null where created_by = p_user;
  update platform.node_drafts set updated_by = null where updated_by = p_user;
  update platform.blocks set claimed_by_user = null where claimed_by_user = p_user;
  update platform.blocks set created_by = null where created_by = p_user;
  update platform.blocks set updated_by = null where updated_by = p_user;
  update platform.node_versions set author = null where author = p_user;
  update platform.node_aliases set created_by = null where created_by = p_user;
  update platform.feedback set user_id = null where user_id = p_user;
  update platform.feedback set handled_by = null where handled_by = p_user;
  update platform.connector_activations set activated_by = null where activated_by = p_user;
  -- qui a fermé un connecteur (écran Connecteurs, lot 2)
  update platform.connector_activations set closed_by = null where closed_by = p_user;
  update platform.sim_outbox set created_by = null where created_by = p_user;
  update platform.sim_outbox set sent_by = null where sent_by = p_user;
  -- l'auteur d'un lien public (E05-S10, ADR-013)
  update platform.node_shares set created_by = null where created_by = p_user;
  -- l'auteur d'un fichier joint (E10-S02)
  update platform.files set created_by = null where created_by = p_user;
  -- ses tickets de dépôt par lien (E10-S02 lot f, ADR-018)
  delete from platform.upload_tickets where user_id = p_user;
  -- ses exclusions (entrée sans invitation) : aucune ligne nominative ne reste ; l'auteur d'une exclusion s'efface
  delete from platform.member_exclusions where user_id = p_user;
  update platform.member_exclusions set excluded_by = null where excluded_by = p_user;
  -- ses commentaires et ses fils (commentaires d'une page) restent, sans elle ; elle sort des mentions
  update platform.comments set author = null where author = p_user;
  update platform.comments set mentions = array_remove(mentions, p_user) where p_user = any(mentions);
  update platform.comment_threads set created_by = null where created_by = p_user;
  update platform.comment_threads set resolved_by = null where resolved_by = p_user;
  -- le journal des partages (partage des comptes) : en dernier, après les règles retirées plus haut, que le
  -- déclencheur y a écrites ; la personne n'y reste ni comme auteur ni comme sujet, la ligne garde le geste
  update platform.account_share_events set actor_user_id = null where actor_user_id = p_user;
  update platform.account_share_events set subject_id = null where subject_kind = 'user' and subject_id = p_user;
  -- ses sièges désignés sur un connecteur (sièges des connecteurs), partis déjà avec ses lignes `members` ; qui a désigné
  -- une personne s'efface
  delete from platform.connector_seats where user_id = p_user;
  update platform.connector_seats set assigned_by = null where assigned_by = p_user;
  -- le grand livre de la clé de l'hôte : les quantités restent, sans la personne
  update platform.usage_ledger set user_id = null where user_id = p_user;
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_user(p_user uuid) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas ces fonctions)
--   drop function platform.read_usage(uuid, date) ; drop function platform.sweep_usage() ;
--   drop function platform.release_usage(uuid) ; drop function platform.settle_usage(uuid, text[], numeric[], text[]) ;
--   drop function platform.hold_usage(uuid, uuid, uuid, uuid, text, text, text[], numeric[], integer) ;
--   forget_user : reprendre son corps de 20261211141649 ; drop table platform.usage_ledger.

-- ====================================================================================================
-- Partie 4 sur 12 : écrite en 20261215171049_platform_decompte_des_sieges.sql.
-- ====================================================================================================

-- Le décompte des sièges et leur mise au plafond par le serveur de l'hôte (connecteurs et comptes, § Compte de l'hôte et
-- compte rattaché) : quand le plafond `host_seats_max` d'un connecteur baisse, ou que l'offre de l'organisation descend,
-- le serveur de l'hôte retire, sans personne connectée, les désignations au-delà du plafond (`syncHostSeats`).
-- 1. `release_seat_holder(organisation, personne, connecteur)` : le cœur du retrait d'une désignation, sorti de
--    `release_seat_accounts` (20261211141649) sans son contrôle d'appelant : sous le verrou de la ligne de membre de la
--    personne, pris avant tout (comme le retrait d'un membre), la désignation supprimée, puis, sous le verrou de chaque
--    identifiant, les comptes de la personne sur ce connecteur dans l'organisation passent `disabled` (`seat_removed`) ;
--    les identifiants libérés sont mis en attente (`queue_hosted_releases`) et rendus ; `null` sans désignation, rien
--    n'est écrit. Appelée par les seules fonctions de la base.
-- 2. `release_seat_accounts`, re-versionnée à signature identique : le contrôle de l'appelant (42501 hors de sa portée),
--    puis le verrou des limites de l'organisation (7601), celui de `trim_host_seats` et de la désignation, puis le cœur :
--    les verrous dans l'ordre de `trim_host_seats` (organisation, ligne de membre, identifiants triés). Un retrait
--    concurrent d'une mise au plafond attend qu'elle finisse, ou la fait attendre : elle compte alors les désignations
--    qui restent, sans en libérer une de trop.
-- 3. `org_slug(organisation)` : l'adresse courte d'une organisation par son identifiant, `null` si elle n'existe pas,
--    sur le modèle d'`org_usage` (20261001090000) ; accordée au rôle du serveur seul : le serveur de l'hôte lit les
--    capacités de l'organisation (`orgLimits`) sans appelant. Une transaction qui porte une personne (`auth.uid()`)
--    lève 42501 : la fonction est liée à la session du serveur sans personne.
-- 4. `trim_host_seats(organisation, connecteur, plafond)`, accordée au rôle du serveur seul, sans appelant (session du
--    serveur sans personne, `withRunnerSession`) : sous le verrou des limites de l'organisation (7601), les désignations
--    au-delà du plafond, les plus récentes (rangées par date de désignation puis personne, les premières gardées),
--    retirées une à une par le cœur ; une ligne au journal de l'organisation, sans personne, quand elle en retire. Le plafond est
--    celui que le serveur lit chez l'hôte, jamais fourni par un client. Une organisation inconnue lève P0002, rien
--    n'est écrit ; un plafond négatif, 22023 ; une transaction qui porte une personne, 42501.
-- 5. `connector_seats.assigned_at` prend par défaut `clock_timestamp()`, l'heure de l'écriture, au lieu de `now()`, celle du
--    début de la transaction : une désignation attend le verrou des limites après l'ouverture de sa transaction, et
--    l'ordre des désignations, qui décide des N premières (`trim_host_seats`), doit suivre celui où elles ont été
--    comptées. Le rôle du serveur n'écrit toujours pas la colonne (droit d'insertion par colonne inchangé).
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue sur `syncHostSeats` seul.

CREATE FUNCTION platform.release_seat_holder(p_org uuid, p_user uuid, p_connector text) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_ids text[];
  v_id text;
begin
  -- La ligne de membre de la personne d'abord, comme le retrait d'un membre (sa ligne, puis la cascade vers son siège) :
  -- les deux retraits simultanés s'attendent sans s'interbloquer. Une liaison en cours (`link_hosted_account`, qui la
  -- partage) finit avant, une liaison suivante attend la fin du retrait ; aucun compte ne se relie entre la lecture et
  -- la désactivation.
  perform 1 from platform.members m where m.org_id = p_org and m.user_id = p_user for no key update;
  delete from platform.connector_seats s where s.org_id = p_org and s.connector = p_connector and s.user_id = p_user;
  if not found then
    return null;
  end if;
  -- Les identifiants de ses comptes de ce connecteur, désactivés avant compris, verrouillés avant de désactiver.
  select coalesce(array_agg(a.linked_id order by a.linked_id), '{}') into v_ids from platform.accounts a
   where a.org_id = p_org and a.connector = p_connector and a.owner_kind = 'user' and a.owner_user_id = p_user
     and a.linked_id is not null;
  foreach v_id in array v_ids loop
    perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_connector || '/' || v_id));
  end loop;
  update platform.accounts a set status = 'disabled', status_reason = 'seat_removed'
   where a.org_id = p_org and a.connector = p_connector and a.owner_kind = 'user' and a.owner_user_id = p_user
     and a.status <> 'disabled';
  return (select coalesce(array_agg(r.id order by r.id), '{}') from platform.queue_hosted_releases(p_connector, v_ids, 'seat_removed') as r(id));
end
$$;

REVOKE ALL ON FUNCTION platform.release_seat_holder(p_org uuid, p_user uuid, p_connector text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION platform.release_seat_accounts(p_org uuid, p_user uuid, p_connector text) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not coalesce(p_org in (select platform.member_orgs()), false) then
    raise exception 'organisation not reachable' using errcode = '42501';
  end if;
  -- Le verrou des limites de l'organisation d'abord, comme `trim_host_seats`, puis la ligne de membre et les
  -- identifiants (le cœur) : un retrait et une mise au plafond simultanés passent l'un après l'autre.
  perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_org::text));
  return platform.release_seat_holder(p_org, p_user, p_connector);
end
$$;

REVOKE ALL ON FUNCTION platform.release_seat_accounts(p_org uuid, p_user uuid, p_connector text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.release_seat_accounts(p_org uuid, p_user uuid, p_connector text) TO platform_server;

CREATE FUNCTION platform.org_slug(p_org uuid) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- La session du serveur sans personne seule (`withRunnerSession`) : `platform_server` sert aussi aux transactions faites
  -- au nom d'une personne, qui n'appellent pas cette fonction.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return (select o.slug from platform.orgs o where o.id = p_org);
end
$$;

REVOKE ALL ON FUNCTION platform.org_slug(p_org uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.org_slug(p_org uuid) TO platform_server;

CREATE FUNCTION platform.trim_host_seats(p_org uuid, p_connector text, p_max integer) RETURNS TABLE(user_id uuid, released text[])
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_user uuid;
  v_released text[];
  v_removed integer := 0;
begin
  -- La session du serveur sans personne seule (`withRunnerSession`) : `platform_server` sert aussi aux transactions faites
  -- au nom d'une personne, qui n'appellent pas cette fonction.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_max is null or p_max < 0 then
    raise exception 'trim_host_seats needs a ceiling of 0 or more' using errcode = '22023';
  end if;
  if not exists (select 1 from platform.orgs o where o.id = p_org) then
    raise exception 'organisation not found' using errcode = 'P0002';
  end if;
  -- Le verrou des limites de l'organisation, celui de la désignation (`requireHostSeat`) : une désignation concurrente
  -- attend, puis se compte contre ce qui reste.
  perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_org::text));
  for v_user in
    select s.user_id from platform.connector_seats s
     where s.org_id = p_org and s.connector = p_connector
     order by s.assigned_at, s.user_id
     offset p_max
  loop
    -- `null` : la désignation est partie entre-temps (la personne retirée de l'organisation), rien à compter.
    v_released := platform.release_seat_holder(p_org, v_user, p_connector);
    if v_released is not null then
      v_removed := v_removed + 1;
      return query select v_user, v_released;
    end if;
  end loop;
  if v_removed > 0 then
    insert into platform.journal (org_id, user_id, method, tool, target, args)
    values (p_org, null, 'api', 'host seats trimmed', p_connector, jsonb_build_object('max', p_max, 'removed', v_removed));
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.trim_host_seats(p_org uuid, p_connector text, p_max integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.trim_host_seats(p_org uuid, p_connector text, p_max integer) TO platform_server;

ALTER TABLE platform.connector_seats ALTER COLUMN assigned_at SET DEFAULT pg_catalog.clock_timestamp();

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas ces fonctions)
--   drop function platform.trim_host_seats(uuid, text, integer) ; drop function platform.org_slug(uuid) ;
--   release_seat_accounts : reprendre son corps de 20261211141649 ; drop function platform.release_seat_holder(uuid, uuid, text) ;
--   alter table platform.connector_seats alter column assigned_at set default now().

-- ====================================================================================================
-- Partie 5 sur 12 : écrite en 20261215171246_platform_garde_des_sieges.sql.
-- ====================================================================================================

-- La garde des sièges au branchement (connecteurs et comptes, § Compte de l'hôte et compte rattaché) : pour un connecteur
-- dont l'hôte vend des sièges (`host_seats_max`), seule une personne qui tient un siège valide relie un compte, ou en
-- réactive un. Valide : une désignation (`connector_seats`) parmi les `plafond` premières de l'organisation, rangées par
-- date de désignation puis personne (l'ordre que garde `trim_host_seats`) : un plafond abaissé sans mise au plafond ne
-- laisse pas brancher les désignations en trop.
-- 1. `holds_host_seat(organisation, personne, connecteur, plafond)`, accordée au rôle du serveur seul : sous la ligne de
--    membre de la personne partagée jusqu'à la fin de la transaction (`for share`, en conflit avec le `for no key
--    update` de `release_seat_holder` et avec la suppression d'un membre), vrai si la personne est membre et que sa
--    désignation est parmi les `plafond` premières. Tout retrait d'une désignation passe par la ligne de membre
--    (`release_seat_holder`, appelé aussi par `trim_host_seats` ; la cascade du retrait d'un membre ; `forget_user`, qui
--    retire ses lignes `members`) : un retrait en cours fait attendre la lecture, qui le voit ensuite ; un retrait qui
--    suit attend la fin de la transaction qui a lu, puis désactive ce qu'elle a relié. Une désignation ajoutée ne recule
--    personne au-delà du plafond : elle se compte au plafond sous le verrou des limites. Une organisation hors de portée
--    de l'appelant lève 42501 ; un plafond absent ou négatif, 22023 (0 est accepté : aucun siège valide).
-- 2. `link_hosted_account(demande, identifiant, date, libellé, plafond)`, la surcharge à un paramètre de plus (corps de
--    20261211141649) : `p_seats_max` nul, aucun siège exigé ; sinon, après le contrôle de la demande et avant le verrou
--    de l'identifiant, la personne sans siège valide est refusée (`seat_required`), rien n'est écrit. Le plafond est
--    celui que le serveur lit chez l'hôte, jamais fourni par un client.
-- 3. `link_hosted_account(demande, identifiant, date, libellé)`, re-versionnée à signature identique : elle appelle la
--    surcharge sans plafond (un seul corps).
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue au retour de tout branchement hébergé (la surcharge
-- absente), qu'il appelle avec ou sans plafond.

CREATE FUNCTION platform.holds_host_seat(p_org uuid, p_user uuid, p_connector text, p_max integer) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not coalesce(p_org in (select platform.member_orgs()), false) then
    raise exception 'organisation not reachable' using errcode = '42501';
  end if;
  if p_max is null or p_max < 0 then
    raise exception 'holds_host_seat needs a ceiling of 0 or more' using errcode = '22023';
  end if;
  -- La ligne de membre partagée jusqu'à la fin de la transaction : un retrait de la désignation (sa ligne de membre
  -- d'abord) attend ce qui suit la lecture, ou s'est vu avant elle.
  perform 1 from platform.members m where m.org_id = p_org and m.user_id = p_user for share;
  if not found then
    return false;
  end if;
  return exists (
    select 1 from (
      select s.user_id from platform.connector_seats s
       where s.org_id = p_org and s.connector = p_connector
       order by s.assigned_at, s.user_id
       limit p_max
    ) kept
     where kept.user_id = p_user);
end
$$;

REVOKE ALL ON FUNCTION platform.holds_host_seat(p_org uuid, p_user uuid, p_connector text, p_max integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.holds_host_seat(p_org uuid, p_user uuid, p_connector text, p_max integer) TO platform_server;

CREATE FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) RETURNS TABLE(account_id uuid, refusal text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_request platform.hosted_link_requests%rowtype;
  v_account uuid;
begin
  if v_user is null then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  if p_linked_id is null or p_linked_id !~ '^[A-Za-z0-9_-]{1,128}$' then
    return query select null::uuid, 'invalid_arguments'::text;
    return;
  end if;
  select r.* into v_request from platform.hosted_link_requests r
   where r.id = p_request and r.user_id = v_user and r.org_id in (select platform.member_orgs());
  if not found then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  -- Sa ligne de membre partagée jusqu'à la fin : un retrait concurrent de la personne attend la liaison, puis désactive
  -- le compte qu'elle a relié (`members_release_hosted`) ; un retrait déjà fait se voit à la relecture qui suit.
  -- Lue dans `members` même (un accès de l'équipe plateforme n'est pas une appartenance) : absente, ou partie pendant
  -- l'attente du verrou, la liaison est refusée.
  perform 1 from platform.members m where m.org_id = v_request.org_id and m.user_id = v_user for share;
  if not found then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  -- Toutes les demandes ouvertes de l'appelant pour ce connecteur, verrouillées dans un ordre fixe avant le verrou de
  -- l'identifiant : deux liaisons de la même personne s'attendent sans s'interbloquer, la seconde trouve la sienne
  -- consommée.
  perform 1 from platform.hosted_link_requests r
   where r.user_id = v_user and r.connector = v_request.connector and r.consumed_at is null
   order by r.id
     for update;
  select r.* into v_request from platform.hosted_link_requests r where r.id = p_request;
  if v_request.consumed_at is not null then
    return query select null::uuid, 'not_found'::text;
    return;
  end if;
  if v_request.expires_at <= now() then
    return query select null::uuid, 'expired'::text;
    return;
  end if;
  -- Un connecteur à sièges : seule une personne qui tient un siège valide relie, sous sa ligne de membre partagée (déjà
  -- prise plus haut) ; un retrait de la désignation en cours a fini avant cette lecture, un retrait suivant attend la
  -- liaison puis désactive le compte.
  if p_seats_max is not null and not platform.holds_host_seat(v_request.org_id, v_user, v_request.connector, p_seats_max) then
    return query select null::uuid, 'seat_required'::text;
    return;
  end if;
  perform pg_advisory_xact_lock(7601, hashtext(v_request.connector || '/' || p_linked_id));
  if exists (select 1 from platform.accounts a
              where a.connector = v_request.connector and a.linked_id = p_linked_id and a.owner_user_id is distinct from v_user) then
    return query select null::uuid, 'forbidden'::text;
    return;
  end if;
  if not exists (select 1 from platform.accounts a
                  where a.connector = v_request.connector and a.linked_id = p_linked_id and a.owner_kind = 'user' and a.owner_user_id = v_user) then
    if p_created_at is null or p_created_at < v_request.created_at - interval '5 minutes' then
      return query select null::uuid, 'no_candidate'::text;
      return;
    end if;
    if exists (select 1 from platform.hosted_link_requests r
                where r.connector = v_request.connector and r.user_id <> v_user and r.consumed_at is null and r.expires_at > now()
                  and p_created_at >= r.created_at - interval '5 minutes') then
      return query select null::uuid, 'ambiguous_candidates'::text;
      return;
    end if;
  end if;
  select a.id into v_account from platform.accounts a
   where a.org_id = v_request.org_id and a.connector = v_request.connector and a.owner_kind = 'user' and a.owner_user_id = v_user
     and (a.linked_id = p_linked_id or lower(a.label) = lower(p_label))
   order by (a.linked_id is not distinct from p_linked_id) desc
   limit 1
     for update;
  if v_account is null then
    insert into platform.accounts (org_id, connector, owner_kind, owner_team_id, owner_user_id, label, mode, status)
    values (v_request.org_id, v_request.connector, 'user', null, v_user, p_label, 'reel', 'active')
    returning id into v_account;
  end if;
  update platform.accounts set linked_id = p_linked_id, linked_at = now(), status = 'active', status_reason = null where id = v_account;
  update platform.hosted_link_requests set consumed_at = now()
   where user_id = v_user and connector = v_request.connector and consumed_at is null;
  -- Relié de nouveau, l'identifiant sert : il sort de la file des identifiants à supprimer chez le tiers, sous le même
  -- verrou que la libération qui l'y a mis.
  delete from platform.hosted_releases h where h.connector = v_request.connector and h.linked_id = p_linked_id;
  return query select v_account, null::text;
end
$$;

REVOKE ALL ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) TO platform_server;

-- La version à quatre paramètres reste pour la fenêtre de montée où la migration passe avant le paquet : à retirer une
-- semaine après la montée de la 2.10.0 (issue d'échéance).
CREATE OR REPLACE FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text) RETURNS TABLE(account_id uuid, refusal text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select * from platform.link_hosted_account(p_request, p_linked_id, p_created_at, p_label, null::integer)
$$;

REVOKE ALL ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas ces fonctions)
--   link_hosted_account (4 paramètres) : reprendre son corps de 20261211141649_platform_sieges_des_connecteurs.sql ;
--   drop function platform.link_hosted_account(uuid, text, timestamptz, text, integer) ;
--   drop function platform.holds_host_seat(uuid, uuid, text, integer).

-- ====================================================================================================
-- Partie 6 sur 12 : écrite en 20261215171311_platform_conservation_grand_livre.sql.
-- ====================================================================================================

-- La conservation du grand livre de la clé de l'hôte (connecteurs et comptes, § Grand livre de la clé de l'hôte,
-- Conservation) : le détail par appel, qui porte l'identifiant de la personne, se garde un nombre de mois après le mois
-- facturé, puis s'efface. L'hôte fixe la durée pour toutes ses organisations et son outillage purge ce qui la dépasse
-- (`oto-platform journal purge --usage-months <mois>`, connexion d'administration). Sans durée, rien n'est purgé. Le
-- récapitulatif par facture n'est pas dans le paquet : l'hôte le fige à la facturation, avec ses prix. Un seul bloc
-- ROLLBACK en fin de fichier.

-- `purge_usage` balaie toutes les organisations par la date de règlement : l'index `usage_ledger_settled_idx`
-- (`org_id, settled_at`) ne sert que la lecture d'une organisation.
CREATE INDEX usage_ledger_settled_at_idx ON platform.usage_ledger USING btree (settled_at) WHERE (state = 'settled'::text);

-- `purge_usage` : les lignes réglées avant le début du mois civil UTC situé `p_months` mois avant le mois courant,
--    retirées (avec 12, une ligne réglée en janvier 2026 part à partir du 1er février 2027) ; une réservation en cours
--    (`held`) n'est jamais touchée ; une durée nulle ne purge rien ; une durée hors de 1 à 1 200 mois est refusée. Rend
--    le nombre de lignes retirées. Réservée à la connexion d'administration, comme `purge_expired` : aucun rôle de session
--    ne l'exécute.
CREATE FUNCTION platform.purge_usage(p_months integer) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_before timestamp with time zone;
  v_purged bigint := 0;
begin
  if p_months is null then
    return 0;
  end if;
  if p_months < 1 or p_months > 1200 then
    raise exception 'p_months must be between 1 and 1200 (got %)', p_months using errcode = '22023';
  end if;
  v_before := (pg_catalog.date_trunc('month', pg_catalog.now() at time zone 'UTC') - pg_catalog.make_interval(months => p_months)) at time zone 'UTC';
  delete from platform.usage_ledger l where l.state = 'settled' and l.settled_at < v_before;
  get diagnostics v_purged = row_count;
  return v_purged;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_usage(p_months integer) FROM PUBLIC, anon, authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas cette fonction)
--   drop function platform.purge_usage(integer) ; drop index platform.usage_ledger_settled_at_idx.

-- ====================================================================================================
-- Partie 7 sur 12 : écrite en 20261215230016_platform_apercu_des_sieges.sql.
-- ====================================================================================================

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

-- ====================================================================================================
-- Partie 8 sur 12 : écrite en 20261216090923_platform_auteur_du_compte.sql.
-- ====================================================================================================

-- Qui a ajouté un compte de connecteur (connecteurs et comptes, § Écran Connecteurs) : le détail d'un connecteur d'équipe
-- ou d'organisation dit « Ajouté par <nom> le <date> », sa créatrice n'en étant pas la propriétaire.
-- 1. `accounts.created_by` : la personne de la session qui insère le compte (`auth.uid()`, valeur par défaut de la
--    colonne), nulle sans personne (outillage, session du serveur sans appelant) et pour tout compte créé avant ce
--    fichier, sans reprise. Lue par `authenticated` ; insérée par personne : aucun droit d'insertion sur la colonne, une
--    insertion qui la nomme est refusée (42501), la valeur par défaut seule l'écrit ; jamais modifiée.
-- 2. `forget_user`, re-versionnée à signature identique (corps de 20261215154439) : la personne s'efface de
--    `created_by`, le compte reste.
-- Additif : une colonne nullable, une fonction re-versionnée. Le paquet sans elle échoue à la lecture des comptes ; un
-- paquet plus ancien avec elle ne la lit pas et ses insertions la remplissent.

ALTER TABLE platform.accounts ADD COLUMN created_by uuid DEFAULT auth.uid();

COMMENT ON COLUMN platform.accounts.created_by IS 'La personne qui a ajouté le compte : auth.uid() de la session qui l''insère, nulle sans personne et pour un compte créé avant la colonne. Jamais insérée ni modifiée par une session.';

GRANT SELECT(created_by) ON TABLE platform.accounts TO authenticated;

CREATE OR REPLACE FUNCTION platform.forget_user(p_user uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_others text;
  -- les organisations où partent des nœuds de la personne : leur lexique se reconstruit (E01-S13)
  v_orgs uuid[];
begin
  if p_user is null then
    raise exception 'forget_user needs the id of a person' using errcode = '22023';
  end if;
  -- Le verrou d'abord : les nœuds que la personne possède ne changent ni de propriétaire ni de place
  -- avant la fin de la transaction. Un nœud rangé dessous entre-temps reste possible : la suppression
  -- l'épargne, et la clé refuse.
  perform 1 from platform.nodes s where s.owner_user_id = p_user order by s.id for no key update;
  -- Fiche D19, option A : le privé part avec la personne, pas ce que d'autres possèdent dessous. Un
  -- nœud d'équipe déplacé dans un espace personnel garde son propriétaire (H71) : il le reste ici.
  -- Cette lecture ne sert qu'à nommer les chemins : le refus tient à la clé.
  select string_agg(distinct o.slug || ':' || n.path, ', ' order by o.slug || ':' || n.path)
    into v_others
    from platform.nodes s
    join platform.nodes n on n.org_id = s.org_id and n.lpath operator(extensions.<@) s.lpath
    join platform.orgs o on o.id = n.org_id
   where s.owner_user_id = p_user
     and n.owner_kind is not null
     and n.owner_user_id is distinct from p_user;
  if v_others is not null then
    raise exception 'forget_user: nodes of other owners lie under the nodes of this person, move them first: %', v_others
      using errcode = '23503';
  end if;
  -- Ne partent que les nœuds dont la personne est la propriétaire effective : ni un nœud d'un autre
  -- propriétaire explicite, ni ce qui est dessous. Un tel nœud présent à la fin de l'instruction, même
  -- rangé après la lecture, garde son parent : `nodes_parent_id_fkey` refuse (23503). La condition sur
  -- `n` lui-même se relit sur sa dernière version quand une autre transaction l'a changé entre-temps.
  -- Les organisations des nœuds supprimés, rendues par la suppression même (E01-S13).
  with gone as (
    delete from platform.nodes n
     using platform.nodes s
     where s.owner_user_id = p_user
       and n.org_id = s.org_id
       and n.lpath operator(extensions.<@) s.lpath
       and (n.owner_kind is null or n.owner_user_id is not distinct from p_user)
       and not exists (select 1 from platform.nodes x
                        where x.org_id = s.org_id
                          and x.lpath operator(extensions.<@) s.lpath
                          and n.lpath operator(extensions.<@) x.lpath
                          and x.owner_kind is not null
                          and x.owner_user_id is distinct from p_user)
    returning n.org_id
  )
  select array_agg(distinct gone.org_id) into v_orgs from gone;
  -- ses mots aussi : le lexique de ces organisations, reconstruit depuis ce qui reste (E01-S13)
  perform platform.lexicon_rebuild(o.id) from unnest(v_orgs) as o(id);
  -- autrefois en cascade
  delete from platform.members where user_id = p_user;
  delete from platform.team_members where user_id = p_user;
  delete from platform.access_rules where subject_user_id = p_user;
  delete from platform.accounts where owner_user_id = p_user;
  delete from platform.ctx where user_id = p_user;
  delete from platform.platform_grants where user_id = p_user;
  delete from platform.platform_staff where user_id = p_user;
  -- ses correspondances chez les émetteurs (E01-S11)
  delete from platform.identities where user_id = p_user;
  -- autrefois `set null`
  update platform.teams set lead_user_id = null where lead_user_id = p_user;
  update platform.journal set user_id = null where user_id = p_user;
  update platform.invitations set invited_by = null where invited_by = p_user;
  update platform.invitations set accepted_by = null where accepted_by = p_user;
  update platform.nodes set created_by = null where created_by = p_user;
  update platform.nodes set updated_by = null where updated_by = p_user;
  update platform.access_rules set created_by = null where created_by = p_user;
  update platform.platform_staff set added_by = null where added_by = p_user;
  update platform.platform_grants set granted_by = null where granted_by = p_user;
  update platform.platform_grants set revoked_by = null where revoked_by = p_user;
  update platform.admin_journal set user_id = null where user_id = p_user;
  update platform.node_drafts set created_by = null where created_by = p_user;
  update platform.node_drafts set updated_by = null where updated_by = p_user;
  update platform.blocks set claimed_by_user = null where claimed_by_user = p_user;
  update platform.blocks set created_by = null where created_by = p_user;
  update platform.blocks set updated_by = null where updated_by = p_user;
  update platform.node_versions set author = null where author = p_user;
  update platform.node_aliases set created_by = null where created_by = p_user;
  update platform.feedback set user_id = null where user_id = p_user;
  update platform.feedback set handled_by = null where handled_by = p_user;
  update platform.connector_activations set activated_by = null where activated_by = p_user;
  -- qui a fermé un connecteur (écran Connecteurs, lot 2)
  update platform.connector_activations set closed_by = null where closed_by = p_user;
  update platform.sim_outbox set created_by = null where created_by = p_user;
  update platform.sim_outbox set sent_by = null where sent_by = p_user;
  -- l'auteur d'un lien public (E05-S10, ADR-013)
  update platform.node_shares set created_by = null where created_by = p_user;
  -- l'auteur d'un fichier joint (E10-S02)
  update platform.files set created_by = null where created_by = p_user;
  -- ses tickets de dépôt par lien (E10-S02 lot f, ADR-018)
  delete from platform.upload_tickets where user_id = p_user;
  -- ses exclusions (entrée sans invitation) : aucune ligne nominative ne reste ; l'auteur d'une exclusion s'efface
  delete from platform.member_exclusions where user_id = p_user;
  update platform.member_exclusions set excluded_by = null where excluded_by = p_user;
  -- ses commentaires et ses fils (commentaires d'une page) restent, sans elle ; elle sort des mentions
  update platform.comments set author = null where author = p_user;
  update platform.comments set mentions = array_remove(mentions, p_user) where p_user = any(mentions);
  update platform.comment_threads set created_by = null where created_by = p_user;
  update platform.comment_threads set resolved_by = null where resolved_by = p_user;
  -- le journal des partages (partage des comptes) : en dernier, après les règles retirées plus haut, que le
  -- déclencheur y a écrites ; la personne n'y reste ni comme auteur ni comme sujet, la ligne garde le geste
  update platform.account_share_events set actor_user_id = null where actor_user_id = p_user;
  update platform.account_share_events set subject_id = null where subject_kind = 'user' and subject_id = p_user;
  -- ses sièges désignés sur un connecteur (sièges des connecteurs), partis déjà avec ses lignes `members` ; qui a désigné
  -- une personne s'efface
  delete from platform.connector_seats where user_id = p_user;
  update platform.connector_seats set assigned_by = null where assigned_by = p_user;
  -- le grand livre de la clé de l'hôte : les quantités restent, sans la personne
  update platform.usage_ledger set user_id = null where user_id = p_user;
  -- qui a ajouté un compte de connecteur : le compte reste, sans elle
  update platform.accounts set created_by = null where created_by = p_user;
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_user(p_user uuid) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne lit pas la colonne)
--   forget_user : reprendre son corps de 20261215154439 ; alter table platform.accounts drop column created_by.

-- ====================================================================================================
-- Partie 9 sur 12 : écrite en 20261216091000_platform_cle_du_client_contournee.sql.
-- ====================================================================================================

-- La clé du client contournée (oto-now/oto-core#353, décisions de JB du 15/12) : un appel servi par la clé de l'hôte
-- alors que l'organisation avait son propre compte du connecteur, actif ou en erreur, à l'une des étapes de l'appel,
-- sans qu'aucun compte actif n'atteigne le niveau qu'exige la fonction pour la personne (le plus souvent la garde de
-- dépense : la lecture seule sur le compte de l'organisation ; ou un compte en erreur, à reconnecter). L'appel reste
-- servi par l'hôte ; le grand livre le marque, pour que l'hôte le montre à part.
-- 1. `usage_ledger.client_key_bypassed` : `false` par défaut, lignes déjà écrites comprises.
-- 2. `hold_usage` à dix paramètres, le dernier la marque, sans défaut ; celle à neuf, re-versionnée à signature
--    identique (son corps, celui de 20261215154439, passe dans la nouvelle), l'appelle avec `false` : un seul corps.
-- 3. `read_usage` rend `client_key_bypassed` et regroupe aussi par elle, réglées comme réservées : supprimée puis
--    recréée, son type de retour changeant (elle arrive avec 20261215154439, qu'aucune version publiée ne porte).
-- Additive : une colonne à défaut, une surcharge, une fonction re-versionnée, une fonction de lecture recréée.

ALTER TABLE platform.usage_ledger ADD COLUMN client_key_bypassed boolean DEFAULT false NOT NULL;

COMMENT ON COLUMN platform.usage_ledger.client_key_bypassed IS 'Appel servi par la clé de l''hôte alors que l''organisation avait son propre compte du connecteur, sous le niveau qu''exige la fonction pour la personne ou en erreur.';

CREATE FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer, p_client_key_bypassed boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- La session du serveur sans personne seule (`withRunnerSession`) : `platform_server` sert aussi aux transactions faites
  -- au nom d'une personne, qui n'appellent pas cette fonction.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_units is null or pg_catalog.cardinality(p_units) = 0 or pg_catalog.cardinality(p_units) <> pg_catalog.cardinality(p_worst) then
    raise exception 'hold_usage needs one worst case per unit' using errcode = '22023';
  end if;
  if p_seconds is null or p_seconds < 1 or p_seconds > 604800 then
    raise exception 'hold_usage needs a hold of 1 second to 7 days' using errcode = '22023';
  end if;
  if not exists (select 1 from platform.accounts a where a.id = p_account and a.org_id = p_org and a.connector = p_connector) then
    raise exception 'account not of this organisation and connector' using errcode = '42501';
  end if;
  -- Une marque nulle est refusée par la colonne (`not null`, 23502) : la réservation ne s'écrit pas, l'appel non plus.
  insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, expires_at, client_key_bypassed)
  select p_call, p_org, p_user, p_account, p_connector, p_function, u.unit, u.worst, u.worst, 'held', pg_catalog.now() + pg_catalog.make_interval(secs => p_seconds), p_client_key_bypassed
    from unnest(p_units, p_worst) as u(unit, worst);
end
$$;

REVOKE ALL ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer, p_client_key_bypassed boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer, p_client_key_bypassed boolean) TO platform_server;

CREATE OR REPLACE FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- Un paquet qui ne connaît pas la marque : un appel sans clé du client contournée.
  perform platform.hold_usage(p_call, p_org, p_user, p_account, p_connector, p_function, p_units, p_worst, p_seconds, false);
end
$$;

REVOKE ALL ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) TO platform_server;

DROP FUNCTION IF EXISTS platform.read_usage(uuid, date);
CREATE FUNCTION platform.read_usage(p_org uuid, p_month date) RETURNS TABLE(state text, connector text, function text, user_id uuid, account_id uuid, client_key_bypassed boolean, unit text, quantity numeric, calls bigint)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_from timestamp with time zone;
  v_to timestamp with time zone;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_month is null or pg_catalog.date_trunc('month', p_month) <> p_month then
    raise exception 'read_usage needs the first day of a month' using errcode = '22023';
  end if;
  if not exists (select 1 from platform.orgs o where o.id = p_org) then
    raise exception 'organisation not found' using errcode = 'P0002';
  end if;
  -- Le mois civil UTC, compté à la date de règlement.
  v_from := p_month::timestamp at time zone 'UTC';
  v_to := (p_month + interval '1 month')::timestamp at time zone 'UTC';
  -- La clé du client contournée en ligne à part : la somme des deux lignes d'un groupe est celle d'avant la marque.
  return query
    select 'settled'::text, l.connector, l.function, l.user_id, l.account_id, l.client_key_bypassed, l.unit, sum(l.quantity), count(*)
      from platform.usage_ledger l
     where l.org_id = p_org and l.state = 'settled' and l.settled_at >= v_from and l.settled_at < v_to
     group by l.connector, l.function, l.user_id, l.account_id, l.client_key_bypassed, l.unit;
  -- Les réservations en cours se régleront maintenant ou plus tard : elles ne comptent qu'au mois en cours.
  if pg_catalog.now() >= v_from and pg_catalog.now() < v_to then
    return query
      select 'held'::text, l.connector, l.function, null::uuid, null::uuid, l.client_key_bypassed, l.unit, sum(l.quantity), count(*)
        from platform.usage_ledger l
       where l.org_id = p_org and l.state = 'held'
       group by l.connector, l.function, l.client_key_bypassed, l.unit;
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.read_usage(p_org uuid, p_month date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.read_usage(p_org uuid, p_month date) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne lit pas la marque)
--   read_usage : drop function platform.read_usage(uuid, date), puis reprendre son corps de 20261215154439 ;
--   hold_usage à neuf paramètres : reprendre son corps de 20261215154439 ;
--   drop function platform.hold_usage(uuid, uuid, uuid, uuid, text, text, text[], numeric[], integer, boolean) ;
--   alter table platform.usage_ledger drop column client_key_bypassed.

-- ====================================================================================================
-- Partie 10 sur 12 : écrite en 20261216151041_platform_seuils_pg_trgm_dans_le_corps.sql.
-- ====================================================================================================

-- Les seuils de `pg_trgm` posés dans le corps des fonctions, plus dans leur en-tête : une base se restaure par
-- `pg_restore` avec un rôle qui n'est pas superutilisateur (base et portabilité, § Port de base).
--
-- `lexicon_fix`, `route_candidates` et `search_content` posaient leurs seuils par une clause `set` de leur en-tête
-- (`pg_proc.proconfig`). Postgres ne rejoue une telle clause, pour un rôle non superutilisateur, que si la session a déjà
-- chargé la bibliothèque de l'extension : `pg_restore` d'une base où `pg_trgm` est déjà installée (base préparée par
-- `db prepare`, Postgres managé) refusait les trois fonctions (« permission denied to set parameter
-- pg_trgm.similarity_threshold », 42501), à recréer à la main. Chaque fonction pose désormais ses seuils au début de son
-- corps (`set_config(…, true)`, local à la transaction) et rétablit en sortie la valeur qu'elle a trouvée : un appel ne
-- laisse rien à la suite de la transaction, comme la clause `set`, qui rétablissait la valeur à la sortie. Une erreur
-- annule la transaction, ou le point de sauvegarde, qui rétablit le réglage avec elle. Les seuils ne changent pas :
-- 0,43 et 0,43 (`similarity_threshold`, `word_similarity_threshold`) pour `route_candidates`, 0,3 pour `lexicon_fix` et
-- `search_content`. `lexicon_fix`, appelée par les deux autres, rétablit le seuil de son appelant en rendant la main.
--
-- `lexicon_fix` et `route_candidates` passent de `sql` à `plpgsql`, la seule langue où une instruction suit la requête
-- (le rétablissement) ; leur requête est celle de 20260930100000, à l'identique, les opérateurs `%`, `%>` et `<%` gardés
-- pour que les index de trigrammes servent (`tests/sql/route-candidates-plan.sql`). `#variable_conflict use_column` :
-- un nom de colonne l'emporte sur une variable de même nom, comme dans une fonction `sql`. `search_content` garde son
-- corps de 20261001150000, plus les trois lignes du seuil. Signatures, types rendus, `security definer`, `stable`,
-- `search_path` vide et privilèges inchangés (`create or replace` les garde). Aucune table, colonne, policy ni index.
--
-- Les migrations publiées qui posent ces clauses (20260928100000, 20260930100000, 20261001150000) restent figées : une
-- base installée de neuf les joue, puis celle-ci les remplace. `tests/integration/route-candidates-index.test.ts` refuse
-- toute fonction de `platform` qui pose un paramètre de `pg_trgm` dans son en-tête.

-- 1. La correction d'un mot par le lexique : seuil 0,3.
CREATE OR REPLACE FUNCTION platform.lexicon_fix(p_org uuid, p_word text) RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $_$
#variable_conflict use_column
declare
  -- le seuil de l'appelant, rétabli en sortie
  v_similarity text := pg_catalog.current_setting('pg_trgm.similarity_threshold', true);
  v_fix text;
begin
  perform pg_catalog.set_config('pg_trgm.similarity_threshold', '0.3', true);
  select l.word into v_fix
    from platform.lexicon l
   where p_word ~ '^[a-z]{5,40}$'
     and not exists (select 1 from platform.lexicon k where k.org_id = p_org and k.word = p_word)
     and l.org_id = p_org and l.word operator(extensions.%) p_word
   order by extensions.similarity(l.word, p_word) desc, abs(char_length(l.word) - char_length(p_word)), l.word
   limit 1;
  perform pg_catalog.set_config('pg_trgm.similarity_threshold', v_similarity, true);
  return v_fix;
end;
$_$;

REVOKE ALL ON FUNCTION platform.lexicon_fix(p_org uuid, p_word text) FROM PUBLIC;

-- 2. Les candidates du routage : seuils 0,43 et 0,43.
CREATE OR REPLACE FUNCTION platform.route_candidates(p_org uuid, p_query text, p_kind text DEFAULT NULL::text, p_limit integer DEFAULT 50) RETURNS TABLE(node_id uuid, path text, title text, summary text, kind text, owner_team_id uuid, s_summary real, s_title real, lexical real, query_lexemes integer, s_phrase real, lexical_title real)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
#variable_conflict use_column
declare
  -- les seuils de l'appelant, rétablis en sortie
  v_similarity text := pg_catalog.current_setting('pg_trgm.similarity_threshold', true);
  v_word_similarity text := pg_catalog.current_setting('pg_trgm.word_similarity_threshold', true);
begin
  perform pg_catalog.set_config('pg_trgm.similarity_threshold', '0.43', true);
  perform pg_catalog.set_config('pg_trgm.word_similarity_threshold', '0.43', true);
  return query
  with words as materialized (
    -- la demande sans accents, en minuscules, mots séparés d'une espace ; aucune ligne pour qui n'est pas
    -- membre de l'organisation : rien n'est alors présélectionné
    select platform.norm_words(left(coalesce(p_query, ''), 500)) as norm
     where (select auth.uid()) is not null and p_org in (select platform.member_orgs())
  ),
  fixes as materialized (
    -- chaque mot distinct de la demande, sa correction par le lexique (AC-a5), et leurs lexèmes
    select d.word, platform.lexicon_fix(p_org, d.word) as fix,
           tsvector_to_array(to_tsvector('platform.fr'::regconfig, d.word)) as lex
      from (select distinct u.word from words w, unnest(string_to_array(nullif(w.norm, ''), ' ')) u(word)) d
  ),
  qx as materialized (
    -- la demande et la demande corrigée (chaque mot remplacé par sa correction), bordées d'espaces ; les
    -- lexèmes de la demande ; la requête plein texte de ceux-ci et de ceux des corrections
    select ' ' || w.norm || ' ' as q,
           ' ' || coalesce((select string_agg(coalesce(f.fix, u.word), ' ' order by u.ord)
                              from unnest(string_to_array(nullif(w.norm, ''), ' ')) with ordinality u(word, ord)
                              join fixes f on f.word = u.word), '') || ' ' as qf,
           x.lex,
           case when cardinality(x.lex) + (select count(*) from fixes f where f.fix is not null) > 0
                then array_to_string(array(select distinct pg_catalog.quote_literal(l)
                                             from (select unnest(x.lex) as l
                                                   union
                                                   select unnest(tsvector_to_array(to_tsvector('platform.fr'::regconfig, f.fix)))
                                                     from fixes f where f.fix is not null) a), ' | ')::tsquery
           end as lexq
      from words w,
           lateral (select array(select distinct unnest(tsvector_to_array(
                      to_tsvector('platform.fr'::regconfig, ' ' || w.norm || ' ')))) as lex) x
  ),
  pre as (
    -- un lexème de la demande ou d'une correction (`lexical` positif)
    select n.id from platform.nodes n
     where n.org_id = p_org and n.search_tsv @@ (select qx.lexq from qx)
    union
    -- le titre ressemble à la demande
    select n.id from platform.nodes n
     where n.org_id = p_org and platform.norm(n.title) operator(extensions.%) (select qx.q from qx)
    union
    -- le résumé ressemble à la demande, ou la porte
    select n.id from platform.nodes n
     where n.org_id = p_org
       and (platform.norm(n.summary) operator(extensions.%) (select qx.q from qx)
            or platform.norm(n.summary) operator(extensions.%>) (select qx.q from qx))
    union
    -- les mêmes ressemblances à la demande corrigée, quand un mot a une correction
    select n.id from platform.nodes n
     where n.org_id = p_org and (select qx.qf <> qx.q from qx)
       and platform.norm(n.title) operator(extensions.%) (select qx.qf from qx)
    union
    select n.id from platform.nodes n
     where n.org_id = p_org and (select qx.qf <> qx.q from qx)
       and (platform.norm(n.summary) operator(extensions.%) (select qx.qf from qx)
            or platform.norm(n.summary) operator(extensions.%>) (select qx.qf from qx))
    union
    -- le titre est contenu dans la demande, ou dans la demande corrigée : aucun index de trigrammes ne le
    -- sert, calculé sur les seuls titres des nœuds candidats de l'organisation
    select n.id from platform.nodes n
     where n.org_id = p_org and n.status = 'published' and n.parent_id is not null
       and n.deleted_at is null and (p_kind is null or n.kind = p_kind)
       and (platform.norm(n.title) operator(extensions.<%) (select qx.q from qx)
            or platform.norm(n.title) operator(extensions.<%) (select qx.qf from qx))
  ),
  found as materialized (
    -- nœuds présélectionnés, publiés, hors racine et hors corbeille (M58), du genre demandé
    select n.id, n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id, n.path, n.title,
           n.summary, n.kind, n.search_tsv
      from platform.nodes n
     where n.org_id = p_org and n.id in (select pre.id from pre)
       and n.status = 'published' and n.parent_id is not null and n.deleted_at is null
       and (p_kind is null or n.kind = p_kind)
  ),
  cand as materialized (
    -- lisibles par l'appelant, avant le tri et la coupe : même calcul que `search_content` (N24) ; leurs
    -- lexèmes (titre et résumé) et ceux du titre seul (AC-a4)
    select f.id, f.path, f.title, f.summary, f.kind, tsvector_to_array(f.search_tsv) as lex,
           tsvector_to_array(to_tsvector('platform.fr'::regconfig, platform.norm_words(f.title))) as title_lex
      from found f
     where platform.node_level_for(f.org_id, f.lpath, f.owner_kind, f.owner_team_id, f.owner_user_id) >= 1
  ),
  ql as materialized (
    -- chaque lexème de la demande, ceux qui comptent pour lui (le sien et ceux des corrections des mots qui
    -- le donnent, AC-a5) et son poids (AC-a3) : 1 + ln(n / df), n le nombre de candidates lisibles, df celui
    -- des candidates qui le portent ; 1 si aucune ne le porte. Un nœud illisible ne compte pas (AC-a7).
    select l.lexeme, l.alts,
           case when d.df = 0 then 1 else 1 + ln(t.n::double precision / d.df) end as w
      from (select x.lexeme,
                   array[x.lexeme] || coalesce((select array_agg(distinct a.lexeme)
                                                  from fixes f,
                                                       unnest(tsvector_to_array(to_tsvector('platform.fr'::regconfig, f.fix))) a(lexeme)
                                                 where f.fix is not null and x.lexeme = any (f.lex)), '{}') as alts
              from qx, unnest(qx.lex) x(lexeme)) l
      cross join (select count(*) as n from cand) t
      cross join lateral (select count(*) as df from cand c where c.lex && l.alts) d
  ),
  scored as (
    select c.id, c.path, c.title, c.summary, c.kind,
           -- la demande (ou la demande corrigée) cherchée dans le résumé : une formulation qu'il porte mot pour
           -- mot vaut 1
           greatest(extensions.similarity(platform.norm(c.summary), qx.q),
                    extensions.word_similarity(qx.q, platform.norm(c.summary)),
                    extensions.similarity(platform.norm(c.summary), qx.qf),
                    extensions.word_similarity(qx.qf, platform.norm(c.summary)))::real as s_summary,
           greatest(extensions.similarity(platform.norm(c.title), qx.q),
                    extensions.word_similarity(platform.norm(c.title), qx.q),
                    extensions.similarity(platform.norm(c.title), qx.qf),
                    extensions.word_similarity(platform.norm(c.title), qx.qf))::real as s_title,
           -- les formulations du résumé, une à une (AC-a2) : 1 quand la demande en est une, ou en contient une
           coalesce((select max(greatest(extensions.similarity(p.piece, qx.q), extensions.word_similarity(p.piece, qx.q),
                                         extensions.similarity(p.piece, qx.qf), extensions.word_similarity(p.piece, qx.qf)))
                       from (select platform.norm_words(r.raw) as piece
                               from unnest(regexp_split_to_array(c.summary, '[«»"“”.;:!?]')) r(raw)) p
                      where p.piece <> ''), 0)::real as s_phrase,
           coalesce((select sum(ql.w) filter (where c.lex && ql.alts) / sum(ql.w) from ql), 0)::real as lexical,
           coalesce((select sum(ql.w) filter (where c.title_lex && ql.alts) / sum(ql.w) from ql), 0)::real as lexical_title,
           cardinality(qx.lex) as query_lexemes
      from cand c cross join qx
  )
  select s.id, s.path, s.title, s.summary, s.kind,
         (select o.owner_team_id from platform.node_owner(s.id) o),
         s.s_summary, s.s_title, s.lexical, s.query_lexemes, s.s_phrase, s.lexical_title
    from scored s
   order by greatest(s.s_summary, s.s_title, s.s_phrase, s.lexical) desc, s.path
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
  perform pg_catalog.set_config('pg_trgm.similarity_threshold', v_similarity, true);
  perform pg_catalog.set_config('pg_trgm.word_similarity_threshold', v_word_similarity, true);
end;
$_$;

REVOKE ALL ON FUNCTION platform.route_candidates(p_org uuid, p_query text, p_kind text, p_limit integer) FROM PUBLIC;

-- 3. La recherche de `find` : seuil 0,3.
CREATE OR REPLACE FUNCTION platform.search_content(p_org uuid, p_query text, p_kinds text[] DEFAULT NULL::text[], p_limit integer DEFAULT 20) RETURNS TABLE(node_id uuid, path text, title text, summary text, kind text, match text, block_id uuid, block_type text, block_key text, column_name text, snippet text, rank real, block_total integer)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  -- le seuil de l'appelant, rétabli en sortie
  v_similarity text := pg_catalog.current_setting('pg_trgm.similarity_threshold', true);
  -- Mots vides que la liste `french` de Postgres garde (« les » y devient le lexème « le »).
  v_stop constant text[] := array['les', 'a', 'cet', 'cette', 'ca', 'cela', 'ceci', 'celui',
    'celle', 'celles', 'ceux', 'ils', 'elles', 'leurs', 'donc', 'or', 'ni', 'car', 'quoi', 'dont',
    'si', 'tres', 'comme', 'aussi', 'alors', 'quel', 'quelle', 'quels', 'quelles'];
  -- extrait : tout le texte court (résumé, cellule), un fragment d'un bloc long ; termes en gras
  v_short constant text := 'HighlightAll=true, StartSel=**, StopSel=**';
  v_long constant text := 'MaxFragments=1, MaxWords=24, MinWords=8, ShortWord=2, StartSel=**, StopSel=**';
  v_norm text := platform.norm_words(left(coalesce(p_query, ''), 500));
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_fuzzy boolean := char_length(v_norm) >= 4;
  v_terms text[] := '{}';
  -- la requête de chaque terme, telle que les passes la cherchent (préfixe compris pour le dernier)
  v_queries tsquery[] := '{}';
  -- la même, en OU avec la correction du terme quand il en a une (HN-E01S13-1)
  v_fixed tsquery[] := '{}';
  v_fixes boolean := false;
  -- parts de termes possibles dans une tranche : de 0 à tous, soit le nombre de termes + 1
  v_levels double precision;
  v_word text;
  v_fix text;
  v_term tsquery;
  v_and tsquery;
  v_or tsquery;
  -- les mêmes, termes corrigés
  v_fixed_and tsquery;
  v_fixed_or tsquery;
  -- la passe : sa requête, celle de chacun de ses termes, et leur OU, qui surligne l'extrait
  v_pass tsquery;
  v_pass_terms tsquery[];
  v_pass_or tsquery;
begin
  if (select auth.uid()) is null or p_org is null or p_org not in (select platform.member_orgs()) then
    raise exception 'not a member of this organization' using errcode = '42501';
  end if;
  perform pg_catalog.set_config('pg_trgm.similarity_threshold', '0.3', true);
  -- Termes : les mots qui ont une racine (ni mot vide de Postgres, ni de la liste ci-dessus), 32 au
  -- plus ; le dernier vaut aussi comme début de mot (« prosp » trouve « prospects »).
  foreach v_word in array coalesce(string_to_array(nullif(v_norm, ''), ' '), '{}') loop
    if v_word <> all (v_stop) and numnode(to_tsquery('platform.fr'::regconfig, v_word)) > 0 then
      v_terms := v_terms || v_word;
    end if;
  end loop;
  v_terms := v_terms[1:32];
  if cardinality(v_terms) = 0 then
    perform pg_catalog.set_config('pg_trgm.similarity_threshold', v_similarity, true);
    return;
  end if;
  for i in 1 .. cardinality(v_terms) loop
    v_term := to_tsquery('platform.fr'::regconfig, v_terms[i]);
    if i = cardinality(v_terms) then
      v_term := v_term || to_tsquery('simple'::regconfig, v_terms[i] || ':*');
    end if;
    v_queries := array_append(v_queries, v_term);
    v_and := case when v_and is null then v_term else v_and && v_term end;
    v_or := case when v_or is null then v_term else v_or || v_term end;
    -- Correction (HN-E01S13-1) par `lexicon_fix` (E11-S04, HN-E11S04-4) : un terme de lettres seules, de 5
    -- à 40, que le lexique ne connaît pas ; le dernier ne l'est pas quand il commence un mot connu
    -- (« prosp »), exception propre à la recherche. Le lexique porte tous les mots publiés de
    -- l'organisation : un mot pris dans un nœud illisible ne trouve que ce nœud, que le niveau de lecture
    -- retire ensuite (AC-b6).
    v_fix := null;
    if not (i = cardinality(v_terms)
            and exists (select 1 from platform.lexicon l
                         where l.org_id = p_org and l.word like v_terms[i] || '%')) then
      v_fix := platform.lexicon_fix(p_org, v_terms[i]);
      if v_fix is not null then
        v_term := v_term || to_tsquery('platform.fr'::regconfig, v_fix);
        v_fixes := true;
      end if;
    end if;
    v_fixed := array_append(v_fixed, v_term);
    v_fixed_and := case when v_fixed_and is null then v_term else v_fixed_and && v_term end;
    v_fixed_or := case when v_fixed_or is null then v_term else v_fixed_or || v_term end;
  end loop;
  v_levels := cardinality(v_terms) + 1;

  -- Trois passes, la correction en dernier recours (HN-E01S13-1) : (1) tous les termes tels quels
  -- (ET), comme la ligne de base ; (2) si rien n'est trouvé et qu'un terme a une correction, chaque
  -- terme ou sa correction (ET) ; (3) si rien encore, l'un des termes ou l'une des corrections (OU),
  -- sauf pour un seul terme, que la passe d'avant a déjà cherché.
  for v_step in 1 .. 3 loop
    if v_step = 1 then
      v_pass := v_and;
      v_pass_terms := v_queries;
      v_pass_or := v_or;
    elsif v_step = 2 then
      continue when not v_fixes;
      v_pass := v_fixed_and;
      v_pass_terms := v_fixed;
      v_pass_or := v_fixed_or;
    else
      exit when cardinality(v_terms) = 1;
      v_pass := v_fixed_or;
      v_pass_terms := v_fixed;
      v_pass_or := v_fixed_or;
    end if;
    return query
    with node_hits as (
      select n.id from platform.nodes n
       where n.org_id = p_org and n.search_tsv @@ v_pass
      union
      select n.id from platform.nodes n
       where v_fuzzy and n.org_id = p_org
         and platform.norm(n.title) operator(extensions.%>) v_norm
    ),
    block_hits as (
      select b.id, b.node_id, b.type, b.key, b.text, b.data, b.position, b.search_tsv,
             ts_rank_cd(b.search_tsv, v_pass, 32) as r
        from platform.blocks b
       where b.org_id = p_org and b.state = 'published' and b.search_tsv @@ v_pass
    ),
    block_terms as (
      -- rangs des termes que portent les blocs trouvés d'un nœud
      select h.node_id, array_agg(distinct t.i) as terms
        from block_hits h
        join unnest(v_pass_terms) with ordinality as t(q, i) on h.search_tsv @@ t.q
       group by h.node_id
    ),
    found_nodes as materialized (
      -- nœuds trouvés, publiés, hors racine et hors corbeille (M58), du genre demandé
      select n.id, n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id, n.path,
             n.title, n.summary, n.kind, n.meta, n.search_tsv
        from platform.nodes n
       where n.id in (select h.id from node_hits h union select h.node_id from block_hits h)
         and n.status = 'published' and n.parent_id is not null and n.deleted_at is null
         and (p_kinds is null or n.kind = any (p_kinds))
    ),
    cand as (
      -- visibles de l'appelant, calculés sur les seuls nœuds trouvés : même calcul que la policy
      -- de lecture de nodes (node_level_for, N24)
      select f.id, f.path, f.title, f.summary, f.kind, f.meta, f.search_tsv,
             to_tsvector('platform.fr'::regconfig, platform.norm_words(f.title)) @@ v_pass as in_title,
             case when v_fuzzy then extensions.word_similarity(v_norm, platform.norm(f.title)) else 0 end as sim,
             -- termes que couvre le nœud entier : son titre et son résumé, ou l'un de ses blocs
             -- publiés, lignes comprises (la ressemblance de trigrammes du titre n'en couvre aucun).
             -- Au passage OU, les blocs trouvés sont tous les blocs publiés qui portent un terme ;
             -- au passage ET, un nœud trouvé par son titre et son résumé ou par un bloc porte tous
             -- les termes, et seul un nœud trouvé par les trigrammes de son titre lit ses autres
             -- blocs, terme par terme.
             (select count(*)
                from unnest(v_pass_terms) with ordinality as t(q, i)
               where f.search_tsv @@ t.q
                  or coalesce(t.i = any (bt.terms), false)
                  or (v_pass <> v_pass_or
                      and exists (select 1 from platform.blocks b
                                   where b.node_id = f.id and b.state = 'published'
                                     and b.search_tsv @@ t.q)))::double precision as covered
        from found_nodes f
        left join block_terms bt on bt.node_id = f.id
       where platform.node_level_for(f.org_id, f.lpath, f.owner_kind, f.owner_team_id,
                                     f.owner_user_id) >= 1
    ),
    hits as (
      -- rang = début de la tranche + (termes couverts + rang d'avant dans la tranche) / v_levels :
      -- un terme couvert de plus passe devant tout le rang d'avant, qui départage à part égale.
      -- Rang d'avant dans la tranche : titre 0,5 si le plein texte le trouve + 0,5 × ressemblance
      -- (0,3 au moins : sinon le titre n'est pas trouvé), résumé et bloc ts_rank_cd normalisé,
      -- dans [0, 1) ; chaque rang reste dans sa tranche.
      select c.id as node_id, c.path, c.title, c.summary, c.kind, c.meta, 'title'::text as match,
             null::uuid as block_id, null::text as block_type, null::text as block_key,
             null::text as block_text, null::jsonb as block_data, null::double precision as pos,
             (2 + (c.covered + case when c.in_title then 0.5 else 0 end + 0.5 * c.sim)
                  / v_levels)::real as rank,
             null::integer as block_total
        from cand c
       where c.in_title or c.sim >= 0.6
      union all
      select c.id, c.path, c.title, c.summary, c.kind, c.meta, 'summary', null, null, null, null,
             null, null, (1 + (c.covered + ts_rank_cd(c.search_tsv, v_pass, 32)) / v_levels)::real, null
        from cand c
       where c.search_tsv @@ v_pass and not c.in_title and c.sim < 0.6
      union all
      select k.node_id, k.path, k.title, k.summary, k.kind, k.meta, 'block', k.id, k.type, k.key,
             k.text, k.data, k.position, ((k.covered + k.r) / v_levels)::real, k.total
        from (select h.id, h.node_id, h.type, h.key, h.text, h.data, h.position, h.r,
                     c.path, c.title, c.summary, c.kind, c.meta, c.covered,
                     row_number() over (partition by h.node_id
                                        order by h.r desc, h.position, h.key, h.id) as nth,
                     -- tous les blocs trouvés du nœud, avant la coupe à trois : le service dit ce qu'il ne montre pas
                     (count(*) over (partition by h.node_id))::integer as total
                from block_hits h join cand c on c.id = h.node_id) k
       where k.nth <= 3
    ),
    top as (
      select * from hits h
       order by h.rank desc, h.path, h.pos nulls first, h.block_key nulls first, h.block_id
       limit v_limit
    )
    select t.node_id, t.path, t.title, t.summary, t.kind, t.match, t.block_id, t.block_type,
           t.block_key, col.name,
           left(case
                  when t.match = 'title' then ts_headline('platform.fr'::regconfig, t.title, v_pass_or, v_short)
                  when t.match = 'summary' then ts_headline('platform.fr'::regconfig, t.summary, v_pass_or, v_short)
                  when t.block_type = 'row' then
                    coalesce(col.name || ': ' || ts_headline('platform.fr'::regconfig, col.value, v_pass_or, v_short),
                             t.block_key)
                  else ext.snippet
                end, 300),
           t.rank, t.block_total
      from top t
      left join lateral (
        -- ligne : la première colonne déclarée (nodes.meta) dont la valeur contient un terme
        select c.value ->> 'name' as name, t.block_data ->> (c.value ->> 'name') as value
          from jsonb_array_elements(case when jsonb_typeof(t.meta -> 'columns') = 'array'
                                         then t.meta -> 'columns' else '[]'::jsonb end)
               with ordinality c
         where t.block_type = 'row'
           and to_tsvector('platform.fr'::regconfig,
                           platform.norm_words(t.block_data ->> (c.value ->> 'name'))) @@ v_pass_or
         order by c.ordinality
         limit 1) col on true
      left join lateral (
        -- autre bloc : un fragment, que PostgreSQL ne finit jamais sur un nombre ni sur un mot court ;
        -- prolongé jusqu'à la fin du bloc quand il n'en reste que huit mots au plus (fiche D43 B,
        -- HN-E01S13-7), si le fragment, marques retirées, se retrouve dans le texte du bloc. Les mots
        -- (suites de caractères sans espace) ne se comptent que jusqu'au neuvième : l'expression, ancrée
        -- au début du reste, cesse de lire au premier caractère d'un neuvième mot.
        select f.fragment
               || case when f.at > 0 and f.rest ~ '^\s*(?:\S+\s+){0,7}\S+\s*$'
                       then ts_headline('platform.fr'::regconfig, f.rest, v_pass_or, v_short) else '' end as snippet
          from (select h.fragment, strpos(h.src, h.plain) as at,
                       substr(h.src, strpos(h.src, h.plain) + char_length(h.plain)) as rest
                  from (select s.src, s.fragment, replace(s.fragment, '**', '') as plain
                          from (select b.src, ts_headline('platform.fr'::regconfig, b.src, v_pass_or, v_long) as fragment
                                  from (select platform.block_search_text(t.block_type, t.block_text, t.block_data,
                                                                          null) as src) b) s) h) f
         where t.match = 'block' and t.block_type <> 'row') ext on true
     order by t.rank desc, t.path, t.pos nulls first, t.block_key nulls first, t.block_id;
    exit when found;
  end loop;
  perform pg_catalog.set_config('pg_trgm.similarity_threshold', v_similarity, true);
end;
$_$;

REVOKE ALL ON FUNCTION platform.search_content(p_org uuid, p_query text, p_kinds text[], p_limit integer) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet) — recréer les trois fonctions telles que les écrivent 20260930100000
-- (`lexicon_fix`, `route_candidates`, par `create or replace`, privilèges gardés) et 20261001150000 (`search_content`),
-- dans une session qui a d'abord chargé la bibliothèque de `pg_trgm` (`do $$ begin perform extensions.similarity('a',
-- 'a'); end $$`), sans quoi un rôle non superutilisateur ne pose pas leurs clauses `set`.

-- ====================================================================================================
-- Partie 11 sur 12 : écrite en 20261217062640_platform_sieges_lus_sans_personne.sql.
-- ====================================================================================================

-- Le décompte des sièges et la file des identifiants libérés, pour le serveur de l'hôte sans personne connectée
-- (connecteurs et comptes, § Sièges désignés) : une tâche planifiée ou un webhook de paiement facture les sièges d'une
-- organisation (`hostSeatsUsage`), puis supprime chez le tiers les identifiants qu'aucun compte n'utilise plus et les
-- sort de la file (`pendingHostedReleases`, `settleHostedRelease`). Sans personne, la RLS ne montre au rôle du serveur
-- aucune ligne de `connector_seats` ni d'`accounts`, et rien ne lui accorde la suppression dans `hosted_releases` : les
-- trois passent par des fonctions accordées au rôle du serveur seul, en session sans personne (`withRunnerSession` ; une
-- transaction qui porte une personne lève 42501, comme `preview_host_seats`).
-- 1. `host_seats_usage(organisation, connecteur)`, en lecture (`stable`) : les personnes désignées (`used`) et les comptes
--    du connecteur branchés dans l'organisation (`linked` : actifs et reliés chez le tiers), comptés comme
--    `orgLimitsView` (`hostSeatCounts`, `billableAccount`). Une organisation inconnue lève P0002.
-- 2. `pending_hosted_releases(connecteur)`, en lecture (`stable`) : les identifiants en attente dans `hosted_releases`
--    qu'aucun compte en usage de ce connecteur ne porte, dans aucune organisation (`hosted_ids_released`), rangés par date
--    de mise en attente puis identifiant. Un identifiant resté en file mais de nouveau en usage (un compte désactivé
--    puis réactivé, `enableAccount`) n'y paraît pas : l'hôte ne le supprime pas chez le tiers. Aucun verrou : un
--    instantané.
-- 3. `settle_hosted_release(connecteur, identifiant)`, appelée par l'hôte après la suppression chez le tiers : sous le
--    verrou de l'identifiant (7601, `connecteur/identifiant`, celui de `link_hosted_account` et de
--    `queue_hosted_releases`), l'identifiant sort de la file s'il est toujours libéré ; rend vrai s'il en est sorti, faux
--    s'il n'y était plus (relié de nouveau, déjà soldé) ou s'il sert de nouveau (la ligne reste alors en file, cachée par
--    le point 2 tant qu'il sert).
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue sur `hostSeatsUsage`, `pendingHostedReleases` et
-- `settleHostedRelease` seuls.

CREATE FUNCTION platform.host_seats_usage(p_org uuid, p_connector text) RETURNS TABLE(used integer, linked integer)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- La session du serveur sans personne seule (`withRunnerSession`), comme `preview_host_seats` : `platform_server` sert
  -- aussi aux transactions faites au nom d'une personne, qui lisent le décompte par `orgLimitsView`.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if not exists (select 1 from platform.orgs o where o.id = p_org) then
    raise exception 'organisation not found' using errcode = 'P0002';
  end if;
  return query
    select (select count(*)::integer from platform.connector_seats s where s.org_id = p_org and s.connector = p_connector),
           (select count(*)::integer from platform.accounts a
             where a.org_id = p_org and a.connector = p_connector and a.status = 'active' and a.linked_id is not null);
end
$$;

REVOKE ALL ON FUNCTION platform.host_seats_usage(p_org uuid, p_connector text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.host_seats_usage(p_org uuid, p_connector text) TO platform_server;

CREATE FUNCTION platform.pending_hosted_releases(p_connector text) RETURNS TABLE(linked_id text, reason text, queued_at timestamp with time zone)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    with released as (
      select r.id from platform.hosted_ids_released(
        p_connector, array(select h.linked_id from platform.hosted_releases h where h.connector = p_connector)) as r(id)
    )
    select h.linked_id, h.reason, h.queued_at from platform.hosted_releases h
      join released on released.id = h.linked_id
     where h.connector = p_connector
     order by h.queued_at, h.linked_id;
end
$$;

REVOKE ALL ON FUNCTION platform.pending_hosted_releases(p_connector text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.pending_hosted_releases(p_connector text) TO platform_server;

CREATE FUNCTION platform.settle_hosted_release(p_connector text, p_linked_id text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  -- Le verrou de `link_hosted_account` : une liaison concurrente du même identifiant finit avant (elle l'a sorti de la
  -- file, rien à solder) ou attend après.
  perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(p_connector || '/' || p_linked_id));
  delete from platform.hosted_releases h
   where h.connector = p_connector and h.linked_id = p_linked_id
     and h.linked_id in (select r.id from platform.hosted_ids_released(p_connector, array[p_linked_id]) as r(id));
  return found;
end
$$;

REVOKE ALL ON FUNCTION platform.settle_hosted_release(p_connector text, p_linked_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_hosted_release(p_connector text, p_linked_id text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne les appelle pas)
--   drop function platform.host_seats_usage(uuid, text) ; drop function platform.pending_hosted_releases(text) ;
--   drop function platform.settle_hosted_release(text, text).

-- ====================================================================================================
-- Partie 12 sur 12 : écrite en 20261217065217_platform_organisation_designee_par_l_hote.sql.
-- ====================================================================================================

-- L'organisation désignée par l'hôte (identité et connexion, § Organisation et appartenance) : un hôte qui sert plusieurs
-- organisations sur une même adresse désigne celle d'une requête par son id, jamais par une adresse, et donne
-- lui-même l'origine des liens. Additif : une fonction de lecture par id, sur le modèle d'`org_by_host`, et le retour
-- commun des consentements qui admet une origine commune. Aucune table, colonne, policy ni index. Un seul bloc ROLLBACK
-- en fin de fichier.

-- 1. L'organisation d'un id, pour les portes qui la lisent avant toute appartenance : l'entrée sans invitation, le
--    refus `not_member` qui la nomme, les liens publics et le dépôt par lien, servis sans session. Les mêmes colonnes
--    qu'`org_by_host`, aucune donnée d'une personne ; exécutable par `anon` et `authenticated`, comme elle. Un id
--    inconnu ou nul : aucune ligne.
CREATE FUNCTION platform.org_by_id(p_id uuid) RETURNS TABLE(id uuid, slug text, name text, prefix text, brand jsonb, domains text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select o.id, o.slug, o.name, o.prefix, o.brand, o.settings ->> 'domains'
    from platform.orgs o
   where o.id = p_id
$$;

REVOKE ALL ON FUNCTION platform.org_by_id(p_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.org_by_id(p_id uuid) TO anon;
GRANT EXECUTE ON FUNCTION platform.org_by_id(p_id uuid) TO authenticated;

-- 2. Le retour commun d'un consentement rend aussi l'origine retenue quand son hôte n'est l'adresse d'aucune
--    organisation : l'origine commune que l'hôte donne pour une organisation sans adresse propre. Elle n'est écrite que
--    par `platform_server` (le paquet, d'après l'adresse qui a désigné l'organisation ou les liens que l'hôte donne),
--    au format de `connector_consents_origin_check`. Une origine dont l'hôte est l'adresse d'une autre organisation que
--    celle de la demande reste refusée : un consentement ne repart jamais vers une autre organisation. Même signature,
--    mêmes privilèges, redits.
CREATE OR REPLACE FUNCTION platform.connector_consent_origin(p_state_hash text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  select c.origin
    from platform.connector_consents c
   where c.state_hash = p_state_hash
     and c.expires_at > now()
     and not exists (
       select 1
         from platform.org_domains d
        where d.host = substring(c.origin from '^https?://([a-z0-9.-]+)(?::[0-9]{1,5})?$')
          and d.org_id <> c.org_id)
$_$;

REVOKE ALL ON FUNCTION platform.connector_consent_origin(p_state_hash text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.connector_consent_origin(p_state_hash text) TO anon;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.connector_consent_origin(p_state_hash text) : le corps de
--     20261210073911_platform_retour_commun_du_consentement.sql ;
--   drop function platform.org_by_id(uuid).
