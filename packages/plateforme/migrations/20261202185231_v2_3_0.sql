-- Version 2.3.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 4 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne n'est changée.

-- ====================================================================================================
-- Partie 1 sur 4 : écrite en 20261130150000_platform_conversation_d_un_ctx.sql.
-- ====================================================================================================

-- La conversation d'un code `ctx` (contexte servi, § Le code `ctx`) : `root`, le code qui a ouvert la conversation,
-- posé quand un code en remplace un autre dans la même conversation (code périmé renouvelé par la garde, `context`
-- léger dont un Contexte a changé) ; nul pour le premier code d'une conversation. Les statistiques d'usage comptent
-- une conversation par `coalesce(root, code)`. Écrit à l'émission seulement, sous le privilège d'insertion que
-- `authenticated` a déjà sur la table. Aucune clé étrangère : un code ne part qu'avec son organisation. Aucune ligne
-- réécrite (un code émis avant reste sa propre conversation) ; le paquet sans elle échoue à l'émission d'un code.

ALTER TABLE platform.ctx ADD COLUMN root text;

ALTER TABLE platform.ctx ADD CONSTRAINT ctx_root_check CHECK ((root ~ '^[0-9A-Z]{4}-[0-9A-Z]{4}$'::text));

-- ====================================================================================================
-- Partie 2 sur 4 : écrite en 20261201100000_platform_profil_d_arrivee.sql.
-- ====================================================================================================

