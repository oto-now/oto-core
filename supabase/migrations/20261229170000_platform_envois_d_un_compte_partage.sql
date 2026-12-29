-- Les plafonds d'envoi d'un compte hébergé que d'autres personnes utilisent (`docs/conception/connecteurs-et-comptes.md`
-- § Plafonds d'envoi), sur la table `connector_sends` (20261229135500, 20261229143000).
-- 1. `holder_user_id` : la personne qui tient le compte à l'envoi ; `user_id` reste celle qui envoie. Vide sur une ligne
--    écrite sans elle : l'expéditeur tenait alors le compte, `coalesce(holder_user_id, user_id)` le lit ainsi.
-- 2. `user_id` peut se vider : l'envoi d'une personne oubliée depuis le compte d'une autre compte encore vingt-quatre heures.
-- 3. `reserve_send`, une forme de plus : `p_shared` admet, en plus de la personne qui tient le compte, celle à qui il est
--    partagé au niveau qu'exige une fonction sensible (`account_level_of`, 3), relu ici. Sans lui, la forme d'origine
--    n'admet que la personne qui tient le compte. Comptent : tous les envois du compte du tiers, quels qu'en soient
--    l'expéditeur et l'organisation, et ceux partis des comptes de la même personne qui ne sont plus en service.
--    Deux verrous, toujours dans cet ordre : 8101, la personne qui tient le compte ; 8102, le compte du tiers.
-- 4. `purge_connector_sends` : une ligne sans expéditeur part dès que les plafonds ne la lisent plus.
-- 5. `forget_user`, re-versionnée à signature identique (corps de 20261229135500) : les envois partis des comptes de la
--    personne s'effacent ; ceux qu'elle a faits depuis le compte d'une autre restent sans elle, le temps des plafonds.
--
-- Additif : une colonne nulle, une contrainte levée, un index, aucune ligne réécrite. S'applique avant le code qui passe
-- `p_shared` ; le paquet d'avant marche avec, sous la forme d'origine de `reserve_send`.
ALTER TABLE platform.connector_sends ADD COLUMN holder_user_id uuid;
ALTER TABLE platform.connector_sends ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE platform.connector_sends ADD CONSTRAINT connector_sends_person_check CHECK (((user_id IS NOT NULL) OR (holder_user_id IS NOT NULL)));

COMMENT ON COLUMN platform.connector_sends.user_id IS 'Qui a envoyé ; vide quand cette personne est oubliée et que le compte est celui d''une autre.';
COMMENT ON COLUMN platform.connector_sends.holder_user_id IS 'Qui tenait le compte à l''envoi ; vide sur une ligne d''avant cette colonne, où c''est l''expéditeur.';

CREATE INDEX idx_connector_sends_connector_holder ON platform.connector_sends USING btree (connector, COALESCE(holder_user_id, user_id), reserved_at DESC);

CREATE FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer, p_shared boolean) RETURNS TABLE(refusal text, retry_at timestamp with time zone)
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
  -- Le compte du tiers et sa personne ne changent plus jusqu'à la fin : ce sont eux que les verrous nomment.
  if p_id is not null then
    perform 1 from platform.accounts a where a.id = p_account for share;
  end if;
  select a.* into v_account from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.linked_id is not null and a.status <> 'disabled';
  if not found then
    raise exception 'account not reachable' using errcode = '42501';
  end if;
  if p_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(8101, pg_catalog.hashtext(v_account.connector || '/' || v_account.owner_user_id::text));
    perform pg_catalog.pg_advisory_xact_lock(8102, pg_catalog.hashtext(v_account.connector || '/' || v_account.linked_id));
  end if;
  -- Le droit après l'attente : un partage retiré entre-temps ne sert plus, ni le compte d'une personne partie.
  if (v_account.owner_user_id is distinct from v_user and not p_shared)
     or not platform.uses_account(p_account) or platform.account_level_of(v_user, p_account) < 3 then
    raise exception 'account not reachable' using errcode = '42501';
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
         or (coalesce(s.holder_user_id, s.user_id) = v_account.owner_user_id and not exists (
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
    -- Sans intervalle, rien à attendre : une issue inscrite à l'instant même daterait d'après `v_now`.
    select 'interval', (select max(greatest(c.reserved_at, c.settled_at)) from counted c) + p_interval_ms * interval '1 millisecond'
     where p_interval_ms > 0
  )
  -- Plusieurs plafonds atteints : le dernier à se rouvrir, dont l'heure est la vraie heure de reprise.
  select w.wall, w.until into v_refusal, v_retry from walls w where w.until > v_now order by w.until desc limit 1;
  if v_refusal is not null then
    return query select v_refusal, v_retry;
    return;
  end if;
  if p_id is not null then
    insert into platform.connector_sends (id, org_id, user_id, holder_user_id, account_id, connector, linked_id, function, kind, target_digest, reserved_at)
    values (p_id, v_account.org_id, v_user, v_account.owner_user_id, v_account.id, v_account.connector, v_account.linked_id, p_function, p_kind, p_targets[1], v_now);
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer, p_shared boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer, p_shared boolean) TO platform_server;

CREATE OR REPLACE FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer) RETURNS TABLE(refusal text, retry_at timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select * from platform.reserve_send(p_id, p_account, p_function, p_kind, p_targets, p_interval_ms, p_after_link_ms, p_per_day, p_per_target, false)
$$;

CREATE OR REPLACE FUNCTION platform.purge_connector_sends() RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_purged bigint;
begin
  delete from platform.connector_sends s
   where s.reserved_at < pg_catalog.now() - interval '90 days' or (s.user_id is null and s.reserved_at < pg_catalog.now() - interval '24 hours');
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
  -- les envois partis de ses comptes hébergés, quel qu'en soit l'expéditeur ; et les siens depuis le compte d'un autre : ceux
  -- que les plafonds de ce compte lisent encore (vingt-quatre heures) restent sans elle, sans destinataire ni message
  delete from platform.connector_sends where coalesce(holder_user_id, user_id) = p_user or (user_id = p_user and reserved_at <= pg_catalog.now() - interval '24 hours');
  update platform.connector_sends set user_id = null, target_ciphertext = null, message_ciphertext = null where user_id = p_user;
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

-- ROLLBACK: (jamais exécuté depuis le paquet ; les envois d'un compte partagé ne se comptent plus à sa personne)
--   forget_user, reserve_send à neuf arguments : reprendre leurs corps de 20261229135500 ; purge_connector_sends, celui de
--   20261229143000 ;
--   drop function platform.reserve_send(uuid, uuid, text, text, text[], bigint, bigint, integer, integer, boolean) ;
--   delete from platform.connector_sends where user_id is null ;
--   drop index platform.idx_connector_sends_connector_holder ;
--   alter table platform.connector_sends drop constraint connector_sends_person_check, drop column holder_user_id,
--     alter column user_id set not null.
