-- Version 3.6.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 9 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne des parties
-- n'est changée ; deux sont ajoutées ci-dessous, le plafond d'attente et la prise des deux verrous les plus lus.

-- Au-delà de 5 s d'attente d'un verrou (`files`, `file_removals`, `teams`, `members`, `platform_grants`, `admin_journal`,
-- `nodes`, `blocks`, `orgs`, `platform_staff`, `invitations`), la migration échoue sans rien écrire, plutôt qu'attendre
-- derrière une longue transaction en bloquant les autres ; elle se relance. Pour cette transaction seule : la CLI
-- applique chaque fichier dans la sienne.
SET LOCAL lock_timeout = '5s';

-- Les deux tables que lit tout calcul de droits, verrouillées ensemble avant la première partie : prises plus loin, l'une
-- après l'autre, elles pouvaient croiser une lecture en cours (interblocage). Les lectures attendent la fin du fichier.
-- Dans un bloc `do` : `supabase db push` n'ouvre pas de transaction explicite, et `lock table` seul s'y refuse (25P01).
do $$
begin
  lock table platform.members, platform.platform_grants in access exclusive mode;
end;
$$;

-- ====================================================================================================
-- Partie 1 sur 9 : écrite en 20261224113000_platform_adresse_des_fichiers_en_transit.sql.
-- ====================================================================================================

-- Un fichier en transit peut avoir son objet sous `transit/<org_id>/<file_id>` (fichiers et stockage, § Adresse d'un
-- fichier en transit) : l'hôte y pose une règle d'expiration qui ne vise que ce préfixe, versions comprises. La ligne dit
-- où est l'objet, jamais l'état seul : un fichier entré avant garde `<org_id>/<file_id>` jusqu'à son échéance.
-- Garder un tel fichier sur une page copie d'abord l'objet à `<org_id>/<file_id>` ; `keep_copied_transit_file` rattache
-- ensuite la ligne et dit la nouvelle adresse, dans la même instruction.
-- Additive : toute ligne vaut `false`, l'adresse d'aujourd'hui ; le paquet de la version précédente marche avec, tant
-- qu'aucune ligne ne vaut `true`. Un seul bloc ROLLBACK en fin de fichier.

-- 1. Où est l'objet. Un fichier joint n'est jamais sous le préfixe qui expire : la contrainte le garde, quel que soit le chemin.
ALTER TABLE platform.files ADD COLUMN transit_object boolean DEFAULT false NOT NULL;

ALTER TABLE platform.files
    ADD CONSTRAINT files_transit_object_check CHECK (((NOT transit_object) OR (node_id IS NULL)));

COMMENT ON COLUMN platform.files.transit_object IS 'Vrai : l''objet est sous `transit/<org_id>/<id>` ; faux : sous `<org_id>/<id>`.';

GRANT INSERT(transit_object) ON TABLE platform.files TO authenticated;

-- 2. La file des objets à retirer : vrai, les deux adresses sont à retirer, celle du transit et la copie qu'une garde
--    interrompue aurait laissée. Jamais l'adresse d'une ligne présente (`oto-platform transit purge`). Une entrée reprise
--    change d'heure : la purge, qui n'efface que l'entrée qu'elle a lue, laisse celle-ci à la passe suivante.
ALTER TABLE platform.file_removals ADD COLUMN transit_object boolean DEFAULT false NOT NULL;

COMMENT ON COLUMN platform.file_removals.transit_object IS 'Vrai : l''objet `transit/<org_id>/<file_id>` est à retirer, en plus de `<org_id>/<file_id>`.';

CREATE OR REPLACE FUNCTION platform.files_queue_removal() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.file_removals as r (file_id, org_id, transit_object) values (old.id, old.org_id, old.transit_object)
  on conflict (file_id) do update
    set transit_object = r.transit_object or excluded.transit_object, queued_at = pg_catalog.clock_timestamp();
  return old;
end
$$;

REVOKE ALL ON FUNCTION platform.files_queue_removal() FROM PUBLIC, anon, authenticated;

-- 3. Garder sans copie : seulement un fichier déjà à l'adresse d'un fichier joint ; le reste au corps de 20261023120000.
CREATE OR REPLACE FUNCTION platform.keep_transit_file(p_file uuid, p_node uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.files f
     set node_id = n.id, expires_at = null
    from platform.nodes n
   where f.id = p_file
     and f.node_id is null
     and not f.transit_object
     and f.status = 'ready'
     and f.expires_at > now()
     and f.created_by = (select auth.uid())
     and f.org_id in (select platform.member_orgs())
     and n.id = p_node
     and n.org_id = f.org_id
     and n.deleted_at is null
     and n.kind <> 'table'
     and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2;
  if not found then
    raise exception 'transit file not kept' using errcode = '42501';
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.keep_transit_file(p_file uuid, p_node uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION platform.keep_transit_file(p_file uuid, p_node uuid) TO authenticated;

-- 4. Garder après la copie : mêmes conditions, pour un fichier sous `transit/`. L'objet d'origine entre en file.
--    `clock_timestamp()` : la transaction a pu attendre la ligne ; un fichier échu entre-temps est refusé. Appelée
--    sous la session de l'auteur, comme la précédente : sans copie, il ne perdrait que son propre fichier.
CREATE FUNCTION platform.keep_copied_transit_file(p_file uuid, p_node uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
begin
  update platform.files f
     set node_id = n.id, expires_at = null, transit_object = false
    from platform.nodes n
   where f.id = p_file
     and f.node_id is null
     and f.transit_object
     and f.status = 'ready'
     and f.expires_at > pg_catalog.clock_timestamp()
     and f.created_by = (select auth.uid())
     and f.org_id in (select platform.member_orgs())
     and n.id = p_node
     and n.org_id = f.org_id
     and n.deleted_at is null
     and n.kind <> 'table'
     and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2
  returning f.org_id into v_org;
  if v_org is null then
    raise exception 'transit file not kept' using errcode = '42501';
  end if;
  insert into platform.file_removals as r (file_id, org_id, transit_object) values (p_file, v_org, true)
  on conflict (file_id) do update set transit_object = true, queued_at = pg_catalog.clock_timestamp();
end
$$;

REVOKE ALL ON FUNCTION platform.keep_copied_transit_file(p_file uuid, p_node uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION platform.keep_copied_transit_file(p_file uuid, p_node uuid) TO authenticated;

-- 5. La purge des échus d'une organisation, qui rend aussi l'adresse ; la purge est celle de `purge_transit_files`, que le
--    paquet de la version précédente appelle encore.
CREATE FUNCTION platform.purge_transit_objects(p_org uuid) RETURNS TABLE(file_id uuid, in_transit_folder boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not coalesce(p_org in (select platform.member_orgs()), false) then
    raise exception 'organisation not reachable' using errcode = '42501';
  end if;
  delete from platform.erased_files e where e.org_id = p_org and e.keep_until <= now();
  return query
    delete from platform.files f
     where f.org_id = p_org and f.node_id is null and f.expires_at <= now()
    returning f.id, f.transit_object;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_transit_objects(p_org uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.purge_transit_objects(p_org uuid) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; seulement quand aucune ligne de `files` ni de `file_removals` ne vaut `true`)
--   drop function platform.purge_transit_objects(uuid) ; drop function platform.keep_copied_transit_file(uuid, uuid) ;
--   keep_transit_file : le corps de 20261023120000 ; files_queue_removal : le corps de 20261222165359 ;
--   alter table platform.file_removals drop column transit_object ;
--   alter table platform.files drop constraint files_transit_object_check, drop column transit_object.

-- ====================================================================================================
-- Partie 2 sur 9 : écrite en 20261225084500_platform_corbeille_d_equipe.sql.
-- ====================================================================================================

-- Migration : platform_corbeille_d_equipe
-- Description : supprimer une équipe n'efface plus les pages Privées de personnes parties à la corbeille avec un dossier
-- de cette équipe. Chacune passe à la racine de l'espace personnel de sa propriétaire (`private/<handle>`, à un chemin
-- libre), toujours à la corbeille et à sa date d'entrée : elle y garde ce qui reste de ses 30 jours, puis `purge_trash`
-- l'efface comme une autre. Les pages de l'équipe, elles, partent toujours avec elle.
-- `erase_team_trash` est re-versionnée avec sa signature et son résultat (les identifiants des fichiers effacés) ; mêmes
-- refus (`42501` hors administrateur, `P0002` pour une équipe inconnue de l'organisation).
-- Additive au sens de FR-INST-04 : une fonction re-versionnée (ses privilèges restent, redits ci-dessous), aucune table
-- ni colonne, aucune ligne réécrite à l'application, tout dans `platform`. Portable : Supabase comme Postgres nu.

create or replace function platform.erase_team_trash(p_org uuid, p_team uuid) returns uuid[]
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_slug text;
  v_scope uuid[];
  v_gone uuid[];
  v_page record;
  v_space record;
  v_base text;
  v_path text;
  v_rank int;
  v_files uuid[];
begin
  if not platform.is_org_admin(p_org) then
    raise exception 'the trashed pages of a team are erased by an administrator of its organisation' using errcode = '42501';
  end if;
  select t.slug into v_slug from platform.teams t where t.id = p_team and t.org_id = p_org;
  if v_slug is null then
    raise exception 'no team % in this organisation', p_team using errcode = 'P0002';
  end if;
  -- Le verrou de l'arbre, comme une création, un déplacement ou une mise à la corbeille.
  perform pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(p_org::text));

  with roots as (
    select r.path from platform.nodes r
     where r.org_id = p_org and r.deleted_at is not null
       and (r.owner_team_id = p_team or starts_with(r.path, v_slug || '/'))
  )
  select coalesce(array_agg(n.id), '{}'::uuid[]),
         coalesce(array_agg(n.id) filter (where n.owner_kind <> 'user'), '{}'::uuid[])
    into v_scope, v_gone
    from platform.nodes n
   where n.org_id = p_org and n.deleted_at is not null
     and n.parent_id is not null and n.path <> 'private' and not platform.is_context_path(n.org_id, n.path)
     and exists (select 1 from roots where n.path = roots.path or starts_with(n.path, roots.path || '/'));

  -- Les pages Privées quittent l'équipe avant l'effacement, la plus profonde d'abord : une page rangée sous celle d'une
  -- autre personne en est sortie avant que celle-ci bouge. Une sous-page de la même personne suit sa page.
  for v_page in
    select n.id, n.owner_user_id, regexp_replace(n.path, '^.*/', '') as segment
      from platform.nodes n join platform.nodes p on p.id = n.parent_id
     where n.id = any (v_scope) and n.owner_kind = 'user'
       and not (p.id = any (v_scope) and p.owner_kind = 'user' and p.owner_user_id = n.owner_user_id)
     order by extensions.nlevel(n.lpath) desc, n.path
  loop
    select s.id, s.path into v_space
      from platform.nodes s join platform.nodes f on f.id = s.parent_id
     where s.org_id = p_org and f.path = 'private' and s.deleted_at is null
       and s.owner_kind = 'user' and s.owner_user_id = v_page.owner_user_id
     order by s.created_at desc, s.path limit 1;
    if v_space.id is null then
      raise exception 'the owner of a trashed private page has no personal space in this organisation' using errcode = 'P0002';
    end if;
    -- Le premier chemin libre, comme `freePath` (`server/nodes/segments.ts`) : ni un nœud, ni l'ancien chemin d'un autre.
    v_base := v_space.path || '/' || v_page.segment;
    v_path := v_base;
    v_rank := 1;
    while exists (select 1 from platform.nodes o where o.org_id = p_org and o.path = v_path and o.id <> v_page.id)
       or exists (select 1 from platform.node_aliases a where a.org_id = p_org and a.old_path = v_path and a.node_id <> v_page.id)
    loop
      v_rank := v_rank + 1;
      v_path := v_base || '_' || v_rank;
    end loop;
    update platform.nodes set parent_id = v_space.id, path = v_path where id = v_page.id;
  end loop;

  with gone as (
    delete from platform.nodes n where n.id = any (v_gone) returning n.id
  ), gone_files as (
    delete from platform.files f where f.org_id = p_org and f.node_id in (select gone.id from gone)
    returning f.id
  )
  select coalesce(array_agg(gone_files.id), '{}'::uuid[]) into v_files from gone_files;
  return v_files;
end;
$$;

REVOKE ALL ON FUNCTION platform.erase_team_trash(p_org uuid, p_team uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.erase_team_trash(p_org uuid, p_team uuid) TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet ; la fonction reprend sa définition précédente, avec sa signature)
--   erase_team_trash(uuid, uuid) : la définition de 20261021140000.

-- ====================================================================================================
-- Partie 3 sur 9 : écrite en 20261228043000_platform_origine_des_contenus.sql.
-- ====================================================================================================

-- Migration : platform_origine_des_contenus
-- Description : l'origine d'un contenu repris d'une autre plateforme (`transfert-d-arborescence.md` § Dates et auteur
-- d'origine) : les dates de création et de modification, et les noms, que la source en donnait. À part des dates et des
-- auteurs d'ici, qui disent toujours le geste réel : l'import, sa date, la personne qui l'a lancé. Un nom d'origine est un
-- texte, jamais relié à un compte ; il ne donne aucun droit. `revision` : celle du contenu une fois repris ; dès qu'il en a
-- une autre, la modification d'origine n'est plus servie, la création reste.
-- Additive au sens de FR-INST-04 : deux tables et deux fonctions nouvelles, aucune ligne réécrite, tout dans `platform`.
-- Portable : Supabase comme Postgres nu.

-- 1. L'origine d'un nœud, puis celle d'une ligne d'un tableau ; chacune part avec son contenu.
CREATE TABLE platform.node_origins (
    node_id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    created_by text,
    updated_by text,
    revision integer NOT NULL,
    taken_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT node_origins_dates_check CHECK (((created_at IS NULL) OR (updated_at IS NULL) OR (created_at <= updated_at))),
    CONSTRAINT node_origins_created_by_check CHECK (((created_by IS NULL) OR ((char_length(created_by) >= 1) AND (char_length(created_by) <= 200) AND (strpos(created_by, '@'::text) = 0)))),
    CONSTRAINT node_origins_updated_by_check CHECK (((updated_by IS NULL) OR ((char_length(updated_by) >= 1) AND (char_length(updated_by) <= 200) AND (strpos(updated_by, '@'::text) = 0))))
);

COMMENT ON TABLE platform.node_origins IS 'Dates et noms d''origine d''un nœud repris d''une autre plateforme, tels que la source les donnait ; jamais un geste fait ici.';

ALTER TABLE ONLY platform.node_origins
    ADD CONSTRAINT node_origins_pkey PRIMARY KEY (node_id);

ALTER TABLE ONLY platform.node_origins
    ADD CONSTRAINT node_origins_node_id_fkey FOREIGN KEY (node_id) REFERENCES platform.nodes(id) ON DELETE CASCADE;

CREATE TABLE platform.row_origins (
    block_id uuid NOT NULL,
    block_state text DEFAULT 'published'::text NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    created_by text,
    updated_by text,
    revision integer NOT NULL,
    taken_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT row_origins_block_state_check CHECK ((block_state = 'published'::text)),
    CONSTRAINT row_origins_dates_check CHECK (((created_at IS NULL) OR (updated_at IS NULL) OR (created_at <= updated_at))),
    CONSTRAINT row_origins_created_by_check CHECK (((created_by IS NULL) OR ((char_length(created_by) >= 1) AND (char_length(created_by) <= 200) AND (strpos(created_by, '@'::text) = 0)))),
    CONSTRAINT row_origins_updated_by_check CHECK (((updated_by IS NULL) OR ((char_length(updated_by) >= 1) AND (char_length(updated_by) <= 200) AND (strpos(updated_by, '@'::text) = 0))))
);

COMMENT ON TABLE platform.row_origins IS 'Dates et noms d''origine d''une ligne de tableau reprise d''une autre plateforme ; `block_state` tient la clé vers `blocks`, une ligne étant toujours publiée.';

ALTER TABLE ONLY platform.row_origins
    ADD CONSTRAINT row_origins_pkey PRIMARY KEY (block_id, block_state);

ALTER TABLE ONLY platform.row_origins
    ADD CONSTRAINT row_origins_block_fkey FOREIGN KEY (block_id, block_state) REFERENCES platform.blocks(id, state) ON DELETE CASCADE;

-- 2. RLS : l'origine se lit avec son contenu ; aucune session ne l'écrit (les deux fonctions ci-dessous seules).
ALTER TABLE platform.node_origins ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.row_origins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS node_origins_select_reader ON platform.node_origins;
CREATE POLICY node_origins_select_reader ON platform.node_origins FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = node_origins.node_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 1)))));

