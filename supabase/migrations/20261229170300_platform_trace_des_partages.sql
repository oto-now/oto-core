-- La trace des partages d'un compte branché sous un accord (`docs/conception/connecteurs-et-comptes.md` § Trace des
-- partages ; proposé), gardée après la suppression du compte, aussi longtemps que cet accord (20261229135000).
-- 1. `account_share_proofs` : les lignes du journal des partages (`account_share_events`) d'un compte personnel supprimé,
--    et le retrait des partages qui restaient. Aucune clé : ni la personne, ni l'organisation, ni le compte ne l'emporte.
-- 2. `accounts_keep_shares`, avant la suppression d'un compte : copie ces lignes si la personne du compte a encore un
--    accord pour ce connecteur dans cette organisation ; sinon rien, le journal part avec le compte comme avant.
-- 3. `purge_terms_agreements`, re-versionnée à signature identique (corps de 20261229135000) : la trace part avec le
--    dernier de ces accords.
-- 4. `forget_user`, re-versionnée à signature identique (corps de 20261229170000) : la personne oubliée n'y reste ni comme
--    bénéficiaire ni comme auteur ; le geste, le niveau et la date restent.
--
-- Lecture : aucune session ; `oto-platform agreements read`, sur la connexion d'administration, avec l'accord.
--
-- Additif : une table, un déclencheur, aucune ligne réécrite. S'applique avant le code qui la lit ; le paquet d'avant
-- marche avec, sauf `org export`, qui refuse une table inconnue jusqu'à sa mise à jour.
CREATE TABLE platform.account_share_proofs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    connector text NOT NULL,
    account_id uuid NOT NULL,
    action text NOT NULL,
    subject_kind text NOT NULL,
    subject_id uuid,
    level text NOT NULL,
    previous_level text,
    actor_user_id uuid,
    at timestamp with time zone NOT NULL,
    CONSTRAINT account_share_proofs_action_check CHECK ((action = ANY (ARRAY['set'::text, 'removed'::text]))),
    CONSTRAINT account_share_proofs_subject_kind_check CHECK ((subject_kind = ANY (ARRAY['team'::text, 'user'::text, 'org'::text])))
);

COMMENT ON TABLE platform.account_share_proofs IS 'Les partages d''un compte personnel supprimé, gardés aussi longtemps que l''accord de sa personne (terms_agreements). Survit au compte, à la personne et à l''organisation. Aucune session ne la lit.';

ALTER TABLE ONLY platform.account_share_proofs
    ADD CONSTRAINT account_share_proofs_pkey PRIMARY KEY (id);

CREATE INDEX idx_account_share_proofs_org_id_owner_user_id ON platform.account_share_proofs USING btree (org_id, owner_user_id, connector);

ALTER TABLE platform.account_share_proofs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS account_share_proofs_select_none ON platform.account_share_proofs;
CREATE POLICY account_share_proofs_select_none ON platform.account_share_proofs FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.account_share_proofs FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.account_share_proofs TO authenticated;

CREATE FUNCTION platform.accounts_keep_shares() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if old.owner_kind = 'user' and exists (
       select 1 from platform.terms_agreements g where g.org_id = old.org_id and g.user_id = old.owner_user_id and g.connector = old.connector) then
    insert into platform.account_share_proofs (org_id, owner_user_id, connector, account_id, action, subject_kind, subject_id, level, previous_level, actor_user_id, at)
    select old.org_id, old.owner_user_id, old.connector, old.id, e.action, e.subject_kind, e.subject_id, e.level, e.previous_level, e.actor_user_id, e.at
      from platform.account_share_events e where e.account_id = old.id
    union all
    -- Un partage encore posé prend fin avec le compte.
    select old.org_id, old.owner_user_id, old.connector, old.id, 'removed',
           case when r.subject_org then 'org' when r.subject_team_id is not null then 'team' else 'user' end,
           coalesce(r.subject_team_id, r.subject_user_id), r.level, null, (select auth.uid()), pg_catalog.now()
      from platform.access_rules r where r.account_id = old.id;
  end if;
  return old;
end
$$;

REVOKE ALL ON FUNCTION platform.accounts_keep_shares() FROM PUBLIC;

CREATE TRIGGER accounts_keep_shares BEFORE DELETE ON platform.accounts FOR EACH ROW EXECUTE FUNCTION platform.accounts_keep_shares();

CREATE OR REPLACE FUNCTION platform.purge_terms_agreements() RETURNS TABLE(disconnected bigint, never_connected bigint)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_ids uuid[];
begin
  select coalesce(pg_catalog.array_agg(g.id), '{}') into v_ids from platform.terms_agreements g
   where g.disconnected_at < pg_catalog.now() - interval '5 years';
  -- Un compte resté désactivé oublie l'accord effacé : sa réactivation demandera le texte. Remis en service entre-temps,
  -- il garde le sien, dont la date vient de s'effacer.
  if pg_catalog.cardinality(v_ids) > 0 then
    update platform.accounts a
       set terms_agreements = array(select u.id from pg_catalog.unnest(a.terms_agreements) with ordinality as u(id, n) where u.id <> all (v_ids) order by u.n),
           terms_version = case when a.terms_agreements[pg_catalog.cardinality(a.terms_agreements)] = any (v_ids) then null else a.terms_version end,
           terms_accepted_at = case when a.terms_agreements[pg_catalog.cardinality(a.terms_agreements)] = any (v_ids) then null else a.terms_accepted_at end
     where a.terms_agreements && v_ids and a.status = 'disabled';
  end if;
  delete from platform.terms_agreements g where g.id = any (v_ids) and g.disconnected_at < pg_catalog.now() - interval '5 years';
  get diagnostics disconnected = row_count;
  delete from platform.terms_agreements g
   where g.disconnected_at is null and g.accepted_at < pg_catalog.now() - interval '30 days'
     and not exists (select 1 from platform.accounts a where a.org_id = g.org_id and g.id = any (a.terms_agreements));
  get diagnostics never_connected = row_count;
  delete from platform.account_share_proofs s
   where not exists (select 1 from platform.terms_agreements g where g.org_id = s.org_id and g.user_id = s.owner_user_id and g.connector = s.connector);
  return next;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_terms_agreements() FROM PUBLIC, anon, authenticated;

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
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_user(p_user uuid) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet ; efface la trace gardée : l'exporter d'abord)
--   forget_user : reprendre son corps de 20261229170000 ; purge_terms_agreements, celui de 20261229135000 ;
--   drop trigger accounts_keep_shares on platform.accounts ; drop function platform.accounts_keep_shares() ;
--   drop table platform.account_share_proofs.
