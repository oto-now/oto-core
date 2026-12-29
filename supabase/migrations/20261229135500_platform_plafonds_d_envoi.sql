-- Les plafonds d'envoi d'un compte hébergé (`docs/conception/connecteurs-et-comptes.md` § Plafonds d'envoi ; proposé).
-- 1. `connector_sends` : une ligne par envoi d'une fonction qui déclare `send`, réservée avant l'appel au tiers. Elle naît
--    `uncertain` et y reste si le serveur tombe : seule une réponse lue la dit `sent` ou `refused`. Un envoi `refused` rend
--    sa place, les deux autres comptent. Ni texte ni destinataire en clair : `target_digest`, une empreinte à clé.
-- 2. `reserve_send` : juge les plafonds que le serveur lui passe (la déclaration du connecteur et l'hôte les fixent), puis
--    réserve. Un verrou consultatif, par personne et connecteur : deux envois simultanés se suivent. Sans
--    `p_id`, elle juge sans réserver. Comptent sur vingt-quatre heures glissantes : les envois du même compte du tiers,
--    quelle que soit l'organisation, et ceux de la même personne depuis un compte du même connecteur qui n'est plus en
--    service : débrancher, supprimer ou remplacer le compte ne remet rien à zéro.
-- 3. `settle_send` : l'issue, une seule fois.
-- 4. `purge_connector_sends` : deux jours, au-delà des vingt-quatre heures que lisent les plafonds. Appelée par
--    `oto-platform journal purge`.
-- 5. `forget_user`, re-versionnée à signature identique (corps de 20261229101500) : les envois de la personne partent avec
--    elle ; ceux d'une organisation, par la clé.
--
-- Additif : une table, aucune ligne réécrite. S'applique avant le code qui y écrit ; le paquet d'avant marche avec.
CREATE TABLE platform.connector_sends (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    connector text NOT NULL,
    linked_id text NOT NULL,
    function text NOT NULL,
    kind text NOT NULL,
    target_digest text NOT NULL,
    state text DEFAULT 'uncertain'::text NOT NULL,
    reserved_at timestamp with time zone NOT NULL,
    settled_at timestamp with time zone,
    CONSTRAINT connector_sends_state_check CHECK ((state = ANY (ARRAY['uncertain'::text, 'sent'::text, 'refused'::text]))),
    CONSTRAINT connector_sends_settled_check CHECK (((state = 'uncertain'::text) OR (settled_at IS NOT NULL)))
);

COMMENT ON TABLE platform.connector_sends IS 'Une ligne par envoi depuis un compte hébergé, réservée avant l''appel au tiers ; l''API ne la rend qu''à la personne qui tient le compte. Jamais le texte. Écrite par reserve_send et settle_send seules.';

ALTER TABLE ONLY platform.connector_sends
    ADD CONSTRAINT connector_sends_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform.connector_sends
    ADD CONSTRAINT connector_sends_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

CREATE INDEX idx_connector_sends_org_id_user_id ON platform.connector_sends USING btree (org_id, user_id, connector, reserved_at DESC);

CREATE INDEX idx_connector_sends_connector_user_id ON platform.connector_sends USING btree (connector, user_id, reserved_at DESC);

CREATE INDEX idx_connector_sends_connector_linked_id ON platform.connector_sends USING btree (connector, linked_id, reserved_at DESC);

CREATE INDEX idx_connector_sends_reserved_at ON platform.connector_sends USING btree (reserved_at);

ALTER TABLE platform.connector_sends ENABLE ROW LEVEL SECURITY;

-- Une session ne lit que les envois de sa personne, dans une organisation dont elle est membre ; ni administrateur, ni équipe. L'identifiant chez le tiers
-- et l'empreinte du destinataire ne se lisent sous aucune session.
DROP POLICY IF EXISTS connector_sends_select_own ON platform.connector_sends;
CREATE POLICY connector_sends_select_own ON platform.connector_sends FOR SELECT TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

REVOKE ALL ON TABLE platform.connector_sends FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT(id,org_id,user_id,account_id,connector,function,kind,state,reserved_at,settled_at) ON TABLE platform.connector_sends TO authenticated;

CREATE FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer) RETURNS TABLE(refusal text, retry_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_account platform.accounts%rowtype;
  v_now timestamptz;
  v_refusal text;
  v_retry timestamptz;
begin
  -- Le compte de l'appelant, branché et en service : l'envoi se compte à la personne qui le tient, elle seule envoie.
  select a.* into v_account from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.owner_user_id = v_user and a.linked_id is not null
     and a.status <> 'disabled' and a.org_id in (select platform.member_orgs());
  if not found then
    raise exception 'account not reachable' using errcode = '42501';
  end if;
  -- Un compte du tiers n'a qu'une personne (`link_hosted_account`) : le verrou de la personne couvre ses deux décomptes.
  if p_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(8101, pg_catalog.hashtext(v_account.connector || '/' || v_user::text));
  end if;
  -- L'heure après le verrou, pas celle du début de la transaction : l'envoi attendu est déjà inscrit.
  v_now := pg_catalog.clock_timestamp();
  if p_per_day = 0 then
    return query select 'closed'::text, null::timestamptz;
    return;
  end if;
  with counted as materialized (
    select s.kind, s.target_digest, s.reserved_at, s.settled_at
      from platform.connector_sends s
     where s.connector = v_account.connector and s.state <> 'refused' and s.reserved_at > v_now - interval '24 hours'
       and (s.linked_id = v_account.linked_id
         or (s.user_id = v_user and not exists (
               select 1 from platform.accounts a
                where a.connector = s.connector and a.linked_id = s.linked_id and a.status <> 'disabled')))
  ), walls as (
    select 'after_link'::text as wall, coalesce(v_account.linked_at, v_account.created_at) + p_after_link_ms * interval '1 millisecond' as until
    union all
    select 'per_day', (select c.reserved_at from counted c where c.kind = p_kind order by c.reserved_at desc offset p_per_day - 1 limit 1) + interval '24 hours'
    union all
    select 'per_target', (select c.reserved_at from counted c where c.kind = p_kind and c.target_digest = any (p_targets)
                           order by c.reserved_at desc offset coalesce(p_per_target, 1) - 1 limit 1) + interval '24 hours'
     where p_per_target is not null
    union all
    select 'interval', (select max(greatest(c.reserved_at, c.settled_at)) from counted c) + p_interval_ms * interval '1 millisecond'
  )
  -- Plusieurs plafonds atteints : le dernier à se rouvrir, dont l'heure est la vraie heure de reprise.
  select w.wall, w.until into v_refusal, v_retry from walls w where w.until > v_now order by w.until desc limit 1;
  if v_refusal is not null then
    return query select v_refusal, v_retry;
    return;
  end if;
  if p_id is not null then
    insert into platform.connector_sends (id, org_id, user_id, account_id, connector, linked_id, function, kind, target_digest, reserved_at)
    values (p_id, v_account.org_id, v_user, v_account.id, v_account.connector, v_account.linked_id, p_function, p_kind, p_targets[1], v_now);
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer) TO platform_server;

CREATE FUNCTION platform.settle_send(p_id uuid, p_state text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.connector_sends s set state = p_state, settled_at = pg_catalog.clock_timestamp()
   where s.id = p_id and s.user_id = (select auth.uid()) and s.settled_at is null;
  return found;
end
$$;

REVOKE ALL ON FUNCTION platform.settle_send(p_id uuid, p_state text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_send(p_id uuid, p_state text) TO platform_server;

CREATE FUNCTION platform.purge_connector_sends() RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_purged bigint;
begin
  delete from platform.connector_sends s where s.reserved_at < pg_catalog.now() - interval '2 days';
  get diagnostics v_purged = row_count;
  return v_purged;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_connector_sends() FROM PUBLIC, anon, authenticated;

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
  -- ses envois depuis un compte hébergé (plafonds d'envoi)
  delete from platform.connector_sends where user_id = p_user;
  delete from platform.ctx where user_id = p_user;
  delete from platform.platform_grants where user_id = p_user;
  delete from platform.platform_staff where user_id = p_user;
  -- la trace de son passage dans l'équipe plateforme, que le déclencheur vient d'écrire
  delete from platform.former_platform_staff where user_id = p_user;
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

-- ROLLBACK: (jamais exécuté depuis le paquet ; les plafonds repartent de zéro)
--   forget_user : reprendre son corps de 20261229101500 ;
--   drop function platform.purge_connector_sends() ; drop function platform.settle_send(uuid, text) ;
--   drop function platform.reserve_send(uuid, uuid, text, text, text[], bigint, bigint, integer, integer) ;
--   drop table platform.connector_sends.