DROP POLICY IF EXISTS row_origins_select_reader ON platform.row_origins;
CREATE POLICY row_origins_select_reader ON platform.row_origins FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM (platform.blocks b
     JOIN platform.nodes n ON ((n.id = b.node_id)))
  WHERE ((b.id = row_origins.block_id) AND (b.state = row_origins.block_state) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 1)))));

GRANT SELECT ON TABLE platform.node_origins TO authenticated;
GRANT SELECT ON TABLE platform.row_origins TO authenticated;

-- 3. L'écriture : par le serveur, pour un administrateur de l'organisation qui écrit le contenu. La création d'origine ne
--    change plus une fois posée ; la modification suit chaque reprise.
CREATE FUNCTION platform.take_over_node(p_node uuid, p_origin jsonb, p_new boolean) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_revision integer;
begin
  select n.revision into v_revision from platform.nodes n
   where n.id = p_node and n.deleted_at is null and platform.is_org_admin(n.org_id)
     and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2;
  if v_revision is null then
    raise exception 'the origin of a content is written by an administrator who can write it' using errcode = '42501';
  end if;
  if p_new then
    insert into platform.node_origins (node_id, created_at, updated_at, created_by, updated_by, revision)
    values (p_node, (p_origin ->> 'created_at')::timestamptz, (p_origin ->> 'updated_at')::timestamptz,
            p_origin ->> 'created_by', p_origin ->> 'updated_by', v_revision)
    on conflict (node_id) do nothing;
    return found;
  end if;
  update platform.node_origins o
     set updated_at = case when o.created_at > (p_origin ->> 'updated_at')::timestamptz then null else (p_origin ->> 'updated_at')::timestamptz end,
         updated_by = p_origin ->> 'updated_by',
         revision = v_revision
   where o.node_id = p_node;
  return found;
end;
$$;