-- Le nom d'une personne qui arrive dans un espace qu'elle crée (retour RET-010 ; décidé par JB le 2026-11-19, borné aux
-- espaces qu'elle crée le 2026-11-26) : un profil est propre à chaque espace et naissait vide, si bien qu'une personne
-- qui crée un nouvel espace y apparaissait sous le début de son email (`identityInOrg`) au lieu du nom de son profil
-- ailleurs. Quand elle crée l'espace, le profil reprend le nom, le prénom et le nom de famille de son profil dans
-- l'espace qu'elle a rejoint le plus récemment, dans la même base. Rejoindre l'espace d'un autre (invitation, entrée
-- par domaine, outillage) laisse le profil vierge : le nom qu'elle porte ailleurs n'y entre pas sans elle. Sans profil
-- nommé ailleurs, rien n'est copié : le nom de son compte (`members.name`, tenu à jour à chaque connexion) sert déjà de
-- secours à l'annuaire et à l'identité, et une copie dans le profil le figerait. Elle reste libre de changer son nom
-- ensuite dans chaque espace, sans toucher aux autres.
--
-- « Elle crée l'espace » : l'organisation est née dans la transaction de l'arrivée (`orgs.created_at = now()`, l'heure
-- de début de la transaction) et n'a encore aucun membre. C'est le cas de `signup_org` (inscription) et de
-- `create_org` suivi de `claim_org_admin` (équipe plateforme), qui posent le créateur dans la transaction de la
-- création ; une organisation créée plus tôt, même vide, ne l'est plus. Chaque champ copié est une chaîne, coupé à
-- 80 caractères (la borne d'`update_my_profile`) : le nom est servi aux assistants.
--
-- Un déclencheur `before insert` lit toutes les arrivées ; il passe après `members_identity_copy` (ordre alphabétique
-- des déclencheurs d'un même temps). Un profil qui porte déjà un nom (une insertion qui le pose) n'est pas touché.
-- Aucune ligne existante n'est reprise. Additif : une fonction, un déclencheur ; rien à relancer avant. Fichier de
-- développement, à réunir avec les autres de la version avant le tag.

CREATE FUNCTION platform.members_profile_on_arrival() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_other jsonb;
  v_profile jsonb := coalesce(new.profile, '{}'::jsonb);
begin
  if nullif(btrim(coalesce(v_profile ->> 'name', '')), '') is not null then
    return new;
  end if;
  -- Seulement dans un espace qu'elle crée : né dans cette transaction, sans membre avant elle.
  if not exists (select 1 from platform.orgs o where o.id = new.org_id and o.created_at = now())
     or exists (select 1 from platform.members m where m.org_id = new.org_id) then
    return new;
  end if;
  -- Le profil nommé le plus récent de la même personne dans un autre espace : ses trois champs de nom, et eux seuls.
  select m.profile into v_other
    from platform.members m
   where m.user_id = new.user_id and m.org_id <> new.org_id
     and jsonb_typeof(m.profile -> 'name') = 'string'
     and btrim(m.profile ->> 'name') <> ''
   order by m.created_at desc, m.org_id
   limit 1;
  if v_other is not null then
    new.profile := v_profile || coalesce((
      select jsonb_object_agg(e.key, btrim(left(btrim(e.value #>> '{}'), 80)))
        from jsonb_each(v_other) e
       where e.key in ('name', 'first_name', 'last_name')
         and jsonb_typeof(e.value) = 'string'
         and btrim(e.value #>> '{}') <> ''), '{}'::jsonb);
  end if;
  return new;
end;
$$;

REVOKE ALL ON FUNCTION platform.members_profile_on_arrival() FROM PUBLIC;

DROP TRIGGER IF EXISTS members_profile_on_arrival ON platform.members;
CREATE TRIGGER members_profile_on_arrival BEFORE INSERT ON platform.members FOR EACH ROW EXECUTE FUNCTION platform.members_profile_on_arrival();

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop trigger members_profile_on_arrival on platform.members ;
--   drop function platform.members_profile_on_arrival().

-- ====================================================================================================
-- Partie 3 sur 4 : écrite en 20261201120000_platform_copie_garde_les_masquages.sql.
-- ====================================================================================================

-- La copie garde les masquages (droits d'accès, § Règles d'accès ; décidé par JB le 27/11) : chaque page copiée par
-- « Dupliquer » reprend les règles « Aucun accès » (`none`) de son original, sur le nœud copié comme sur ses
-- descendants ; les règles qui ouvrent (`read`, `write`, `manage`) ne sont pas reprises. Personne ne lit dans la copie ce
-- qu'il ne lisait pas dans l'original. Avant, la copie ne reprenait aucune règle : héritant de son parent, une page cachée
-- à un membre de l'équipe lui devenait lisible dans la copie qu'en faisait un autre.
--
-- Qui copie garde toutes les pages qu'il lit (la fonction ne copie que celles-là) : quand les règles `none` reprises
-- cachent à l'appelant la copie d'une page (une règle qui vise une de ses équipes ou toute l'organisation, l'original lui
-- étant ouvert par une règle qui ouvre, non reprise), une règle à son seul nom lui rend sur cette copie le niveau auquel
-- il lit l'original ; toutes les règles `none` restent, aucun autre sujet ne lit la copie. La fonction écrit les règles
-- elle-même, sous le verrou de l'arbre, `created_by` à l'appelant : la policy
-- `access_rules_insert_manager` exige la gestion de la copie (`node_level_for` >= 3), quand dupliquer ne demande que
-- l'écriture de son parent.
--
-- `duplicate_subtree` est recréée sous sa signature, son retour et son droit, sur le corps de 20261023120000. Aucune
-- table, colonne, policy ni index ; rien à relancer avant. Une copie déjà faite garde ses règles : seules les copies à
-- venir reprennent les masquages.

-- `duplicate_subtree` (`duplicateNode`, `server/nodes/duplicate.ts`), sur le corps de 20261023120000 : la copie de chaque
-- nœud reprend les règles `none` de son original.
CREATE OR REPLACE FUNCTION platform.duplicate_subtree(p_source uuid, p_nodes uuid[], p_segment text, p_title text, p_position double precision) RETURNS TABLE(source_id uuid, copy_id uuid, copy_path text, copied_files jsonb)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_uid uuid := (select auth.uid());
  v_source platform.nodes%rowtype;
  v_parent platform.nodes%rowtype;
  v_ids uuid[];
  v_path text;
  v_map jsonb := '{}'::jsonb;
  -- E10-S02 (AC-e3) : ancien identifiant de fichier → nouveau
  v_files jsonb;
  v_new uuid;
  r record;
  -- 27/11 : la copie d'un nœud, relue pour le niveau de l'appelant, et le nombre de règles `none` reprises
  v_copy platform.nodes%rowtype;
  v_rules int;
begin
  if v_uid is null then
    raise exception 'duplicate_subtree needs a caller' using errcode = '42501';
  end if;
  select * into v_source from platform.nodes n where n.id = p_source and n.deleted_at is null;
  -- `duplicateNode` : le nœud lu (`findNode`), un nœud caché refusé comme un nœud inconnu (20261021100000).
  if v_source.id is null or v_source.parent_id is null
     or v_source.org_id not in (select platform.member_orgs())
     or platform.node_level_for(v_source.org_id, v_source.lpath, v_source.owner_kind, v_source.owner_team_id, v_source.owner_user_id) < 1 then
    raise exception 'node not found' using errcode = 'P0002';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(v_source.org_id::text));
  select * into v_parent from platform.nodes n where n.id = v_source.parent_id;
  -- `duplicateNode` : l'écriture sous le parent, où la copie se pose et dont elle hérite (20261021100000).
  if platform.node_level_for(v_parent.org_id, v_parent.lpath, v_parent.owner_kind, v_parent.owner_team_id, v_parent.owner_user_id) < 2 then
    raise exception 'duplicating % needs the level 2 on its parent', v_source.path using errcode = '42501';
  end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 200 then
    raise exception 'the title of the copy holds 1 to 200 characters' using errcode = '22023';
  end if;
  if p_segment is null or p_segment !~ '^[a-z0-9_]+$' then
    raise exception 'the segment of the copy is made of [a-z0-9_]' using errcode = '22023';
  end if;
  v_path := case when v_parent.parent_id is null then p_segment else v_parent.path || '/' || p_segment end;
  if exists (select 1 from platform.nodes n where n.org_id = v_source.org_id and n.path = v_path)
     or exists (select 1 from platform.node_aliases a where a.org_id = v_source.org_id and a.old_path = v_path) then
    raise exception 'path % is not available', v_path using errcode = '23505';
  end if;
  v_ids := array[p_source] || coalesce(p_nodes, '{}'::uuid[]);
  if exists (select 1 from unnest(coalesce(p_nodes, '{}'::uuid[])) as w(id)
               left join platform.nodes n on n.id = w.id
              where n.id is null or n.id = p_source or n.org_id <> v_source.org_id or n.deleted_at is not null
                 -- `copiedDescendants` : les seuls descendants que la personne lit (20261021100000)
                 or platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) < 1
                 or not (n.lpath operator(extensions.<@) v_source.lpath)
                 or not (n.parent_id = any (v_ids))) then
    raise exception 'each node to copy is a live descendant of the node, under a copied parent'
      using errcode = '22023';
  end if;

  -- E10-S02 (AC-e3) : un identifiant neuf pour chaque fichier d'un nœud copié qu'un bloc publié de ce nœud cite ;
  -- un fichier que seul un brouillon ou une version ancienne cite ne se lit pas dans la copie, il ne se copie pas.
  select coalesce(jsonb_object_agg(f.id::text, gen_random_uuid()), '{}'::jsonb) into v_files
    from platform.files f
   where f.org_id = v_source.org_id and f.node_id = any (v_ids)
     and exists (select 1 from platform.blocks b
                  where b.node_id = f.node_id and b.state = 'published' and b.type in ('file', 'image')
                    and b.data ->> 'file_id' = f.id::text);

  for r in select n.* from platform.nodes n where n.id = any (v_ids)
            order by extensions.nlevel(n.lpath), n.path loop
    v_new := gen_random_uuid();
    source_id := r.id;
    copy_id := v_new;
    copy_path := v_path || substr(r.path, char_length(v_source.path) + 1);
    -- E10-S02 (AC-e3) : les paires (ancien, nouveau) des fichiers de ce nœud
    copied_files := coalesce((select jsonb_object_agg(f.id::text, v_files -> f.id::text)
                                from platform.files f where f.node_id = r.id and v_files ? f.id::text), '{}'::jsonb);
    insert into platform.nodes (id, org_id, parent_id, path, kind, title, summary, status, revision, meta,
                                position, created_by, updated_by)
    values (v_new, r.org_id,
            case when r.id = p_source then r.parent_id else (v_map ->> r.parent_id::text)::uuid end,
            copy_path, r.kind, case when r.id = p_source then btrim(p_title) else r.title end, r.summary,
            case when r.revision > 0 then 'published' else 'draft' end,
            case when r.revision > 0 then 1 else 0 end,
            r.meta, case when r.id = p_source then p_position else r.position end, v_uid, v_uid);
    v_map := v_map || jsonb_build_object(r.id::text, v_new);
    -- La copie garde les masquages (27/11) : toutes les règles `none` de l'original, écrites sous l'appelant. Si elles
    -- cachent la copie à l'appelant, qui lit l'original (par une règle qui ouvre, non reprise), une règle à son seul nom
    -- lui rend sur la copie le niveau auquel il lit l'original : les règles déjà posées au-dessus lui laissent ses
    -- ancêtres, seules celles de la page peuvent la lui cacher.
    insert into platform.access_rules (org_id, node_id, subject_team_id, subject_user_id, subject_org, level, created_by)
    select a.org_id, v_new, a.subject_team_id, a.subject_user_id, a.subject_org, 'none', v_uid
      from platform.access_rules a
     where a.node_id = r.id and a.level = 'none';
    get diagnostics v_rules = row_count;
    if v_rules > 0 then
      select * into v_copy from platform.nodes n where n.id = v_new;
      if platform.node_level_for(v_copy.org_id, v_copy.lpath, v_copy.owner_kind, v_copy.owner_team_id, v_copy.owner_user_id) < 1 then
        insert into platform.access_rules (org_id, node_id, subject_user_id, level, created_by)
        values (r.org_id, v_new, v_uid,
                case platform.node_level_for(r.org_id, r.lpath, r.owner_kind, r.owner_team_id, r.owner_user_id)
                  when 1 then 'read' when 2 then 'write' else 'manage' end,
                v_uid)
        on conflict on constraint access_rules_target_subject_key do update set level = excluded.level;
      end if;
    end if;
    return next;
  end loop;

  -- E10-S02 (AC-e3) : les fichiers copiés, `pending` sous la copie, jusqu'à la copie de leur objet par le service.
  -- Étape 4 du chantier « fichier » : la copie porte `copied_from`, et reprend l'origine de sa source (`files_origin`).
  insert into platform.files (id, org_id, node_id, name, mime, size, status, created_by, copied_from)
  select (v_files ->> f.id::text)::uuid, f.org_id, (v_map ->> f.node_id::text)::uuid, f.name, f.mime, f.size, 'pending', v_uid, f.id
    from platform.files f
   where f.org_id = v_source.org_id and v_files ? f.id::text;

  -- Blocs publiés et liens de ces blocs : un identifiant neuf par bloc, lu deux fois dans la même
  -- instruction (le `with` est calculé une fois ; l'insertion qu'il porte part même sans être lue).
  -- E10-S02 (AC-e3) : le `file_id` d'un bloc `file` ou d'une image jointe devient celui de la copie du fichier.
  with src as (
    select b.id, b.org_id, b.node_id, b.position, b.type, b.text,
           case when b.type in ('file', 'image') and v_files ? (b.data ->> 'file_id')
                then pg_catalog.jsonb_set(b.data, '{file_id}', v_files -> (b.data ->> 'file_id'))
                else b.data end as data,
           b.key, b.provenance, b.revision,
           gen_random_uuid() as new_id
      from platform.blocks b
     where b.node_id = any (v_ids) and b.state = 'published'
  ), copied as (
    insert into platform.blocks (id, state, org_id, node_id, position, type, text, data, key, provenance, revision,
                                 created_by, updated_by)
    select src.new_id, 'published', src.org_id, (v_map ->> src.node_id::text)::uuid, src.position, src.type, src.text,
           src.data, src.key, src.provenance, src.revision, v_uid, v_uid
      from src
  )
  insert into platform.links (org_id, source_node_id, source_block_id, target_path, target_key, target_node_id)
  select l.org_id, (v_map ->> l.source_node_id::text)::uuid, src.new_id, l.target_path, l.target_key, l.target_node_id
    from platform.links l
    join src on src.id = l.source_block_id
   where l.source_node_id = any (v_ids);

  -- L'instantané de la révision 1 d'une copie publiée, comme `publish_node` le prend.
  insert into platform.node_versions (node_id, revision, title, summary, kind, meta, blocks, author)
  select n.id, n.revision, n.title, n.summary, n.kind, n.meta,
         coalesce((select jsonb_agg(jsonb_build_object(
                             'id', b.id, 'type', b.type, 'position', b.position, 'key', b.key,
                             'text', b.text, 'data', b.data, 'provenance', b.provenance,
                             'revision', b.revision) order by b.position, b.id)
                     from platform.blocks b
                    where b.node_id = n.id and b.state = 'published' and b.type <> 'row'), '[]'::jsonb),
         v_uid
    from platform.nodes n
   where n.id in (select (e.value #>> '{}')::uuid from jsonb_each(v_map) e) and n.revision = 1;
end;
$_$;

REVOKE ALL ON FUNCTION platform.duplicate_subtree(p_source uuid, p_nodes uuid[], p_segment text, p_title text, p_position double precision) FROM PUBLIC;
GRANT ALL ON FUNCTION platform.duplicate_subtree(p_source uuid, p_nodes uuid[], p_segment text, p_title text, p_position double precision) TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   create or replace function platform.duplicate_subtree(…) … : le corps de 20261023120000 ; les règles `none` que des
--   copies ont reprises entre-temps restent (elles ne cachent que ce que l'original cachait).

-- ====================================================================================================
-- Partie 4 sur 4 : écrite en 20261201150000_platform_equipes_d_une_invitation.sql.
-- ====================================================================================================

-- Les équipes d'une invitation (identité et connexion, § Personne en attente, sans email ; décision du 27/11) : une
-- personne invitée, ou inscrite sans email par `member.add`, entre dans toutes les équipes qu'on lui a données, à sa
-- première connexion. `invitations.team_id` n'en portait qu'une. Additif : la table de liaison `invitation_teams` porte
-- toutes les équipes d'une invitation ; `team_id` reste, écrit comme avant avec la première équipe (la policy
-- d'insertion d'`invitations` y lit l'équipe d'un responsable, et un paquet plus ancien la lit encore), et un
-- déclencheur la recopie dans la table de liaison, ce qu'écrive un paquet de cette version ou d'une plus ancienne. La
-- table de liaison fait seule foi pour l'entrée (`accept_invitations`) : une équipe retirée d'une personne en attente
-- n'en revient pas par `team_id`. Lecture : un administrateur, ou le responsable de l'équipe de la ligne ; ajout et
-- suppression : la règle de `addTeamMember` et `removeTeamMember` (un administrateur, ou le responsable de l'équipe), sur
-- une invitation ouverte, une équipe de la même organisation. Aucune colonne de personne.
--
-- L'espace d'un contenu (droits d'accès, § Propriétaires, déplacements, personnel ; règle de JB du 27/11, qui remplace la
-- fiche D18 B) : changer le propriétaire d'un nœud exige de le gérer, ce que `nodes_gesture_guard` vérifie déjà sur la
-- ligne d'avant, et d'écrire dans l'espace qui le reçoit, ce qu'il vérifie désormais sur la ligne écrite (section 5),
-- comme `transferOwner` (`server/admin/nodes.ts`) le décide avant d'écrire. Un seul bloc ROLLBACK en fin de fichier.

-- 1. La table de liaison, ses clés, son index et sa RLS.
CREATE TABLE platform.invitation_teams (
    invitation_id uuid NOT NULL,
    team_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON TABLE platform.invitation_teams IS 'Équipes d''une invitation, où la personne entre à sa première connexion (accept_invitations). Lue par l''administrateur et le responsable de l''équipe, écrite par eux sur une invitation ouverte.';

ALTER TABLE ONLY platform.invitation_teams
    ADD CONSTRAINT invitation_teams_pkey PRIMARY KEY (invitation_id, team_id);

ALTER TABLE ONLY platform.invitation_teams
    ADD CONSTRAINT invitation_teams_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES platform.invitations(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.invitation_teams
    ADD CONSTRAINT invitation_teams_team_id_fkey FOREIGN KEY (team_id) REFERENCES platform.teams(id) ON DELETE CASCADE;

CREATE INDEX idx_invitation_teams_team_id ON platform.invitation_teams USING btree (team_id);

ALTER TABLE platform.invitation_teams ENABLE ROW LEVEL SECURITY;

-- Lecture : `listInvitations` et `openInvitation` (`server/invitations.ts`, `server/pending-members.ts`), un
-- administrateur, ou le responsable de l'équipe de la ligne ; un responsable ne lit pas les autres équipes d'une
-- invitation.
DROP POLICY IF EXISTS invitation_teams_select_admin_lead ON platform.invitation_teams;
CREATE POLICY invitation_teams_select_admin_lead ON platform.invitation_teams FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM platform.invitations i
  WHERE ((i.id = invitation_teams.invitation_id) AND (i.org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (platform.is_org_admin(i.org_id) OR platform.leads_team(invitation_teams.team_id))))));

-- Ajout : `insertInvitation` et `changeInvitationTeams` (`server/invitations.ts`, `server/pending-members.ts`), un
-- administrateur, ou le responsable de l'équipe ajoutée, sur une invitation ouverte, une équipe de la même organisation.
DROP POLICY IF EXISTS invitation_teams_insert_admin_lead ON platform.invitation_teams;
CREATE POLICY invitation_teams_insert_admin_lead ON platform.invitation_teams FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM (platform.invitations i
     JOIN platform.teams t ON (((t.id = invitation_teams.team_id) AND (t.org_id = i.org_id))))
  WHERE ((i.id = invitation_teams.invitation_id) AND (i.org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (i.accepted_at IS NULL) AND (i.declined_at IS NULL) AND (i.revoked_at IS NULL) AND (platform.is_org_admin(i.org_id) OR platform.leads_team(t.id))))));

-- Retrait : `changeInvitationTeams` (`server/pending-members.ts`), un administrateur, ou le responsable de l'équipe
-- retirée, sur une invitation ouverte.
DROP POLICY IF EXISTS invitation_teams_delete_admin_lead ON platform.invitation_teams;
CREATE POLICY invitation_teams_delete_admin_lead ON platform.invitation_teams FOR DELETE TO authenticated USING ((EXISTS ( SELECT 1
   FROM platform.invitations i
  WHERE ((i.id = invitation_teams.invitation_id) AND (i.org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (i.accepted_at IS NULL) AND (i.declined_at IS NULL) AND (i.revoked_at IS NULL) AND (platform.is_org_admin(i.org_id) OR platform.leads_team(invitation_teams.team_id))))));

GRANT SELECT, DELETE ON TABLE platform.invitation_teams TO authenticated;

GRANT INSERT(invitation_id) ON TABLE platform.invitation_teams TO authenticated;

GRANT INSERT(team_id) ON TABLE platform.invitation_teams TO authenticated;

-- 2. `team_id`, écrit par tout paquet à la création d'une invitation, entre dans la table de liaison. `security
--    invoker` : l'insertion de l'invitation a déjà passé sa policy, qui borne l'équipe à l'organisation et au droit de
--    qui invite ; celle de `invitation_teams` en redit autant. Exécutable par aucun rôle client.
CREATE FUNCTION platform.invitation_teams_from_team_id() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if new.team_id is not null then
    insert into platform.invitation_teams (invitation_id, team_id)
    values (new.id, new.team_id)
    on conflict (invitation_id, team_id) do nothing;
  end if;
  return null;
end;
$$;

REVOKE ALL ON FUNCTION platform.invitation_teams_from_team_id() FROM PUBLIC;

DROP TRIGGER IF EXISTS invitation_teams_from_team_id ON platform.invitations;
CREATE TRIGGER invitation_teams_from_team_id AFTER INSERT ON platform.invitations FOR EACH ROW EXECUTE FUNCTION platform.invitation_teams_from_team_id();

-- 3. Les invitations déjà écrites : leur équipe entre dans la table de liaison. Aucune ligne d'`invitations` ne change.
INSERT INTO platform.invitation_teams (invitation_id, team_id)
SELECT i.id, i.team_id FROM platform.invitations i WHERE i.team_id IS NOT NULL
ON CONFLICT (invitation_id, team_id) DO NOTHING;

-- 4. `accept_invitations` : la personne entre dans toutes les équipes de l'invitation, lues dans la table de liaison (le
--    reste du corps est celui de 20261122184838_platform_attente_sans_echeance.sql). Avant de lire ses invitations, elle
--    prend le verrou de classe 7101 de chacune (organisation, adresse : la clé d'`invitations_guard`), dans l'ordre des
--    organisations ; `changeInvitationTeams` (`server/pending-members.ts`) prend le même avant de relire l'invitation
--    ouverte et d'écrire ses équipes : une équipe ajoutée pendant l'acceptation entre avec la personne, ou le changement
--    trouve l'invitation close (`conflict`). `select … for update` ne sert pas au service : il applique la policy de mise
--    à jour d'`invitations`, qui cache la ligne au responsable qui n'a pas invité.
CREATE OR REPLACE FUNCTION platform.accept_invitations() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_uid uuid := (select auth.uid());
  v_claims jsonb := coalesce((select auth.jwt()), '{}'::jsonb);
  v_email text := lower(nullif(v_claims ->> 'email', ''));
  v_name text := nullif(coalesce(v_claims -> 'user_metadata' ->> 'full_name',
                                 v_claims -> 'user_metadata' ->> 'name',
                                 v_claims ->> 'name'), '');
  v_last_sign_in timestamptz := now();
  v_inv record;
  v_joined jsonb := '[]'::jsonb;
begin
  if v_uid is null or v_email is null then
    return v_joined;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7101, pg_catalog.hashtext(o.org_id::text || ':' || v_email))
     from (select distinct i.org_id
             from platform.invitations i
            where i.email = v_email and i.accepted_at is null and i.declined_at is null
              and i.revoked_at is null and (i.expires_at is null or i.expires_at > now())) o
    order by o.org_id;
  for v_inv in
    select i.id, i.org_id, i.role
      from platform.invitations i
     where i.email = v_email and i.accepted_at is null and i.declined_at is null
       and i.revoked_at is null and (i.expires_at is null or i.expires_at > now())
     order by i.created_at
       for update
  loop
    insert into platform.members as m (org_id, user_id, role, profile, email, name, last_sign_in_at)
    values (v_inv.org_id, v_uid, v_inv.role,
            jsonb_strip_nulls(jsonb_build_object(
              'handle', platform.unique_handle(v_inv.org_id, v_email), 'name', v_name)),
            v_email, v_name, v_last_sign_in)
    on conflict (org_id, user_id) do update
      set role = case when m.role = 'member' and excluded.role = 'admin' then 'admin' else m.role end;
    insert into platform.team_members (team_id, user_id, role)
    select it.team_id, v_uid, 'member'
      from platform.invitation_teams it
     where it.invitation_id = v_inv.id
    on conflict (team_id, user_id) do nothing;
    update platform.invitations
       set accepted_at = now(), accepted_by = v_uid
     where id = v_inv.id;
    -- Une invitation acceptée lève l'exclusion de la personne dans cette organisation : la seule façon de la lever.
    delete from platform.member_exclusions x where x.org_id = v_inv.org_id and x.user_id = v_uid;
    v_joined := v_joined || (
      select jsonb_build_array(jsonb_build_object(
               'org_id', o.id, 'slug', o.slug, 'name', o.name, 'role', mm.role))
        from platform.orgs o
        join platform.members mm on mm.org_id = o.id and mm.user_id = v_uid
       where o.id = v_inv.org_id
    );
  end loop;
  update platform.members m
     set email = v_email, name = v_name, last_sign_in_at = v_last_sign_in
   where m.user_id = v_uid
     and (m.email, m.name, m.last_sign_in_at) is distinct from (v_email, v_name, v_last_sign_in);
  return v_joined;
end;
$$;

REVOKE ALL ON FUNCTION platform.accept_invitations() FROM PUBLIC;
GRANT ALL ON FUNCTION platform.accept_invitations() TO authenticated;

-- 5. La fonction des gestes d'un nœud, recréée sur son corps de `20261021120000`, avec son `search_path`, son propriétaire
--    et ses droits : un propriétaire changé exige en plus l'écriture (2) de l'appelant dans l'espace qui reçoit le nœud,
--    lue sur la ligne écrite (l'exception à « le niveau lu sur la ligne d'avant », `security-patterns.md § Droits dans
--    le service`) : une personne, l'appelant seul (son propre Privé ; celui d'une autre, jamais) ; l'organisation, la
--    racine (Tout le monde) ; une équipe, son dossier (`teams_tree_sync` : le chemin de son slug, l'équipe pour
--    propriétaire) ; le propriétaire hérité, le parent. Sans un tel nœud, le refus. Le reste à l'identique.
CREATE OR REPLACE FUNCTION platform.nodes_gesture_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  v_needed int := 0;
  v_row record;
begin
  if current_user not in ('authenticated', 'platform_server') then
    return case when tg_level = 'ROW' then new end;
  end if;
  if tg_level = 'ROW' and tg_op = 'INSERT' then
    if new.updated_by is not null and new.updated_by is distinct from (select auth.uid()) then
      raise exception 'platform.nodes: the last author of % is the caller, auth.uid()', new.path
        using errcode = '42501';
    end if;
    if not exists (
         select 1 from platform.nodes p
          where p.id = new.parent_id
            and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2) then
      raise exception 'platform.nodes: creating % needs the level 2 on its parent', new.path
        using errcode = '42501';
    end if;
    return new;
  end if;
  if tg_level = 'ROW' then
    if new.updated_by is distinct from old.updated_by and new.updated_by is distinct from (select auth.uid()) then
      raise exception 'platform.nodes: the last author of % is the caller, auth.uid()', old.path
        using errcode = '42501';
    end if;
    if new.deleted_at is distinct from old.deleted_at and new.deleted_at <> now() then
      raise exception 'platform.nodes: the trash date of % is the clock of the database, now()', old.path
        using errcode = '42501';
    end if;
    if new.parent_id is distinct from old.parent_id
       or (new.owner_kind, new.owner_team_id, new.owner_user_id) is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id) then
      v_needed := 3;
    elsif new.path <> old.path or new.updated_by is distinct from old.updated_by then
      v_needed := 2;
    end if;
    if v_needed > 0
       and platform.node_level_for(old.org_id, old.lpath, old.owner_kind, old.owner_team_id, old.owner_user_id) < v_needed then
      raise exception 'platform.nodes: this change of % needs the level % on it', old.path, v_needed
        using errcode = '42501';
    end if;
    if (new.owner_kind, new.owner_team_id, new.owner_user_id) is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id)
       and not coalesce(case
         when new.owner_kind = 'user' then new.owner_user_id = (select auth.uid())
         when new.owner_kind = 'org' then exists (
           select 1 from platform.nodes p
            where p.org_id = old.org_id and p.parent_id is null
              and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2)
         when new.owner_kind = 'team' then exists (
           select 1 from platform.nodes p
             join platform.teams t on t.id = new.owner_team_id and t.org_id = p.org_id
            where p.org_id = old.org_id and p.path = t.slug and p.owner_kind = 'team' and p.owner_team_id = t.id
              and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2)
         when new.owner_kind is null then exists (
           select 1 from platform.nodes p
            where p.id = new.parent_id
              and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2)
       end, false) then
      raise exception 'platform.nodes: giving % to this space needs the level 2 there', old.path
        using errcode = '42501';
    end if;
    if (new.parent_id is distinct from old.parent_id or new.path <> old.path) and not exists (
         select 1 from platform.nodes p
          where p.id = new.parent_id
            and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2) then
      raise exception 'platform.nodes: placing % needs the level 2 on its parent', new.path
        using errcode = '42501';
    end if;
    return new;
  end if;
  for v_row in
    select n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id, n.path,
           case when exists (select 1 from old_rows po join new_rows pn on pn.id = po.id
                              where po.id = o.parent_id and (pn.deleted_at is null) <> (po.deleted_at is null))
                then case when n.deleted_at is not null then 1 else 0 end
                else 3 end as needed
      from old_rows o join new_rows n on n.id = o.id
     where (n.deleted_at is null) <> (o.deleted_at is null)
  loop
    if v_row.needed > 0
       and platform.node_level_for(v_row.org_id, v_row.lpath, v_row.owner_kind, v_row.owner_team_id, v_row.owner_user_id) < v_row.needed then
      raise exception 'platform.nodes: this change of % needs the level % on it', v_row.path, v_row.needed
        using errcode = '42501';
    end if;
  end loop;
  return null;
end;
$$;

REVOKE ALL ON FUNCTION platform.nodes_gesture_guard() FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne lit que `team_id`)
--   create or replace function platform.nodes_gesture_guard() … : le corps de 20261021120000_platform_role_dans_les_blocs.sql
--     (sans le contrôle de l'espace qui reçoit le nœud), même `search_path`, propriétaire et droits ;
--   accept_invitations recréée telle que l'écrit 20261122184838_platform_attente_sans_echeance.sql ;
--   drop trigger invitation_teams_from_team_id on platform.invitations ;
--   drop function platform.invitation_teams_from_team_id() ;
--   drop table platform.invitation_teams.
