-- Migration : platform_revocation_du_client
-- Description : une révocation faite par le client tient (`docs/conception/acces-de-l-equipe-plateforme.md` § Une révocation
-- du client tient). Un accès de l'équipe plateforme fermé par quelqu'un du client bloque toute ouverture dans cette
-- organisation, pour toute l'équipe, jusqu'à ce qu'un administrateur du client l'autorise de nouveau. Retirer ou rétrograder
-- une personne ferme ses accès en cours, et bloque de même si elle est ou a été de l'équipe, accès en cours ou non.
-- Additive au sens de FR-INST-04 : une table et des fonctions neuves. Le paquet précédent continue de servir ; pendant un
-- blocage, l'ouverture d'un accès et l'invitation d'un premier administrateur y sont refusées (42501).
-- Portable : Supabase comme Postgres nu.
SET LOCAL lock_timeout = '5s';

-- 1. Le blocage : une ligne par décision du client, gardée après sa levée. Un seul en cours par organisation.
CREATE TABLE platform.platform_access_blocks (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES platform.orgs(id) ON DELETE CASCADE,
    blocked_at timestamp with time zone DEFAULT now() NOT NULL,
    blocked_by uuid,
    origin text NOT NULL,
    lifted_at timestamp with time zone,
    lifted_by uuid,
    lifted_request text,
    -- `access` : un accès fermé ; `seat` : une place de l'équipe retirée ou rétrogradée ; `history` : repris par cette migration.
    CONSTRAINT platform_access_blocks_origin_check CHECK ((origin = ANY (ARRAY['access'::text, 'seat'::text, 'history'::text]))),
    CONSTRAINT platform_access_blocks_request_check CHECK (((lifted_request IS NULL) OR (char_length(lifted_request) <= 500)))
);
CREATE UNIQUE INDEX uq_platform_access_blocks_open ON platform.platform_access_blocks USING btree (org_id) WHERE (lifted_at IS NULL);
CREATE INDEX idx_platform_access_blocks_org_id ON platform.platform_access_blocks USING btree (org_id);
ALTER TABLE platform.platform_access_blocks ENABLE ROW LEVEL SECURITY;
CREATE POLICY platform_access_blocks_select_staff_admin ON platform.platform_access_blocks FOR SELECT TO authenticated USING ((platform.is_staff() OR platform.is_org_admin(org_id)));
REVOKE ALL ON TABLE platform.platform_access_blocks FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.platform_access_blocks TO authenticated;

CREATE FUNCTION platform.platform_access_blocked(p_org uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.platform_access_blocks b where b.org_id = p_org and b.lifted_at is null)
$$;
REVOKE ALL ON FUNCTION platform.platform_access_blocked(p_org uuid) FROM PUBLIC;

