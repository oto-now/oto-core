-- Les sièges désignés d'un connecteur à clé de l'hôte (connecteurs et comptes, § Compte de l'hôte et compte rattaché) :
-- un hôte qui paie chaque compte rattaché d'un connecteur borne, par organisation, le nombre de personnes qui peuvent
-- en brancher un (`host_seats_max`, capacité de l'hôte) ; un siège est une personne désignée par un administrateur.
-- 1. `connector_seats` : une ligne par personne désignée (organisation, connecteur, personne, qui l'a désignée et
--    quand). Sa clé vers `members` (`org_id`, `user_id`, en cascade) refuse un non-membre et libère le siège d'une
--    personne retirée de l'organisation, dans la transaction qui la retire ; sa clé vers `connectors`, comme les autres
--    références à un connecteur. Lecture : les membres de l'organisation. Écriture : sous le rôle du serveur seulement
--    (`platform_server`), une fois que le service a décidé (l'administrateur, la limite comptée sous le verrou des
--    limites) ; aucune mise à jour, une désignation se pose ou se retire.
-- 2. `hosted_ids_released(connecteur, identifiants)`, `security definer` sur le modèle de `hosted_linked_elsewhere`
--    (20261017090000) : ceux des identifiants chez le tiers qu'aucun compte non désactivé de ce connecteur ne porte plus,
--    dans aucune organisation, que l'appelant ne voit pas toutes (RLS). Le retrait d'une désignation ne rend à l'hôte, à
--    supprimer chez le tiers, que ceux-là : un identifiant relié aussi dans une autre organisation de la personne y sert
--    encore. Accordée au rôle du serveur seul, qui fait ce retrait.
-- 3. `forget_user`, re-versionnée à signature identique (corps de 20261117220000_v1_8_0.sql, partie 2, point 2) : les
--    sièges de la personne partent, qui a désigné s'efface (`assigned_by`).
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue sur les seules routes des sièges.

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

DROP POLICY IF EXISTS connector_seats_delete_server ON platform.connector_seats;
CREATE POLICY connector_seats_delete_server ON platform.connector_seats FOR DELETE TO platform_server USING ((org_id IN ( SELECT platform.member_orgs() AS member_orgs)));

GRANT SELECT ON TABLE platform.connector_seats TO authenticated;
GRANT INSERT(org_id,connector,user_id,assigned_by),DELETE ON TABLE platform.connector_seats TO platform_server;

CREATE FUNCTION platform.hosted_ids_released(p_connector text, p_ids text[]) RETURNS SETOF text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select distinct i.id from unnest(p_ids) as i(id)
   where i.id is not null
     and not exists (select 1 from platform.accounts a where a.connector = p_connector and a.linked_id = i.id and a.status <> 'disabled')
$$;

REVOKE ALL ON FUNCTION platform.hosted_ids_released(p_connector text, p_ids text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.hosted_ids_released(p_connector text, p_ids text[]) FROM anon;
GRANT EXECUTE ON FUNCTION platform.hosted_ids_released(p_connector text, p_ids text[]) TO platform_server;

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

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne lit pas cette table)
--   forget_user : reprendre le corps de 20261117220000_v1_8_0.sql (partie 2, point 2) ;
--   drop function platform.hosted_ids_released(text, text[]) ;
--   drop table platform.connector_seats.