REVOKE ALL ON FUNCTION platform.take_over_node(p_node uuid, p_origin jsonb, p_new boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.take_over_node(p_node uuid, p_origin jsonb, p_new boolean) TO platform_server;

-- `p_rows` : [{ key, new, created_at, updated_at, created_by, updated_by }]. Une ligne reçoit une origine si l'import l'a
-- créée (`new`) ; une ligne déjà là n'en reçoit jamais, celle qui en a une voit sa modification d'origine suivre. Rend les
-- clés des lignes qui portent une origine : l'import nomme les autres.
CREATE FUNCTION platform.take_over_rows(p_node uuid, p_rows jsonb) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_keys text[];
begin
  if not exists (select 1 from platform.nodes n
                  where n.id = p_node and n.kind = 'table' and n.deleted_at is null and platform.is_org_admin(n.org_id)
                    and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2) then
    raise exception 'the origin of a row is written by an administrator who can write its table' using errcode = '42501';
  end if;
  insert into platform.row_origins as o (block_id, created_at, updated_at, created_by, updated_by, revision)
  select b.id, r.created_at, r.updated_at, r.created_by, r.updated_by, b.revision
    from jsonb_to_recordset(p_rows) as r(key text, new boolean, created_at timestamptz, updated_at timestamptz, created_by text, updated_by text)
    join platform.blocks b on b.node_id = p_node and b.state = 'published' and b.type = 'row' and b.key = r.key
   where r.new
      or exists (select 1 from platform.row_origins present where present.block_id = b.id)
  on conflict (block_id, block_state) do update
     set updated_at = case when o.created_at > excluded.updated_at then null else excluded.updated_at end,
         updated_by = excluded.updated_by,
         revision = excluded.revision;
  select coalesce(array_agg(b.key), '{}'::text[]) into v_keys
    from jsonb_to_recordset(p_rows) as r(key text)
    join platform.blocks b on b.node_id = p_node and b.state = 'published' and b.type = 'row' and b.key = r.key
    join platform.row_origins o on o.block_id = b.id and o.block_state = b.state;
  return v_keys;
end;
$$;

REVOKE ALL ON FUNCTION platform.take_over_rows(p_node uuid, p_rows jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.take_over_rows(p_node uuid, p_rows jsonb) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.take_over_rows(uuid, jsonb);
--   drop function platform.take_over_node(uuid, jsonb, boolean);
--   drop table platform.row_origins;
--   drop table platform.node_origins;

-- ====================================================================================================
-- Partie 4 sur 9 : écrite en 20261228165000_platform_liaisons_simultanees.sql.
-- ====================================================================================================

-- Plusieurs personnes branchent leur compte hébergé en même temps (connecteurs et comptes, § Compte de l'hôte et compte
-- rattaché, Les gardes) : le tiers rend au retour l'identifiant du compte qu'il vient de connecter ; la demande encore
-- ouverte d'une autre personne ne refuse donc plus la liaison.
-- 1. `link_hosted_account(demande, identifiant, date, libellé, plafond, nommé)`, la surcharge à un paramètre de plus
--    (corps de 20261215171246, partie 5 de 20261217105132) : `p_named` vrai, l'identifiant est celui que porte
--    l'adresse de retour de cette demande, et les demandes ouvertes des autres ne comptent pas ; faux ou nul, elles refusent comme avant
--    (`ambiguous_candidates`). Toutes les autres gardes restent, `p_named` ou non : demande de l'appelant, ouverte et non
--    échue, siège, identifiant d'une autre personne, date de création. Le serveur dit `p_named`, jamais un client.
-- 2. `link_hosted_account(demande, identifiant, date, libellé, plafond)`, re-versionnée à signature identique : elle
--    appelle la surcharge avec `p_named` faux (un seul corps).
-- Additive : aucune ligne réécrite ; le paquet sans elle échoue au retour de tout branchement hébergé (la surcharge
-- absente) ; un paquet plus ancien avec elle garde son comportement.

CREATE FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer, p_named boolean) RETURNS TABLE(account_id uuid, refusal text)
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
    -- Sans l'identifiant porté par l'adresse de retour de cette demande, la date seule relie le compte à elle : une autre demande
    -- ouverte qu'elle couvre aussi refuse. Nommé, la demande d'une autre personne ne dit rien de ce compte.
    if not coalesce(p_named, false) and exists (select 1 from platform.hosted_link_requests r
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

REVOKE ALL ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer, p_named boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer, p_named boolean) TO platform_server;

-- La version à cinq paramètres reste pour la fenêtre de montée où la migration passe avant le paquet.
CREATE OR REPLACE FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) RETURNS TABLE(account_id uuid, refusal text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select * from platform.link_hosted_account(p_request, p_linked_id, p_created_at, p_label, p_seats_max, false)
$$;

REVOKE ALL ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas la surcharge)
--   link_hosted_account (5 paramètres) : reprendre son corps de 20261217105132_v3_0_0.sql, partie 5 ;
--   drop function platform.link_hosted_account(uuid, text, timestamptz, text, integer, boolean).

-- ====================================================================================================
-- Partie 5 sur 9 : écrite en 20261228180000_platform_compte_reactive_hors_file.sql.
-- ====================================================================================================

-- Un compte relié chez un tiers et réactivé sort de la file des identifiants à supprimer chez le tiers (connecteurs et
-- comptes, § Sièges désignés), comme un compte relié de nouveau (`link_hosted_account`).
-- 1. `keep_hosted_account(compte)`, `security definer`, accordée au rôle du serveur seul, appelée par le service dans la
--    transaction qui réactive le compte, avant de l'écrire : sous le verrou de l'identifiant (7601,
--    `connecteur/identifiant`, celui de `link_hosted_account` et de `queue_hosted_releases`, pris avant la ligne du
--    compte comme par elles), l'identifiant sort de `hosted_releases` si le compte, relu sous le verrou, le porte encore. Rien pour un compte jamais relié, hors de portée de
--    l'appelant, ou dont la personne n'est plus membre de l'organisation : son identifiant reste libéré.
-- 2. Reprise unique : les identifiants en file qu'un compte en usage porte (réactivés avant ce fichier) en sortent.
-- Additive ; le paquet sans elle échoue à la réactivation d'un compte.

CREATE FUNCTION platform.keep_hosted_account(p_account uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_connector text;
  v_linked text;
begin
  select a.connector, a.linked_id into v_connector, v_linked from platform.accounts a
   where a.id = p_account and a.linked_id is not null and a.org_id in (select platform.member_orgs())
     and (a.owner_kind <> 'user'
          or exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id));
  if not found then
    return;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7601, pg_catalog.hashtext(v_connector || '/' || v_linked));
  -- Relu sous le verrou : le compte porte encore cet identifiant.
  delete from platform.hosted_releases h
   where h.connector = v_connector and h.linked_id = v_linked
     and exists (select 1 from platform.accounts a where a.id = p_account and a.connector = v_connector and a.linked_id = v_linked);
end
$$;