-- Qui bloque : un auteur connu, étranger à l'équipe, présente ou passée. Sans auteur (outillage, suppression), rien. Jamais
-- dans une organisation de l'équipe, ni dans une organisation qui part. Une décision prise pendant un blocage repris par la
-- migration le remplace : ce blocage-là peut être rejugé, pas elle.
CREATE FUNCTION platform.block_platform_access(p_org uuid, p_by uuid, p_origin text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if p_by is null or platform.was_or_is_staff(p_by) or platform.is_platform_org(p_org) then
    return;
  end if;
  insert into platform.platform_access_blocks as b (org_id, blocked_by, origin)
    select o.id, p_by, p_origin from platform.orgs o where o.id = p_org
    on conflict (org_id) where (lifted_at is null)
    do update set blocked_at = excluded.blocked_at, blocked_by = excluded.blocked_by, origin = excluded.origin where b.origin = 'history';
end;
$$;
REVOKE ALL ON FUNCTION platform.block_platform_access(p_org uuid, p_by uuid, p_origin text) FROM PUBLIC;

-- 2. La fermeture et l'ouverture d'un accès prennent le même verrou, par organisation : une ouverture en cours attend la
--    révocation et voit son blocage. Jugé à l'ajout de la ligne : `open_platform_access`, l'insertion directe du paquet
--    précédent et l'outillage y passent tous. Une ligne ajoutée déjà close (un import) n'ouvre rien.
CREATE FUNCTION platform.platform_grants_block() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'UPDATE' then
    if old.revoked_at is null and new.revoked_at is not null then
      perform pg_catalog.pg_advisory_xact_lock(8001, pg_catalog.hashtext(new.org_id::text));
    end if;
    return new;
  end if;
  if new.revoked_at is not null then
    return new;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(8001, pg_catalog.hashtext(new.org_id::text));
  if platform.platform_access_blocked(new.org_id) then
    raise exception 'access_blocked: an administrator of this organisation ended an access of the platform team and has not allowed a new one' using errcode = '42501';
  end if;
  return new;
end;
$$;
REVOKE ALL ON FUNCTION platform.platform_grants_block() FROM PUBLIC;
CREATE TRIGGER platform_grants_block BEFORE INSERT OR UPDATE ON platform.platform_grants FOR EACH ROW EXECUTE FUNCTION platform.platform_grants_block();

CREATE FUNCTION platform.platform_grants_closed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform platform.block_platform_access(new.org_id, new.revoked_by, 'access');
  return null;
end;
$$;
REVOKE ALL ON FUNCTION platform.platform_grants_closed() FROM PUBLIC;
CREATE TRIGGER platform_grants_closed AFTER UPDATE ON platform.platform_grants FOR EACH ROW WHEN ((old.revoked_at IS NULL) AND (new.revoked_at IS NOT NULL)) EXECUTE FUNCTION platform.platform_grants_closed();

-- 3. Retirer une personne, ou lui retirer le rôle `admin`, ferme ses accès en cours dans l'organisation, au nom de qui agit :
--    un accès rend les droits d'administrateur. D'une personne de l'équipe, présente ou passée, ce geste bloque aussi sans
--    accès en cours : un collègue qui garde une place lui en rouvrirait un aussitôt. Même verrou que l'ouverture.
CREATE FUNCTION platform.members_close_accesses() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_staff boolean := platform.was_or_is_staff(old.user_id);
begin
  if tg_op = 'DELETE' or new.user_id is distinct from old.user_id or new.org_id is distinct from old.org_id
     or (old.role = 'admin' and new.role is distinct from 'admin') then
    if v_staff then
      perform pg_catalog.pg_advisory_xact_lock(8001, pg_catalog.hashtext(old.org_id::text));
    end if;
    update platform.platform_grants g set revoked_at = now(), revoked_by = (select auth.uid())
     where g.org_id = old.org_id and g.user_id = old.user_id and g.revoked_at is null
       and (g.expires_at is null or g.expires_at > now());
    if v_staff then
      perform platform.block_platform_access(old.org_id, (select auth.uid()), 'seat');
    end if;
  end if;
  return null;
end;
$$;
REVOKE ALL ON FUNCTION platform.members_close_accesses() FROM PUBLIC;
CREATE TRIGGER members_close_accesses AFTER DELETE OR UPDATE ON platform.members FOR EACH ROW EXECUTE FUNCTION platform.members_close_accesses();

-- 4. L'administrateur du client autorise de nouveau l'équipe plateforme : rien ne s'ouvre, une ouverture redevient possible.
--    Refusé à toute personne de l'équipe, présente ou passée, même administratrice de l'organisation.
CREATE FUNCTION platform.allow_platform_access(p_org uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_caller uuid := (select auth.uid());
begin
  if v_caller is null or platform.was_or_is_staff(v_caller) or not platform.is_org_admin(p_org) then
    raise exception 'allow_platform_access is reserved to an administrator of the organisation who is not of the platform team' using errcode = '42501';
  end if;
  update platform.platform_access_blocks b set lifted_at = now(), lifted_by = v_caller where b.org_id = p_org and b.lifted_at is null;
  return found;
end;
$$;
REVOKE ALL ON FUNCTION platform.allow_platform_access(p_org uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.allow_platform_access(p_org uuid) TO authenticated;

-- 5. Pendant un blocage, l'équipe plateforme n'invite ni ne promeut plus le premier administrateur : il lèverait le blocage
--    pour elle. Le reste de la fonction ne change pas.
CREATE OR REPLACE FUNCTION platform.staff_invite_refused(p_org uuid, p_email text, p_role text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.is_staff() and not platform.is_platform_org(p_org)
     and (p_role is distinct from 'admin'
          or platform.platform_access_blocked(p_org)
          or exists (select 1 from platform.members m
                      where m.org_id = p_org and m.role = 'admin' and not platform.was_or_is_staff(m.user_id))
          or exists (select 1 from platform.invitations i
                      where i.org_id = p_org and i.role = 'admin' and i.email is distinct from lower(btrim(p_email))
                        and i.accepted_at is null and i.declined_at is null and i.revoked_at is null
                        and (i.expires_at is null or i.expires_at > now())))
$$;
REVOKE ALL ON FUNCTION platform.staff_invite_refused(p_org uuid, p_email text, p_role text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_invite_refused(p_org uuid, p_email text, p_role text) TO authenticated;

-- 6. Les révocations du client d'avant cette migration, sauf où un accès a été ouvert depuis.
INSERT INTO platform.platform_access_blocks (org_id, blocked_at, blocked_by, origin)
  SELECT DISTINCT ON (g.org_id) g.org_id, g.revoked_at, g.revoked_by, 'history' FROM platform.platform_grants g
   WHERE g.revoked_at IS NOT NULL AND g.revoked_by IS NOT NULL AND NOT platform.was_or_is_staff(g.revoked_by) AND NOT platform.is_platform_org(g.org_id)
     AND NOT EXISTS (SELECT 1 FROM platform.platform_grants l WHERE l.org_id = g.org_id AND l.granted_at > g.revoked_at)
   ORDER BY g.org_id, g.revoked_at DESC
ON CONFLICT DO NOTHING;

-- Oublier une personne l'efface aussi des blocages. Le reste de la fonction ne change pas.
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
  -- et de la trace gardée après un compte supprimé ; la personne qui le tenait y reste, comme dans son accord
  update platform.account_share_proofs set actor_user_id = null where actor_user_id = p_user;
  update platform.account_share_proofs set subject_id = null where subject_kind = 'user' and subject_id = p_user;
  -- ses sièges désignés sur un connecteur (sièges des connecteurs), partis déjà avec ses lignes `members` ; qui a désigné
  -- une personne s'efface
  delete from platform.connector_seats where user_id = p_user;
  update platform.connector_seats set assigned_by = null where assigned_by = p_user;
  -- le grand livre de la clé de l'hôte : les quantités restent, sans la personne
  update platform.usage_ledger set user_id = null where user_id = p_user;
  -- qui a ajouté un compte de connecteur : le compte reste, sans elle
  update platform.accounts set created_by = null where created_by = p_user;
  -- ses autorisations à révoquer (application OAuth d'une organisation) : la commande d'oubli les révoque avant
  delete from platform.pending_revocations where user_id = p_user;
  -- qui a fermé la porte à l'équipe plateforme, ou l'a rouverte : la décision reste, sans la personne
  update platform.platform_access_blocks set blocked_by = null where blocked_by = p_user;
  update platform.platform_access_blocks set lifted_by = null where lifted_by = p_user;
end;
$$;
REVOKE ALL ON FUNCTION platform.forget_user(uuid) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop trigger members_close_accesses on platform.members ; drop trigger platform_grants_closed on platform.platform_grants ;
--   drop trigger platform_grants_block on platform.platform_grants ; drop function des trois, allow_platform_access(uuid) et block_platform_access(uuid, uuid, text) ;
--   staff_invite_refused : celle de 20261229101500_v3_6_0.sql ; forget_user : celle de 20261231090000_platform_application_oauth_d_une_organisation.sql ;
--   drop function platform.platform_access_blocked(uuid) ; drop table platform.platform_access_blocks (les décisions des
--   clients partent avec elle : les relever avant).
