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