REVOKE ALL ON FUNCTION platform.keep_hosted_account(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.keep_hosted_account(p_account uuid) TO platform_server;

-- La reprise, une fois, à l'application.
DELETE FROM platform.hosted_releases h
 WHERE NOT EXISTS (SELECT 1 FROM platform.hosted_ids_released(h.connector, ARRAY[h.linked_id]));

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne l'appelle pas)
--   drop function platform.keep_hosted_account(uuid).

-- ====================================================================================================
-- Partie 6 sur 9 : écrite en 20261228203000_platform_second_facteur_exige.sql.
-- ====================================================================================================

-- Migration : platform_second_facteur_exige
-- Description : une organisation peut exiger un second facteur de toute personne qui y entre
-- (`docs/conception/second-facteur-exige.md`). La base garde l'exigence et qui peut la changer ; la preuve d'un second facteur
-- est lue dans le jeton par le serveur, qui refuse l'entrée (`identityInOrg`). Éteinte partout par défaut.
-- Additive au sens de FR-INST-04 : une table et deux fonctions neuves. Le paquet précédent continue de servir, sans connaître
-- l'exigence : aucune ne se pose avant que toutes les instances servent ce paquet.
-- Portable : Supabase comme Postgres nu.
SET LOCAL lock_timeout = '5s';

-- 1. L'exigence : une ligne par organisation qui l'a posée. Aucune colonne de personne : qui l'a posée ou levée est au journal
--    de l'organisation, écrit dans la même transaction.
CREATE TABLE platform.second_factor_orgs (
    org_id uuid PRIMARY KEY REFERENCES platform.orgs(id) ON DELETE CASCADE,
    required_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE platform.second_factor_orgs ENABLE ROW LEVEL SECURITY;
-- Une lecture fermée : une ligne cachée par la RLS se lirait « rien d'exigé », et ouvrirait. Seule la fonction ci-dessous répond.
CREATE POLICY second_factor_orgs_select_none ON platform.second_factor_orgs FOR SELECT TO authenticated USING (false);
REVOKE ALL ON TABLE platform.second_factor_orgs FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.second_factor_orgs TO authenticated;

-- 2. Depuis quand l'organisation l'exige ; nul : elle ne l'exige pas. Répond à toute session, membre ou non.
CREATE FUNCTION platform.second_factor_since(p_org uuid) RETURNS timestamp with time zone
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select s.required_at from platform.second_factor_orgs s where s.org_id = p_org
$$;
REVOKE ALL ON FUNCTION platform.second_factor_since(p_org uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.second_factor_since(p_org uuid) TO authenticated;

-- 3. Poser ou lever l'exigence, et l'écrire au journal, d'un seul tenant : sans la ligne, rien ne change. Réservée au rôle du
--    serveur, qui a lu la preuve de l'appelant. Un administrateur membre de l'organisation ; jamais une personne de l'équipe
--    plateforme, ni qui a tenu ou accordé un de ses accès. Rend `true` si quelque chose a changé.
CREATE FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_caller uuid := (select auth.uid());
begin
  if p_required is null or v_caller is null
     or not exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = v_caller and m.role = 'admin')
     or exists (select 1 from platform.platform_staff s where s.user_id = v_caller)
     or exists (select 1 from platform.platform_grants g where v_caller in (g.user_id, g.granted_by)) then
    raise exception 'set_second_factor is reserved to an administrator who is a member of the organisation, not of the platform team' using errcode = '42501';
  end if;
  if p_required then
    insert into platform.second_factor_orgs (org_id) values (p_org) on conflict do nothing;
  else
    delete from platform.second_factor_orgs s where s.org_id = p_org;
  end if;
  if not found then
    return false;
  end if;
  insert into platform.journal (org_id, user_id, method, tool)
  values (p_org, v_caller, 'api', case when p_required then 'second factor required' else 'second factor lifted' end);
  return true;
end;
$$;
REVOKE ALL ON FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; les organisations qui l'exigent se rouvrent : les relever avant)
--   drop function platform.set_second_factor(uuid, boolean) ; drop function platform.second_factor_since(uuid) ;
--   drop table platform.second_factor_orgs.

-- ====================================================================================================
-- Partie 7 sur 9 : écrite en 20261229100000_platform_acces_de_l_equipe.sql.
-- ====================================================================================================

-- Migration : platform_acces_de_l_equipe
-- Description : l'accès de l'équipe plateforme à une organisation (`platform_grants`) prend une échéance et un motif, ne
-- donne jamais prise sur les comptes des connecteurs que l'hôte lui ferme, et ne se change plus en place permanente
-- (`docs/conception/acces-de-l-equipe-plateforme.md`).
--   1. `platform_grants.expires_at` : 7 jours par défaut. Les accès déjà ouverts gardent une échéance nulle, donc
--      restent ouverts : ils se datent à part (`oto-platform access date`), jamais par cette migration.
--   2. `platform_orgs` : les organisations de l'équipe plateforme elle-même, marquées par l'outillage seul.
--   3. `staff_closed_connectors` : les connecteurs dont un membre de l'équipe plateforme n'emploie aucun compte chez un
--      client, sauf le sien, sans autre exception. Les connecteurs privés du client qui visent Google s'y ajoutent
--      d'eux-mêmes (`closed_connectors_for`).
--   4. Les invitations : l'équipe plateforme n'invite et ne promeut chez un client que son premier administrateur
--      (`staff_invite_refused`), jamais un collègue.
--   5. L'accès en cours, jugé à chaque appel : échéance comprise, dans les cinq fonctions qui le lisent.
--   6. `open_platform_access` : accorder ou renouveler, motif exigé ; `create_org` avec un motif.
--   7. `claim_org_admin`, `open_entry_gate` et les invitations : l'équipe plateforme ne se fait plus membre d'un client.
--   8. `admin_journal` : lu de l'équipe plateforme seule.
-- Additive au sens de FR-INST-04 : trois tables, une colonne, des fonctions re-versionnées avec leur signature et leurs
-- privilèges. Le paquet précédent continue de servir sur cette base : ses accès neufs prennent l'échéance par défaut.
-- Portable : Supabase comme Postgres nu.
SET LOCAL lock_timeout = '5s';

-- 1. L'échéance. Ajoutée sans défaut, puis le défaut posé : une ligne existante reste nulle. `authenticated` lit la
--    colonne et ne l'écrit pas : aucune session ne prolonge un accès.
ALTER TABLE platform.platform_grants ADD COLUMN IF NOT EXISTS expires_at timestamp with time zone;
ALTER TABLE platform.platform_grants ALTER COLUMN expires_at SET DEFAULT (now() + interval '7 days');
GRANT SELECT(expires_at) ON TABLE platform.platform_grants TO authenticated;

-- 2. Les organisations de l'équipe plateforme. Une table à part, pas une colonne d'`orgs` : un administrateur écrit la
--    ligne de son organisation. L'outillage l'écrit seul, et le journal d'administration dit qui l'a demandé.
CREATE TABLE platform.platform_orgs (
    org_id uuid PRIMARY KEY REFERENCES platform.orgs(id) ON DELETE CASCADE,
    marked_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE platform.platform_orgs ENABLE ROW LEVEL SECURITY;
-- Une lecture fermée, comme le grand livre : aucune session ne lit la table.
CREATE POLICY platform_orgs_select_none ON platform.platform_orgs FOR SELECT TO authenticated USING (false);
REVOKE ALL ON TABLE platform.platform_orgs FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.platform_orgs TO authenticated;

CREATE FUNCTION platform.is_platform_org(p_org uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.platform_orgs o where o.org_id = p_org)
$$;
REVOKE ALL ON FUNCTION platform.is_platform_org(p_org uuid) FROM PUBLIC;

-- 3. Les connecteurs fermés à l'équipe plateforme : une ligne par connecteur, Google le premier. Un connecteur de plus
--    est une ligne de plus.
CREATE TABLE platform.staff_closed_connectors (
    connector text PRIMARY KEY
);
ALTER TABLE platform.staff_closed_connectors ENABLE ROW LEVEL SECURITY;
-- Une lecture fermée, comme le grand livre : aucune session ne lit la table.
CREATE POLICY staff_closed_connectors_select_none ON platform.staff_closed_connectors FOR SELECT TO authenticated USING (false);
REVOKE ALL ON TABLE platform.staff_closed_connectors FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.staff_closed_connectors TO authenticated;
INSERT INTO platform.staff_closed_connectors (connector) VALUES
    ('gmail'), ('google_calendar'), ('google_docs'), ('google_drive'), ('google_search_console'), ('google_sheets'), ('google_slides')
ON CONFLICT DO NOTHING;

-- Qui a quitté l'équipe plateforme : la fermeture des connecteurs le suit, sans quoi une place gardée chez un client lui
-- ouvrirait les comptes partagés le jour de son départ. Écrite par le déclencheur, quelle que soit la voie du retrait ;
-- reprise ici de qui a tenu ou accordé un accès sans être de l'équipe aujourd'hui.
CREATE TABLE platform.former_platform_staff (
    user_id uuid PRIMARY KEY,
    left_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE platform.former_platform_staff ENABLE ROW LEVEL SECURITY;
CREATE POLICY former_platform_staff_select_none ON platform.former_platform_staff FOR SELECT TO authenticated USING (false);
REVOKE ALL ON TABLE platform.former_platform_staff FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.former_platform_staff TO authenticated;
INSERT INTO platform.former_platform_staff (user_id)
  SELECT p.user_id FROM (SELECT user_id FROM platform.platform_grants UNION SELECT granted_by FROM platform.platform_grants) p
   WHERE p.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM platform.platform_staff s WHERE s.user_id = p.user_id)
ON CONFLICT DO NOTHING;

CREATE FUNCTION platform.platform_staff_departure() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'DELETE' or new.user_id is distinct from old.user_id then
    insert into platform.former_platform_staff (user_id) values (old.user_id) on conflict do nothing;
  end if;
  return null;
end;
$$;
REVOKE ALL ON FUNCTION platform.platform_staff_departure() FROM PUBLIC;
CREATE TRIGGER platform_staff_departure AFTER DELETE OR UPDATE ON platform.platform_staff FOR EACH ROW EXECUTE FUNCTION platform.platform_staff_departure();

CREATE FUNCTION platform.was_or_is_staff(p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.platform_staff s where s.user_id = p_user)
      or exists (select 1 from platform.former_platform_staff f where f.user_id = p_user)
$$;
REVOKE ALL ON FUNCTION platform.was_or_is_staff(p_user uuid) FROM PUBLIC;

-- Ce texte porte-t-il une adresse de Google ? Un nom d'hôte exact ou un de ses sous-domaines, casse et point final compris.
CREATE FUNCTION platform.reaches_google(p_addresses text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select coalesce(lower(p_addresses) ~ 'https://([^/ ]*[.])?(google|googleapis|googleusercontent|gmail|youtube)[.]com[.]?(:443)?([/ ]|$)', false)
$$;
REVOKE ALL ON FUNCTION platform.reaches_google(p_addresses text) FROM PUBLIC;

-- Les connecteurs fermés à cette personne dans cette organisation : aucun pour qui n'est ni n'a été de l'équipe plateforme, ou dans une
-- organisation de l'équipe. Comment la personne est entrée n'y change rien. La liste, et les connecteurs privés de l'organisation
-- qui visent Google : une adresse d'une de leurs versions (servie ou passée), ou l'origine gardée avec le secret d'un de
-- leurs comptes, que le service a déjà lue comme une adresse.
CREATE FUNCTION platform.closed_connectors_for(p_org uuid, p_user uuid) RETURNS SETOF text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select c.connector
    from (select s.connector from platform.staff_closed_connectors s
          union
          select p.name from platform.private_connectors p
            join platform.private_connector_versions v on v.private_connector_id = p.id
           where p.org_id = p_org
             and platform.reaches_google(concat_ws(' ', v.document #>> '{connector,base_url}', v.document #>> '{connector,auth,token_url}',
                                                   v.document #>> '{connector,auth,authorize_url}', v.document #>> '{connector,auth,identity,url}'))
          union
          select a.connector from platform.accounts a
            join platform.private_connectors p on p.org_id = a.org_id and p.name = a.connector
           where a.org_id = p_org
             and platform.reaches_google(a.secret_origin)) c
   where platform.was_or_is_staff(p_user)
     and not platform.is_platform_org(p_org)
   order by c.connector
$$;
REVOKE ALL ON FUNCTION platform.closed_connectors_for(p_org uuid, p_user uuid) FROM PUBLIC;

-- La même question pour l'appelant de la session, que lit l'identité.
CREATE FUNCTION platform.my_closed_connectors(p_org uuid) RETURNS SETOF text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.closed_connectors_for(p_org, (select auth.uid()))
$$;
REVOKE ALL ON FUNCTION platform.my_closed_connectors(p_org uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.my_closed_connectors(p_org uuid) TO authenticated;

-- 5. L'accès en cours : ni révoqué, ni échu. Corps d'avant, ce test seul changé ; `account_level_of` ferme en plus les
--    comptes du client (3), avant tout rôle et toute règle de partage.
CREATE OR REPLACE FUNCTION platform.is_org_admin(org uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (select 1 from platform.members m
                  where m.org_id = org and m.user_id = (select auth.uid()) and m.role = 'admin')
      or exists (select 1 from platform.platform_grants g
                   join platform.platform_staff s on s.user_id = g.user_id
                  where g.org_id = org and g.user_id = (select auth.uid()) and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))
$function$;
REVOKE ALL ON FUNCTION platform.is_org_admin(uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION platform.is_org_admin(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION platform.member_orgs()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select m.org_id from platform.members m where m.user_id = (select auth.uid())
  union
  select g.org_id from platform.platform_grants g
    join platform.platform_staff s on s.user_id = g.user_id
   where g.user_id = (select auth.uid()) and g.revoked_at is null and (g.expires_at is null or g.expires_at > now())
$function$;
REVOKE ALL ON FUNCTION platform.member_orgs() FROM PUBLIC;
GRANT ALL ON FUNCTION platform.member_orgs() TO authenticated;

CREATE OR REPLACE FUNCTION platform.node_level_of(p_user uuid, p_org uuid, p_lpath extensions.ltree, p_owner_kind text, p_owner_team uuid, p_owner_user uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := p_user;
  v_kind text := p_owner_kind;
  v_team uuid := p_owner_team;
  v_user uuid := p_owner_user;
  -- profondeur minimale d'une règle comptée : toute la branche pour un contenu de l'organisation, sous la racine
  -- ailleurs, sous le haut de son espace dans un espace personnel
  v_floor int := 0;
  -- une règle d'organisation compte, sauf dans un espace personnel (ADR-014)
  v_org_counts boolean;
  v_depth int;
  v_level int;
  v_team_level int;
  v_org_level int;
begin
  -- les organisations de la personne : `member_orgs()` pour elle
  if v_uid is null or p_org is null or p_lpath is null
     or not (exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = v_uid)
             or exists (select 1 from platform.platform_grants g
                          join platform.platform_staff s on s.user_id = g.user_id
                         where g.org_id = p_org and g.user_id = v_uid and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))) then
    return 0;
  end if;
  -- (1 ter) la personne d'un espace personnel gère ses nœuds avant toute règle, de personne, d'équipe ou d'organisation,
  -- comme ses comptes : partager un dossier de son Privé avec sa propre équipe ne lui retire rien (décidé par Alexis le
  -- 18/12/2026). Son propriétaire est celui du nœud, où qu'il soit rangé ; aucune règle n'est lue, d'où sa place avant
  -- le plancher.
  if v_kind = 'user' and v_user = v_uid then
    return 3;
  end if;
  -- L'espace est écrit sur le nœud (migration 20261210074618) : plus aucun propriétaire ne se lit sur un ancêtre. Dans un
  -- espace personnel, seules comptent les règles posées sur le haut de l'espace (le nœud le moins profond de la suite
  -- d'ancêtres qui portent la même personne, `private/<handle>` pour l'espace d'origine) ou en dessous : une règle posée
  -- plus haut (`private`, la racine, le dossier où un contenu Privé est rangé) n'y ouvre rien et n'en ferme pas le
  -- propriétaire (D5, H61). Règle de la racine (28/10) : hors d'un contenu de l'organisation, une règle de la racine
  -- (profondeur 0) est ignorée.
  if v_kind is not distinct from 'user' then
    select coalesce(max(extensions.nlevel(a.lpath)) + 1, 0) into v_floor
      from platform.nodes a
     where a.org_id = p_org and a.lpath operator(extensions.@>) p_lpath
       and extensions.nlevel(a.lpath) < extensions.nlevel(p_lpath)
       and (a.owner_kind, a.owner_team_id, a.owner_user_id) is distinct from (v_kind, v_team, v_user);
  elsif v_kind is distinct from 'org' then
    v_floor := 1;
  end if;
  v_org_counts := v_kind is distinct from 'user';
  -- (1) administrateur, ou staff avec un accès en cours : gestion, sauf dans un espace personnel
  if v_kind <> 'user'
     and (exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = v_uid and m.role = 'admin')
          or exists (select 1 from platform.platform_grants g
                       join platform.platform_staff s on s.user_id = g.user_id
                      where g.org_id = p_org and g.user_id = v_uid and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))) then
    return 3;
  end if;
  -- (1 bis) un responsable de l'équipe propriétaire (`team_members.role`, E05-S13) : gestion, sauf règle
  -- qui le vise nommément (N7), sous le plancher
  if v_kind = 'team'
     and exists (select 1 from platform.team_members tm
                  where tm.team_id = v_team and tm.user_id = v_uid and tm.role = 'lead')
     and not exists (select 1 from platform.nodes a join platform.access_rules r on r.node_id = a.id
                      where a.org_id = p_org and a.lpath operator(extensions.@>) p_lpath
                        and extensions.nlevel(a.lpath) >= v_floor
                        and r.subject_user_id = v_uid) then
    return 3;
  end if;
  -- (2) le nœud le plus proche (lui compris, sous le plancher) qui porte une règle visant la
  -- personne, ses équipes ou toute l'organisation
  select max(extensions.nlevel(a.lpath)) into v_depth
    from platform.nodes a join platform.access_rules r on r.node_id = a.id
   where a.org_id = p_org and a.lpath operator(extensions.@>) p_lpath
     and extensions.nlevel(a.lpath) >= v_floor
     and (r.subject_user_id = v_uid
          or r.subject_team_id in (select tm.team_id from platform.team_members tm where tm.user_id = v_uid)
          or (r.subject_org and v_org_counts));
  if v_depth is not null then
    -- la règle de la personne l'emporte ; à défaut, le plus haut niveau de ses équipes ; à défaut,
    -- celui de l'organisation, gardé pour l'étape (3)
    select max(platform.level_rank(r.level)) filter (where r.subject_user_id = v_uid),
           max(platform.level_rank(r.level)) filter (where r.subject_team_id in
             (select tm.team_id from platform.team_members tm where tm.user_id = v_uid)),
           max(platform.level_rank(r.level)) filter (where r.subject_org and v_org_counts)
      into v_level, v_team_level, v_org_level
      from platform.nodes a join platform.access_rules r on r.node_id = a.id
     where a.org_id = p_org and a.lpath operator(extensions.@>) p_lpath
       and extensions.nlevel(a.lpath) = v_depth;
    if v_level is not null then
      return v_level;
    end if;
    if v_team_level is not null then
      return v_team_level;
    end if;
  end if;
  -- (3) sans règle de la personne ni de ses équipes : le propriétaire effectif décide, et une règle
  -- d'organisation au plus proche ouvre au-delà ; un espace personnel ne s'ouvre à un autre que par une règle (sa
  -- personne a eu la gestion en (1 ter))
  v_level := case
    when v_kind = 'org' then 1
    when v_kind = 'team' and exists (select 1 from platform.team_members tm
                                      where tm.team_id = v_team and tm.user_id = v_uid and tm.role = 'lead') then 3
    when v_kind = 'team' and exists (select 1 from platform.team_members tm where tm.team_id = v_team and tm.user_id = v_uid) then 2
    else 0
  end;
  return greatest(v_level, coalesce(v_org_level, 0));
end;
$function$;
REVOKE ALL ON FUNCTION platform.node_level_of(uuid,uuid,extensions.ltree,text,uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION platform.account_level_of(p_user uuid, p_account uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org uuid;
  v_kind text;
  v_team uuid;
  v_owner uuid;
  v_connector text;
  v_level int;
  v_team_level int;
  v_org_level int;
begin
  select a.org_id, a.owner_kind, a.owner_team_id, a.owner_user_id, a.connector into v_org, v_kind, v_team, v_owner, v_connector
    from platform.accounts a
   where a.id = p_account;
  -- les organisations de la personne : `member_orgs()` pour elle ; un compte d'ailleurs, ou inconnu, vaut 0
  if p_user is null or v_org is null
     or not (exists (select 1 from platform.members m where m.org_id = v_org and m.user_id = p_user)
             or exists (select 1 from platform.platform_grants g
                          join platform.platform_staff s on s.user_id = g.user_id
                         where g.org_id = v_org and g.user_id = p_user and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))) then
    return 0;
  end if;
  -- la personne d'un compte personnel le gère avant toute règle (`ownsPersonalAccount`)
  if v_kind = 'user' and v_owner = p_user then
    return 4;
  end if;
  -- un compte du client d'un connecteur fermé à l'équipe plateforme : aucun niveau, avant tout rôle et toute règle
  if v_connector in (select c.connector from platform.closed_connectors_for(v_org, p_user) c(connector)) then
    return 0;
  end if;
  -- administrateur, ou équipe plateforme sous un accès en cours : gestion, sauf d'un compte personnel
  if v_kind <> 'user'
     and (exists (select 1 from platform.members m where m.org_id = v_org and m.user_id = p_user and m.role = 'admin')
          or exists (select 1 from platform.platform_grants g
                       join platform.platform_staff s on s.user_id = g.user_id
                      where g.org_id = v_org and g.user_id = p_user and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))) then
    return 4;
  end if;
  -- l'un des responsables de l'équipe propriétaire : gestion, sauf règle qui le nomme sur ce compte (`leadKeepsManage`)
  if v_kind = 'team'
     and exists (select 1 from platform.team_members tm
                  where tm.team_id = v_team and tm.user_id = p_user and tm.role = 'lead')
     and not exists (select 1 from platform.access_rules r
                      where r.account_id = p_account and r.org_id = v_org and r.subject_user_id = p_user) then
    return 4;
  end if;
  -- la règle de la personne l'emporte ; à défaut, le plus haut niveau de ses équipes ; celui de l'organisation, gardé
  -- pour le défaut du propriétaire
  select max(case r.level when 'read' then 1 when 'write' then 2 when 'sensitive' then 3 when 'manage' then 4 else 0 end)
           filter (where r.subject_user_id = p_user),
         max(case r.level when 'read' then 1 when 'write' then 2 when 'sensitive' then 3 when 'manage' then 4 else 0 end)
           filter (where r.subject_team_id in (select tm.team_id from platform.team_members tm where tm.user_id = p_user)),
         max(case r.level when 'read' then 1 when 'write' then 2 when 'sensitive' then 3 when 'manage' then 4 else 0 end)
           filter (where r.subject_org)
    into v_level, v_team_level, v_org_level
    from platform.access_rules r
   where r.account_id = p_account and r.org_id = v_org;
  if v_level is not null then
    return v_level;
  end if;
  if v_team_level is not null then
    return v_team_level;
  end if;
  -- sans règle de la personne ni de ses équipes : le propriétaire décide (`accountOwnerDefault`), et une règle
  -- d'organisation ouvre au-delà
  return greatest(case
    when v_kind = 'org' then 1
    when v_kind = 'team' and exists (select 1 from platform.team_members tm
                                      where tm.team_id = v_team and tm.user_id = p_user and tm.role = 'lead') then 4
    when v_kind = 'team' and exists (select 1 from platform.team_members tm where tm.team_id = v_team and tm.user_id = p_user) then 3
    else 0
  end, coalesce(v_org_level, 0));
end;
$function$;
REVOKE ALL ON FUNCTION platform.account_level_of(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION platform.open_entry_gate(p_org uuid, p_user uuid, p_email text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p_email is not null
     and position('@' in p_email) > 1
     and exists (
       select 1 from platform.orgs o
        where o.id = p_org
          and (o.settings -> 'open_entry' ->> 'enabled') = 'true'
          and jsonb_typeof(o.settings -> 'open_entry' -> 'email_domains') = 'array'
          and (o.settings -> 'open_entry' -> 'email_domains') ? split_part(p_email, '@', 2))
     and not exists (select 1 from platform.platform_staff s
                      where (s.user_id = p_user or s.email = p_email) and not platform.is_platform_org(p_org))
     and (p_user is null or (
           not exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = p_user)
       and not exists (select 1 from platform.member_exclusions x where x.org_id = p_org and x.user_id = p_user)
       and not exists (select 1 from platform.platform_grants g
                         join platform.platform_staff s on s.user_id = g.user_id
                        where g.org_id = p_org and g.user_id = p_user and g.revoked_at is null and (g.expires_at is null or g.expires_at > now()))))
$function$;
REVOKE ALL ON FUNCTION platform.open_entry_gate(uuid,uuid,text) FROM PUBLIC;

-- 6. Accorder ou renouveler un accès, en un geste : l'accès en cours ou échu est clos à la date du jour, un neuf est
--    ouvert pour 7 jours avec son motif. Le droit se juge avant la clôture : on renouvelle ainsi le sien. Réservé à
--    l'équipe plateforme qui administre l'organisation, comme la policy d'insertion.
CREATE FUNCTION platform.open_platform_access(p_org uuid, p_user uuid, p_reason text) RETURNS TABLE(id uuid, granted_at timestamp with time zone, expires_at timestamp with time zone, renewed boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_caller uuid := (select auth.uid());
  v_closed integer;
begin
  if v_caller is null or not platform.is_staff() or not platform.is_org_admin(p_org) then
    raise exception 'open_platform_access is reserved to platform team members who administer this organisation' using errcode = '42501';
  end if;
  if not exists (select 1 from platform.platform_staff s where s.user_id = p_user) then
    raise exception 'the access goes to a member of the platform team' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'a platform access needs a reason' using errcode = '22023';
  end if;
  update platform.platform_grants g set revoked_at = now(), revoked_by = v_caller
   where g.org_id = p_org and g.user_id = p_user and g.revoked_at is null;
  get diagnostics v_closed = row_count;
  return query
    insert into platform.platform_grants as n (org_id, user_id, granted_by, reason)
    values (p_org, p_user, v_caller, btrim(p_reason))
    returning n.id, n.granted_at, n.expires_at, v_closed > 0;
end;
$$;
REVOKE ALL ON FUNCTION platform.open_platform_access(p_org uuid, p_user uuid, p_reason text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.open_platform_access(p_org uuid, p_user uuid, p_reason text) TO authenticated;

-- La création avec le motif de l'accès qu'elle ouvre. `p_reason` n'a pas de défaut : un appel à quatre arguments reste
-- celui de la fonction d'avant, que le paquet précédent appelle encore.
CREATE FUNCTION platform.create_org(p_name text, p_slug text, p_prefix text, p_hosts text[], p_reason text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
begin
  if nullif(btrim(p_reason), '') is null then
    raise exception 'a platform access needs a reason' using errcode = '22023';
  end if;
  v_org := platform.create_org(p_name, p_slug, p_prefix, p_hosts);
  update platform.platform_grants g set reason = btrim(p_reason)
   where g.org_id = v_org and g.user_id = (select auth.uid());
  return v_org;
end;
$$;
REVOKE ALL ON FUNCTION platform.create_org(p_name text, p_slug text, p_prefix text, p_hosts text[], p_reason text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.create_org(p_name text, p_slug text, p_prefix text, p_hosts text[], p_reason text) TO authenticated;

-- 7. Une place chez un client ne se prend plus : l'appelant de l'équipe plateforme, ou un collègue (par son identifiant
--    ou son email), dans une organisation qui n'est pas celle de l'équipe.
CREATE FUNCTION platform.staff_seat_refused(p_org uuid, p_user uuid, p_email text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.is_staff() and not platform.is_platform_org(p_org)
     and exists (select 1 from platform.platform_staff s where s.user_id = p_user or s.email = lower(btrim(p_email)))
$$;
REVOKE ALL ON FUNCTION platform.staff_seat_refused(p_org uuid, p_user uuid, p_email text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_seat_refused(p_org uuid, p_user uuid, p_email text) TO authenticated;

-- 4. Quelqu'un du client : l'équipe plateforme n'invite et ne promeut que son premier administrateur, un seul à la fois. Dès
--    qu'un administrateur est en place (hors équipe, présente ou passée) ou invité, le reste se demande à lui.
CREATE FUNCTION platform.staff_invite_refused(p_org uuid, p_email text, p_role text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.is_staff() and not platform.is_platform_org(p_org)
     and (p_role is distinct from 'admin'
          or exists (select 1 from platform.members m
                      where m.org_id = p_org and m.role = 'admin' and not platform.was_or_is_staff(m.user_id))
          or exists (select 1 from platform.invitations i
                      where i.org_id = p_org and i.role = 'admin' and i.email is distinct from lower(btrim(p_email))
                        and i.accepted_at is null and i.declined_at is null and i.revoked_at is null
                        and (i.expires_at is null or i.expires_at > now())))
$$;
REVOKE ALL ON FUNCTION platform.staff_invite_refused(p_org uuid, p_email text, p_role text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_invite_refused(p_org uuid, p_email text, p_role text) TO authenticated;

-- Le dernier administrateur du client, collègues présents ou passés non comptés : l'équipe plateforme ne le retire ni ne le
-- rétrograde, sans quoi elle en nommerait un autre à sa place.
CREATE FUNCTION platform.staff_last_admin_refused(p_org uuid, p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.is_staff() and not platform.is_platform_org(p_org) and not platform.was_or_is_staff(p_user)
     and exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = p_user and m.role = 'admin')
     and not exists (select 1 from platform.members m
                      where m.org_id = p_org and m.user_id <> p_user and m.role = 'admin' and not platform.was_or_is_staff(m.user_id))
$$;
REVOKE ALL ON FUNCTION platform.staff_last_admin_refused(p_org uuid, p_user uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_last_admin_refused(p_org uuid, p_user uuid) TO authenticated;

CREATE FUNCTION platform.invitations_staff() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if platform.staff_seat_refused(new.org_id, null, new.email) then
    raise exception 'staff_seat: only an administrator of the client invites a member of the platform team' using errcode = '42501';
  end if;
  if platform.staff_invite_refused(new.org_id, new.email, new.role) then
    raise exception 'staff_invite: the platform team only invites the first administrator of a client' using errcode = '42501';
  end if;
  return new;
end;
$$;
REVOKE ALL ON FUNCTION platform.invitations_staff() FROM PUBLIC;
CREATE TRIGGER invitations_staff BEFORE INSERT ON platform.invitations FOR EACH ROW EXECUTE FUNCTION platform.invitations_staff();

CREATE OR REPLACE FUNCTION platform.claim_org_admin(p_org uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_claims jsonb := coalesce((select auth.jwt()), '{}'::jsonb);
  v_email text := lower(nullif(btrim(v_claims ->> 'email'), ''));
  v_name text := nullif(btrim(coalesce(v_claims -> 'user_metadata' ->> 'full_name',
                                       v_claims -> 'user_metadata' ->> 'name',
                                       v_claims ->> 'name')), '');
  v_user uuid := (select auth.uid());
begin
  if v_user is null or v_email is null or p_org is null or not platform.is_staff() or not platform.is_org_admin(p_org) then
    raise exception 'claim_org_admin is reserved to platform team members who administer this organisation' using errcode = '42501';
  end if;
  if not platform.is_platform_org(p_org) then
    raise exception 'staff_seat: a platform team member takes no seat in the organisation of a client' using errcode = '42501';
  end if;
  return platform.seat_org_admin(p_org, v_user, v_email, v_name);
end;
$_$;
REVOKE ALL ON FUNCTION platform.claim_org_admin(p_org uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION platform.claim_org_admin(p_org uuid) TO authenticated;

-- La même règle pour une écriture directe dans `members` sous la session d'un collègue, qu'aucun service ne fait : la
-- policy juge l'ajout ; le déclencheur, qui voit la ligne d'avant, juge la promotion et le changement de personne ou
-- d'organisation, laisse retirer le rôle `admin` à un collègue, et protège le dernier administrateur du client, retrait compris.
DROP POLICY IF EXISTS members_insert_admin ON platform.members;
CREATE POLICY members_insert_admin ON platform.members FOR INSERT TO authenticated WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_org_admin(org_id) AND (NOT platform.staff_seat_refused(org_id, user_id, email)) AND (NOT platform.staff_invite_refused(org_id, email, role))));

CREATE FUNCTION platform.members_staff_seat() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (tg_op = 'DELETE' or new.user_id is distinct from old.user_id or new.org_id is distinct from old.org_id or new.role is distinct from 'admin')
     and platform.staff_last_admin_refused(old.org_id, old.user_id) then
    raise exception 'staff_last_admin: the platform team neither removes nor demotes the last administrator of a client' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if new.user_id is distinct from old.user_id or new.org_id is distinct from old.org_id
     or (new.role = 'admin' and old.role is distinct from 'admin') then
    if platform.staff_seat_refused(new.org_id, new.user_id, new.email) then
      raise exception 'staff_seat: a platform team member takes no seat in the organisation of a client' using errcode = '42501';
    end if;
    if platform.staff_invite_refused(new.org_id, new.email, new.role) then
      raise exception 'staff_invite: the platform team only names the first administrator of a client' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
REVOKE ALL ON FUNCTION platform.members_staff_seat() FROM PUBLIC;
CREATE TRIGGER members_staff_seat BEFORE UPDATE OR DELETE ON platform.members FOR EACH ROW EXECUTE FUNCTION platform.members_staff_seat();

-- Oublier une personne efface aussi la trace de son départ de l'équipe.
CREATE OR REPLACE FUNCTION platform.forget_user(p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;
REVOKE ALL ON FUNCTION platform.forget_user(uuid) FROM PUBLIC;

-- 8. Le journal d'administration porte les motifs et les arguments de l'équipe plateforme : il
--    ne se lit que d'elle, en base comme dans les outils.
DROP POLICY IF EXISTS admin_journal_select_staff_admin ON platform.admin_journal;
CREATE POLICY admin_journal_select_staff_admin ON platform.admin_journal FOR SELECT TO authenticated USING (platform.is_staff());

-- Le second facteur exigé (`20261228203000`) : l'équipe plateforme, présente ou passée, ne le change pas chez un client ; dans ses
-- propres organisations, si. Même corps par ailleurs.
CREATE OR REPLACE FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_caller uuid := (select auth.uid());
begin
  if p_required is null or v_caller is null
     or not exists (select 1 from platform.members m where m.org_id = p_org and m.user_id = v_caller and m.role = 'admin')
     or (platform.was_or_is_staff(v_caller) and not platform.is_platform_org(p_org)) then
    raise exception 'set_second_factor is reserved to an administrator who is a member of the organisation, not of the platform team' using errcode = '42501';
  end if;
  if p_required then
    insert into platform.second_factor_orgs (org_id) values (p_org) on conflict do nothing;
  else
    delete from platform.second_factor_orgs s where s.org_id = p_org;
  end if;
  if not found then
    return false;
  end if;
  insert into platform.journal (org_id, user_id, method, tool)
  values (p_org, v_caller, 'api', case when p_required then 'second factor required' else 'second factor lifted' end);
  return true;
end;
$$;
REVOKE ALL ON FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.set_second_factor(p_org uuid, p_required boolean) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   set_second_factor : le corps de 20261228203000, avant de retirer was_or_is_staff et is_platform_org ;
--   policy admin_journal_select_staff_admin : celle de 20260928100000_platform_base_v1.sql ;
--   claim_org_admin : le corps de 20261014090000 ; open_entry_gate : 20261003090000 ; account_level_of : 20261218100938 ;
--   node_level_of : 20261028090000 ; is_org_admin, member_orgs : 20260928100000 ;
--   members_insert_admin : celle de 20261020190000 ; forget_user : 20261217105132 ;
--   drop trigger members_staff_seat on platform.members ; drop function platform.members_staff_seat() ;
--   drop trigger platform_staff_departure on platform.platform_staff ; drop function platform.platform_staff_departure() ;
--   drop function platform.staff_seat_refused(uuid, uuid, text), platform.create_org(text, text, text, text[], text),
--     platform.open_platform_access(uuid, uuid, text), platform.my_closed_connectors(uuid),
--     platform.closed_connectors_for(uuid, uuid), platform.reaches_google(text), platform.staff_last_admin_refused(uuid, uuid) ;
--   drop trigger invitations_staff on platform.invitations ;
--   drop function platform.invitations_staff(), platform.staff_invite_refused(uuid, text, text) ;
--   drop function platform.was_or_is_staff(uuid) ; drop table platform.former_platform_staff ;
--   drop table platform.staff_closed_connectors ;
--   drop function platform.is_platform_org(uuid) ; drop table platform.platform_orgs ;
--   alter table platform.platform_grants drop column expires_at.

-- ====================================================================================================
-- Partie 8 sur 9 : écrite en 20261229100500_platform_equipe_dans_les_membres.sql.
-- ====================================================================================================

-- Migration : platform_equipe_dans_les_membres
-- Description : les membres d'une organisation qui sont de l'équipe plateforme, pour que la liste des membres le dise à tous
-- (`docs/conception/acces-de-l-equipe-plateforme.md` § La mention dans la liste des membres). `platform_staff` ne se lit que
-- de l'équipe : la fonction n'en rend que les membres de cette organisation, à qui en est.
-- Additive au sens de FR-INST-04 : une fonction neuve, aucun droit changé. Le paquet précédent ne l'appelle pas.
-- Portable : Supabase comme Postgres nu.
SET LOCAL lock_timeout = '5s';

-- Dans une organisation de l'équipe elle-même (`platform_orgs`), personne : la mention n'y apprendrait rien.
CREATE FUNCTION platform.staff_among_members(p_org uuid) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select m.user_id from platform.members m
    join platform.platform_staff s on s.user_id = m.user_id
   where m.org_id = p_org and p_org in (select platform.member_orgs()) and not platform.is_platform_org(p_org)
$$;
REVOKE ALL ON FUNCTION platform.staff_among_members(p_org uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_among_members(p_org uuid) TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.staff_among_members(uuid).

-- ====================================================================================================
-- Partie 9 sur 9 : écrite en 20261229101000_platform_dossier_d_equipe.sql.
-- ====================================================================================================

-- Migration : platform_dossier_d_equipe
-- Description : une équipe désigne son dossier par son identifiant (`teams.root_node_id`), au lieu d'être retrouvée par
-- l'adresse `<slug>` (`noeuds-et-arbre.md`, #445). Aucune adresse, aucun droit ne change : le dossier de chaque équipe est
-- celui d'aujourd'hui. Seule la base écrit la colonne, à la naissance du dossier ; une session la lit.
-- Quatre fonctions re-versionnées (mêmes signatures, mêmes privilèges) lisent le dossier par cette colonne : `is_context_path`,
-- `nodes_gesture_guard`, `teams_tree_cleanup`, `erase_team_trash` ; `nodes_guard` reconnaît un Contexte à son genre.
-- S'arrête sans rien écrire si une équipe n'a pas son dossier à son adresse.
-- Additive au sens de FR-INST-04 : une colonne, sa clé et un déclencheur neufs, tout dans `platform` ; le paquet précédent
-- marche avec. Portable : Supabase comme Postgres nu.

-- 1. La colonne. La clé est différée, comme `nodes.owner_team_id` : une équipe et son dossier partent dans la même
--    transaction, et le dossier d'une équipe vivante ne se supprime pas.
alter table platform.teams add column root_node_id uuid;

update platform.teams t set root_node_id = n.id
  from platform.nodes n
 where n.org_id = t.org_id and n.path = t.slug and n.owner_kind = 'team' and n.owner_team_id = t.id;

do $$
declare
  v_missing int;
begin
  select count(*) into v_missing from platform.teams where root_node_id is null;
  if v_missing > 0 then
    raise exception '% team(s) without their own folder at the path of their slug: repair them before this migration', v_missing;
  end if;
end;
$$;

alter table platform.teams
  add constraint teams_root_node_id_key unique (root_node_id),
  add constraint teams_root_node_id_fkey foreign key (root_node_id) references platform.nodes(id) deferrable initially deferred;

comment on column platform.teams.root_node_id is 'Le dossier de l''équipe ; nul seulement tant que ce dossier n''est pas né (`teams_root_sync`).';

-- Une session lit la colonne avec la table et ne l'écrit jamais : l'insertion, ouverte à toute la table, se fait colonne par
-- colonne, sans elle (la modification l'était déjà).
revoke insert on platform.teams from authenticated;
grant insert (id, org_id, slug, name, lead_user_id, created_at) on platform.teams to authenticated;

-- 2. Le dossier né, son équipe le désigne : à la création d'une équipe (`teams_tree_sync`) comme à l'import d'une
--    organisation, qui insère les équipes avant l'arbre. Avant l'insertion, pour que le Contexte inséré ensuite, dans la
--    même instruction au besoin, soit reconnu (`is_context_path`) ; la clé différée attend le nœud.
create function platform.teams_root_sync() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  update platform.teams t set root_node_id = new.id
   where t.id = new.owner_team_id and t.org_id = new.org_id and t.slug = new.path and t.root_node_id is null;
  return new;
end;
$$;

revoke all on function platform.teams_root_sync() from public;

create trigger teams_root_sync before insert on platform.nodes
  for each row when (new.owner_kind = 'team') execute function platform.teams_root_sync();

-- 3. Le chemin d'un Contexte d'équipe : sous le dossier de l'équipe.
create or replace function platform.is_context_path(p_org uuid, p_path text) returns boolean
    language sql stable
    set search_path to ''
    as $$
  select p_path = 'contexte'
      or p_path ~ '^private/[a-z0-9_]+/contexte$'
      or exists (select 1 from platform.teams t join platform.nodes f on f.id = t.root_node_id
                  where t.org_id = p_org and p_path = f.path || '/contexte')
$$;

revoke all on function platform.is_context_path(uuid, text) from public;
grant execute on function platform.is_context_path(uuid, text) to authenticated;

-- 4. Un Contexte ne bouge pas, ni donc le dossier qui le porte. Corps de `20260928120000` ; reconnu par son genre : pendant le
--    déplacement de son dossier, l'adresse du dossier est déjà la nouvelle, et la sienne ne serait plus celle d'un Contexte.
create or replace function platform.nodes_guard() returns trigger
    language plpgsql
    set search_path to ''
    as $$
declare
  v_api boolean := current_user = 'authenticated';
  v_parent_id uuid;
  v_parent_org uuid;
  v_parent_path text;
  v_parent_parent uuid;
  v_segment text;
  v_expected text;
begin
  if not coalesce(new.path ~ '^[a-z0-9_]+(/[a-z0-9_]+)*$', false) then
    raise exception 'path segments must match [a-z0-9_]' using errcode = '23514';
  end if;
  if char_length(new.path) > 1000 then
    raise exception 'path must hold at most 1000 characters' using errcode = '23514';
  end if;

  if v_api and (tg_op = 'INSERT' or new.parent_id is distinct from old.parent_id
                or new.path <> old.path) then
    perform pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(new.org_id::text));
  end if;

  if tg_op = 'UPDATE' then
    if new.org_id <> old.org_id then
      raise exception 'org_id is immutable' using errcode = '23514';
    end if;
    if new.kind <> old.kind and (old.kind = 'table' or new.kind = 'table') then
      raise exception 'a table does not change kind' using errcode = '23514';
    end if;
    if old.path = 'private' and (new.parent_id is distinct from old.parent_id or new.path <> old.path) then
      raise exception 'the private folder does not move' using errcode = '23514';
    end if;
    if new.path <> old.path and old.kind = 'context' then
      raise exception 'a Contexte node does not move' using errcode = '23514';
    end if;
    if v_api and new.created_by is distinct from old.created_by then
      raise exception 'created_by is immutable' using errcode = '42501';
    end if;
  end if;

  -- ADR-011 § 1 : `context` est le genre des nœuds Contexte, et d'eux seuls. Une page créée au
  -- chemin d'un Contexte le devient.
  if tg_op = 'INSERT' and new.kind = 'page' and platform.is_context_path(new.org_id, new.path) then
    new.kind := 'context';
  end if;
  if (tg_op = 'INSERT' or new.kind <> old.kind or new.path <> old.path)
     and (new.kind = 'context') <> platform.is_context_path(new.org_id, new.path) then
    raise exception 'kind context is the kind of Contexte nodes, and of them only' using errcode = '23514';
  end if;

  if new.parent_id is not null and (tg_op = 'INSERT' or new.parent_id is distinct from old.parent_id
                                    or (v_api and new.path <> old.path)) then
    select p.id, p.org_id, p.path, p.parent_id
      into v_parent_id, v_parent_org, v_parent_path, v_parent_parent
      from platform.nodes p where p.id = new.parent_id;
    if v_parent_id is null or v_parent_org <> new.org_id then
      raise exception 'parent not found in this organization' using errcode = '23503';
    end if;
    v_segment := regexp_replace(new.path, '^.*/', '');
    v_expected := case when v_parent_parent is null then v_segment
                       else v_parent_path || '/' || v_segment end;
    if new.path <> v_expected then
      raise exception 'path must be % under its parent', v_expected using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and exists (select 1 from platform.nodes d
                                     where d.id = new.parent_id
                                       and d.lpath operator(extensions.<@) old.lpath) then
      raise exception 'a node cannot move under itself' using errcode = '23514';
    end if;
    if v_parent_path = 'private' and not coalesce(
         new.owner_kind = 'user'
         and v_segment = (select m.profile ->> 'handle' from platform.members m
                           where m.org_id = new.org_id and m.user_id = new.owner_user_id), false) then
      raise exception 'private/<handle> is the personal space of the member with that handle'
        using errcode = '23514';
    end if;
  end if;

  if tg_op = 'INSERT' or (new.owner_kind, new.owner_team_id, new.owner_user_id)
                         is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id) then
    if new.owner_kind = 'team' and not exists (
         select 1 from platform.teams t where t.id = new.owner_team_id and t.org_id = new.org_id) then
      raise exception 'owner team must belong to the organization' using errcode = '23503';
    end if;
    if new.owner_kind = 'user' and not exists (
         select 1 from platform.members m where m.user_id = new.owner_user_id and m.org_id = new.org_id) then
      raise exception 'owner must be a member of the organization' using errcode = '23503';
    end if;
  end if;

  -- Tâche M18b (HN-E08S06-17) : le propriétaire d'un espace personnel ne change que pour la personne
  -- du handle, même message qu'à l'insertion et au déplacement, pour tout rôle. L'espace est le nœud
  -- dont le parent est `private` ; un nœud plus bas n'est pas visé (H71).
  if tg_op = 'UPDATE' and (new.owner_kind, new.owner_team_id, new.owner_user_id)
                          is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id)
     and exists (select 1 from platform.nodes p where p.id = new.parent_id and p.path = 'private')
     and not coalesce(
       new.owner_kind = 'user'
       and regexp_replace(new.path, '^.*/', '') = (select m.profile ->> 'handle' from platform.members m
                                                   where m.org_id = new.org_id and m.user_id = new.owner_user_id), false) then
    raise exception 'private/<handle> is the personal space of the member with that handle'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function platform.nodes_guard() from public;

-- 5. Donner un contenu à une équipe : l'écriture sur son dossier. Corps de `20261222080758`, le dossier par sa clé.
create or replace function platform.nodes_gesture_guard() returns trigger
    language plpgsql
    set search_path to ''
    as $$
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
    -- (18/12/2026) un nœud d'un espace personnel ne change de propriétaire que sous la session de sa personne, qui le
    -- gère avant toute règle ; une règle de gestion ne suffit pas.
    if old.owner_kind = 'user'
       and (new.owner_kind, new.owner_team_id, new.owner_user_id) is distinct from (old.owner_kind, old.owner_team_id, old.owner_user_id)
       and old.owner_user_id is distinct from (select auth.uid()) then
      raise exception 'platform.nodes: the owner of % changes only under the session of the person of its private space', old.path
        using errcode = '42501';
    end if;
    -- (18/12/2026, décidé par JB, issue #415 ; remplace la règle provisoire d'Alexis du même jour) le Privé d'une autre
    -- personne : un nœud rangé dans le Privé de sa personne (le haut de son espace, `node_owner`, est `private/<handle>`)
    -- n'en sort que sous la session de cette personne ; une autre personne ne l'y déplace que vers un nœud du même Privé,
    -- de la même personne, et en gérant l'ancien et le nouveau parent. Rangé hors de ce Privé, le lieu décide : rien de
    -- plus que les autres gestes de cette garde.
    if old.owner_kind = 'user'
       and new.parent_id is distinct from old.parent_id
       and old.owner_user_id is distinct from (select auth.uid())
       and exists (select 1 from platform.node_owner(old.id) o join platform.nodes t on t.id = o.owner_node_id
                    where t.path ~ '^private/[^/]+$') then
      if not exists (
           select 1 from platform.nodes np join platform.nodes op on op.id = old.parent_id
            where np.id = new.parent_id
              and np.owner_kind = 'user' and np.owner_user_id = old.owner_user_id
              and exists (select 1 from platform.node_owner(np.id) o join platform.nodes t on t.id = o.owner_node_id
                           where t.path ~ '^private/[^/]+$')
              and platform.node_level_for(op.org_id, op.lpath, op.owner_kind, op.owner_team_id, op.owner_user_id) >= 3
              and platform.node_level_for(np.org_id, np.lpath, np.owner_kind, np.owner_team_id, np.owner_user_id) >= 3) then
        raise exception 'platform.nodes: % leaves the private space of its person only under her session, and moves inside it only by who manages both folders', old.path
          using errcode = '42501';
      end if;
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
            where p.org_id = old.org_id and p.id = t.root_node_id and p.owner_kind = 'team' and p.owner_team_id = t.id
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
    -- (18/12/2026, décision d'Alexis) ranger parmi ses frères, c'est changer l'ordre du dossier : la position change par
    -- qui écrit le parent, pour le nœud rangé comme pour chaque frère renuméroté ; la gestion du nœud n'y suffit pas. Un
    -- nœud sans parent n'a pas de frères et ne se range pas (`placeNode` le refuse).
    if new.position is distinct from old.position
       and not exists (select 1 from platform.nodes p
                        where p.id = new.parent_id
                          and platform.node_level_for(p.org_id, p.lpath, p.owner_kind, p.owner_team_id, p.owner_user_id) >= 2) then
      raise exception 'platform.nodes: placing % among its siblings needs the level 2 on its parent', old.path
        using errcode = '42501';
    end if;
    return new;
  end if;
  for v_row in
    select n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id, n.path,
           case when exists (select 1 from old_rows po join new_rows pn on pn.id = po.id
                              where po.id = o.parent_id and (pn.deleted_at is null) <> (po.deleted_at is null))
                -- (19/12/2026, décidé par JB) un contenu Privé d'une autre personne rangé hors de son Privé part avec
                -- son dossier sans être lu : sa personne le retrouve dans sa corbeille.
                then case when n.deleted_at is not null
                           and not (n.owner_kind = 'user' and n.owner_user_id is distinct from (select auth.uid())
                                    and not exists (select 1 from platform.node_owner(n.id) w join platform.nodes t on t.id = w.owner_node_id
                                                     where t.path ~ '^private/[^/]+$'))
                          then 1 else 0 end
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

revoke all on function platform.nodes_gesture_guard() from public;

-- 6. L'équipe supprimée emporte son dossier et son Contexte, quand il n'y a rien d'autre.
create or replace function platform.teams_tree_cleanup() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_folder uuid;
  v_lpath extensions.ltree;
begin
  if not exists (select 1 from platform.orgs o where o.id = old.org_id) then
    return old;
  end if;
  select n.id, n.lpath into v_folder, v_lpath from platform.nodes n
   where n.id = old.root_node_id and n.org_id = old.org_id and n.owner_team_id = old.id;
  if v_folder is null then
    return old;
  end if;
  if (select count(*) from platform.nodes d
       where d.org_id = old.org_id and d.lpath operator(extensions.<@) v_lpath) = 2
     and exists (select 1 from platform.nodes c
                  where c.parent_id = v_folder and c.kind = 'context') then
    -- le Contexte seul, puis le dossier
    delete from platform.nodes where parent_id = v_folder;
    delete from platform.nodes where id = v_folder;
  end if;
  return old;
end;
$$;

revoke all on function platform.teams_tree_cleanup() from public;

-- 7. Les pages d'une équipe à la corbeille. Corps de `20261225084500`, le dossier par sa clé.
create or replace function platform.erase_team_trash(p_org uuid, p_team uuid) returns uuid[]
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_folder text;
  v_scope uuid[];
  v_gone uuid[];
  v_page record;
  v_space record;
  v_base text;
  v_path text;
  v_rank int;
  v_files uuid[];
begin
  if not platform.is_org_admin(p_org) then
    raise exception 'the trashed pages of a team are erased by an administrator of its organisation' using errcode = '42501';
  end if;
  select f.path into v_folder
    from platform.teams t left join platform.nodes f on f.id = t.root_node_id
   where t.id = p_team and t.org_id = p_org;
  if not found then
    raise exception 'no team % in this organisation', p_team using errcode = 'P0002';
  end if;
  -- Le verrou de l'arbre, comme une création, un déplacement ou une mise à la corbeille.
  perform pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(p_org::text));

  with roots as (
    select r.path from platform.nodes r
     where r.org_id = p_org and r.deleted_at is not null
       and (r.owner_team_id = p_team or starts_with(r.path, v_folder || '/'))
  )
  select coalesce(array_agg(n.id), '{}'::uuid[]),
         coalesce(array_agg(n.id) filter (where n.owner_kind <> 'user'), '{}'::uuid[])
    into v_scope, v_gone
    from platform.nodes n
   where n.org_id = p_org and n.deleted_at is not null
     and n.parent_id is not null and n.path <> 'private' and not platform.is_context_path(n.org_id, n.path)
     and exists (select 1 from roots where n.path = roots.path or starts_with(n.path, roots.path || '/'));

  -- Les pages Privées quittent l'équipe avant l'effacement, la plus profonde d'abord : une page rangée sous celle d'une
  -- autre personne en est sortie avant que celle-ci bouge. Une sous-page de la même personne suit sa page.
  for v_page in
    select n.id, n.owner_user_id, regexp_replace(n.path, '^.*/', '') as segment
      from platform.nodes n join platform.nodes p on p.id = n.parent_id
     where n.id = any (v_scope) and n.owner_kind = 'user'
       and not (p.id = any (v_scope) and p.owner_kind = 'user' and p.owner_user_id = n.owner_user_id)
     order by extensions.nlevel(n.lpath) desc, n.path
  loop
    select s.id, s.path into v_space
      from platform.nodes s join platform.nodes f on f.id = s.parent_id
     where s.org_id = p_org and f.path = 'private' and s.deleted_at is null
       and s.owner_kind = 'user' and s.owner_user_id = v_page.owner_user_id
     order by s.created_at desc, s.path limit 1;
    if v_space.id is null then
      raise exception 'the owner of a trashed private page has no personal space in this organisation' using errcode = 'P0002';
    end if;
    -- Le premier chemin libre, comme `freePath` (`server/nodes/segments.ts`) : ni un nœud, ni l'ancien chemin d'un autre.
    v_base := v_space.path || '/' || v_page.segment;
    v_path := v_base;
    v_rank := 1;
    while exists (select 1 from platform.nodes o where o.org_id = p_org and o.path = v_path and o.id <> v_page.id)
       or exists (select 1 from platform.node_aliases a where a.org_id = p_org and a.old_path = v_path and a.node_id <> v_page.id)
    loop
      v_rank := v_rank + 1;
      v_path := v_base || '_' || v_rank;
    end loop;
    update platform.nodes set parent_id = v_space.id, path = v_path where id = v_page.id;
  end loop;

  with gone as (
    delete from platform.nodes n where n.id = any (v_gone) returning n.id
  ), gone_files as (
    delete from platform.files f where f.org_id = p_org and f.node_id in (select gone.id from gone)
    returning f.id
  )
  select coalesce(array_agg(gone_files.id), '{}'::uuid[]) into v_files from gone_files;
  return v_files;
end;
$$;

revoke all on function platform.erase_team_trash(uuid, uuid) from public;
grant execute on function platform.erase_team_trash(uuid, uuid) to authenticated;

-- Rollback : rejouer `is_context_path` (`20260928120000`), `nodes_guard` (`20260928120000`), `nodes_gesture_guard` (`20261222080758`), `teams_tree_cleanup`
-- (ligne de base) et `erase_team_trash` (`20261225084500`), puis
--   drop trigger teams_root_sync on platform.nodes;
--   drop function platform.teams_root_sync();
--   grant insert on platform.teams to authenticated;
--   alter table platform.teams drop column root_node_id;
