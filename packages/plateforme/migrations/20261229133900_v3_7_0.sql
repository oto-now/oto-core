-- Version 3.7.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 3 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne des parties
-- n'est changée ; une est ajoutée ci-dessous, le plafond d'attente.

-- Au-delà de 5 s d'attente d'un verrou (`files`, partie 3), la migration échoue sans rien écrire, plutôt qu'attendre derrière
-- une longue transaction en bloquant les autres ; elle se relance. Pour cette transaction seule : la CLI applique
-- chaque fichier dans la sienne.
SET LOCAL lock_timeout = '5s';

-- ====================================================================================================
-- Partie 1 sur 3 : écrite en 20261229130000_platform_equipe_sur_place.sql.
-- ====================================================================================================

-- Migration : platform_equipe_sur_place
-- Description : un dossier de Tout le monde devient une équipe sur place, à tout niveau (`noeuds-et-arbre.md`, #445).
-- `team_from_folder` crée l'équipe sur ce dossier et lui passe ses contenus, sans changer une adresse ;
-- `teams_tree_sync` n'ajoute alors que le Contexte. Les règles d'un contenu rangé sous le dossier de son équipe se
-- comptent depuis ce dossier (`node_level_of`) : une règle posée plus haut n'ouvre rien dans l'équipe.
-- Aucun droit ne change pour une équipe existante, dont le dossier est au premier niveau.
-- Additive au sens de FR-INST-04 : une fonction neuve, deux re-versionnées (mêmes signatures, mêmes privilèges), tout
-- dans `platform` ; le paquet précédent marche avec. Portable : Supabase comme Postgres nu.

-- 1. Le plancher des règles d'une équipe. Corps de `20261229100000`, une branche ajoutée ; tenu égal à `floorOf`
--    (`server/access-levels.ts`) par le test de parité.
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
  -- profondeur minimale d'une règle comptée : toute la branche pour un contenu de l'organisation, depuis le dossier de
  -- l'équipe pour un contenu rangé dessous, sous le haut de son espace dans un espace personnel, sous la racine ailleurs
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
  elsif v_kind = 'team' then
    -- Un contenu rangé sous le dossier de son équipe : depuis ce dossier, à toute profondeur (#445) ; rangé ailleurs, sous
    -- la racine. Le dossier d'une équipe ordinaire est au premier niveau : les deux se valent.
    select coalesce(max(extensions.nlevel(f.lpath)), 1) into v_floor
      from platform.teams t join platform.nodes f on f.id = t.root_node_id
     where t.id = v_team and f.org_id = p_org and f.lpath operator(extensions.@>) p_lpath;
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

revoke all on function platform.node_level_of(uuid, uuid, extensions.ltree, text, uuid, uuid) from public;

-- 2. Le dossier et le Contexte d'une équipe neuve. Une équipe née avec son dossier (`team_from_folder`) ne reçoit que son
--    Contexte ; à l'import d'une organisation, ni la racine ni ce dossier n'existent encore : l'arbre du fichier suit.
create or replace function platform.teams_tree_sync() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_root uuid;
  v_folder uuid;
  v_path text;
begin
  if new.root_node_id is not null then
    select n.id, n.path into v_folder, v_path from platform.nodes n
     where n.id = new.root_node_id and n.org_id = new.org_id;
    if v_folder is null then
      return null;
    end if;
  else
    select n.id into v_root from platform.nodes n
     where n.org_id = new.org_id and n.parent_id is null;
    if v_root is null then
      return null;
    end if;
    insert into platform.nodes (org_id, parent_id, path, kind, title, summary, owner_kind,
                                owner_team_id, created_by, updated_by)
    values (new.org_id, v_root, new.slug, 'page', new.name,
            'Les pages de l''équipe ' || new.name || '.', 'team', new.id,
            (select auth.uid()), (select auth.uid()))
    returning id, path into v_folder, v_path;
  end if;
  insert into platform.nodes (org_id, parent_id, path, kind, title, summary, owner_kind, owner_team_id,
                              created_by, updated_by)
  values (new.org_id, v_folder, v_path || '/contexte', 'context', 'Contexte',
          'Ce que les assistants des membres de l''équipe ' || new.name || ' lisent à chaque conversation.',
          'team', new.id, (select auth.uid()), (select auth.uid()));
  return null;
end;
$$;

revoke all on function platform.teams_tree_sync() from public;

-- 3. Le geste. `security definer` : une session n'écrit jamais `teams.root_node_id`. Les refus rejouent ceux du service
--    (`server/team-from-folder.ts`), sous le verrou de l'arbre ; le message de la base n'est jamais rendu.
create function platform.team_from_folder(p_org uuid, p_folder uuid, p_slug text, p_name text, p_org_reads boolean, p_contents uuid[])
    returns table (team_id uuid, contents integer)
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_node platform.nodes%rowtype;
  v_ids uuid[];
begin
  if not coalesce(platform.is_org_admin(p_org), false) then
    raise exception 'a folder becomes a team under an administrator of its organisation' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7301, pg_catalog.hashtext(p_org::text));
  select * into v_node from platform.nodes n where n.id = p_folder and n.org_id = p_org and n.deleted_at is null for update;
  if v_node.id is null then
    raise exception 'folder not found' using errcode = 'P0002';
  end if;
  -- Une page de Tout le monde : ni la racine, ni `private` et ce qu'il range, ni un Contexte, un tableau ou une procédure.
  if v_node.parent_id is null or v_node.kind <> 'page' or v_node.owner_kind is distinct from 'org'
     or v_node.path = 'private' or v_node.path like 'private/%'
     or exists (select 1 from platform.teams t where t.root_node_id = v_node.id) then
    raise exception '% does not become a team', v_node.path using errcode = '22023';
  end if;
  -- Un lien public ne vaut pas pour le dossier d'une équipe (`refuseUnshareable`) : ni le sien, ni celui d'un dossier du
  -- dessus qui inclut ses sous-contenus.
  if exists (select 1 from platform.node_shares s join platform.nodes a on a.id = s.node_id
              where s.org_id = p_org and s.revoked_at is null and a.org_id = p_org
                and a.lpath operator(extensions.@>) v_node.lpath
                and (a.id = v_node.id or s.include_children)) then
    raise exception '% is shared on the web', v_node.path using errcode = '22023';
  end if;
  -- Un contenu rangé dessous depuis la décision n'a pas été jugé (`p_contents`), comme pour la corbeille (`trashNode`).
  if exists (select 1 from platform.nodes n
              where n.org_id = p_org and n.deleted_at is null and n.id <> v_node.id
                and n.lpath operator(extensions.<@) v_node.lpath
                and not (n.id = any (coalesce(p_contents, '{}'::uuid[])))) then
    raise exception 'the contents of % changed', v_node.path using errcode = '22023';
  end if;

  -- Les descendants du même espace, de parent en enfants (`heirsIn`) : un contenu Privé ou d'une autre équipe, et ce qu'il
  -- range, gardent le leur.
  with recursive heirs as (
    select v_node.id as id
    union
    select n.id from platform.nodes n join heirs h on n.parent_id = h.id
     where n.org_id = p_org and n.owner_kind = 'org'
  )
  select array_agg(heirs.id) into v_ids from heirs;

  -- Le nom, son slug et l'adresse du Contexte se refusent ici par leurs contraintes (`23505`).
  insert into platform.teams (org_id, slug, name, root_node_id) values (p_org, p_slug, p_name, v_node.id)
  returning id into team_id;
  update platform.nodes n
     set owner_kind = 'team', owner_team_id = team_from_folder.team_id, owner_user_id = null,
         updated_by = (select auth.uid())
   where n.id = any (v_ids);
  get diagnostics contents = row_count;

  -- La lecture de toute l'organisation, que Tout le monde donnait sans règle : gardée par une règle du dossier, ou retirée
  -- avec celle qu'il portait. Une règle qui l'ouvrait déjà davantage reste.
  if p_org_reads then
    insert into platform.access_rules (org_id, node_id, subject_org, level, created_by)
    values (p_org, v_node.id, true, 'read', (select auth.uid()))
    on conflict on constraint access_rules_target_subject_key do update set level = 'read'
      where platform.access_rules.level = 'none';
  else
    delete from platform.access_rules r where r.node_id = v_node.id and r.subject_org;
  end if;
  return next;
end;
$$;

revoke all on function platform.team_from_folder(uuid, uuid, text, text, boolean, uuid[]) from public;
grant execute on function platform.team_from_folder(uuid, uuid, text, text, boolean, uuid[]) to authenticated;

-- Rollback : rejouer `node_level_of` (`20261229100000`) et `teams_tree_sync` (ligne de base), puis
--   drop function platform.team_from_folder(uuid, uuid, text, text, boolean, uuid[]);
-- Une équipe déjà créée sur place garde son dossier ; ses règles se comptent alors depuis le premier niveau.

-- ====================================================================================================
-- Partie 2 sur 3 : écrite en 20261229133000_platform_usage_unique_des_accords.sql.
-- ====================================================================================================

-- L'usage unique d'un jeton de confirmation (connecteurs et comptes, § H86) : une fonction sensible ne court qu'une fois
-- sur un jeton. La prise s'inscrit ici juste avant l'exécution, puis son issue ; un jeton déjà pris ne relance rien, et la
-- réponse dit ce qu'il est devenu. Des empreintes, un état et des dates : ni jeton, ni argument, ni texte, ni personne,
-- ni organisation. Une ligne vit une heure, bien plus que son jeton (dix minutes) ; les lignes échues partent à la
-- prise suivante, comme les travaux effacés au passage de leur ménage. Additive : le paquet de la version précédente
-- marche avec, sans y écrire. Un seul bloc ROLLBACK en fin de fichier.

-- 1. La table. `token_digest` : l'empreinte du jeton, la clé qui rend la prise unique. `call_digest` : l'empreinte signée de
--    l'appel (personne, organisation, fonction, équipe, compte, arguments), pour reconnaître un appel identique.
--    `state` : `running` (pris, sans issue inscrite), `queued` (mis en file), `done` (a couru), `refused` (refus certain,
--    rien n'est fait), `unknown` (l'action a pu aboutir).
CREATE TABLE platform.confirmation_uses (
    token_digest text NOT NULL,
    call_digest text NOT NULL,
    state text DEFAULT 'running'::text NOT NULL,
    claimed_at timestamp with time zone DEFAULT now() NOT NULL,
    settled_at timestamp with time zone,
    expires_at timestamp with time zone DEFAULT (now() + '01:00:00'::interval) NOT NULL,
    CONSTRAINT confirmation_uses_digests_check CHECK (((token_digest ~ '^[0-9a-f]{64}$'::text) AND (call_digest ~ '^[0-9a-f]{64}$'::text))),
    CONSTRAINT confirmation_uses_state_check CHECK ((((state = 'running'::text) AND (settled_at IS NULL)) OR ((state = ANY (ARRAY['queued'::text, 'done'::text, 'refused'::text, 'unknown'::text])) AND (settled_at IS NOT NULL))))
);

COMMENT ON TABLE platform.confirmation_uses IS 'Jetons de confirmation déjà pris : une empreinte, un état et des dates, une heure au plus. Touchée par ses fonctions, au rôle du serveur seul.';

ALTER TABLE ONLY platform.confirmation_uses
    ADD CONSTRAINT confirmation_uses_pkey PRIMARY KEY (token_digest);

CREATE INDEX idx_confirmation_uses_call_digest_claimed_at ON platform.confirmation_uses USING btree (call_digest, claimed_at);

CREATE INDEX idx_confirmation_uses_expires_at ON platform.confirmation_uses USING btree (expires_at);

ALTER TABLE platform.confirmation_uses ENABLE ROW LEVEL SECURITY;

-- Une lecture fermée, comme celle du grand livre (`usage_ledger_select_none`) : une session n'y voit aucune ligne et n'y
-- écrit pas ; seules les fonctions ci-dessous la touchent.
DROP POLICY IF EXISTS confirmation_uses_select_none ON platform.confirmation_uses;
CREATE POLICY confirmation_uses_select_none ON platform.confirmation_uses FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.confirmation_uses FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.confirmation_uses TO authenticated;

-- 2. `read_confirmation` : l'usage de ce jeton pour cet appel (`same` vrai), et le dernier autre appel identique qui a pu
--    aboutir (`same` faux) ; aucune ligne sans l'un ni l'autre. Un usage sans issue depuis dix minutes se lit `unknown` : le processus
--    qui le tenait a pu tomber pendant l'appel.
CREATE FUNCTION platform.read_confirmation(p_token text, p_call text) RETURNS TABLE(same boolean, token_digest text, state text, claimed_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select u.token_digest is not distinct from p_token,
         u.token_digest,
         case when u.state = 'running' and u.claimed_at < pg_catalog.now() - interval '10 minutes' then 'unknown' else u.state end,
         u.claimed_at
    from platform.confirmation_uses u
   where u.call_digest = p_call and u.expires_at > pg_catalog.now()
     and (u.token_digest is not distinct from p_token
       or u.token_digest = (
         select last.token_digest from platform.confirmation_uses last
          where last.call_digest = p_call and last.state <> 'refused' and last.expires_at > pg_catalog.now()
            and last.token_digest is distinct from p_token
          order by last.claimed_at desc, last.token_digest limit 1))
$$;

-- 3. `claim_confirmation` : prend le jeton. Vrai pour une seule transaction. Faux quand le jeton est déjà pris, ou quand un
--    appel identique a été confirmé depuis le récapitulatif : `p_prior` est l'empreinte de celui que le récapitulatif
--    disait (nulle : aucun). Le verrou sur l'appel met ses prises en file. Les lignes échues partent d'abord.
CREATE FUNCTION platform.claim_confirmation(p_token text, p_call text, p_prior text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_last text;
  v_claimed integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(8001, pg_catalog.hashtext(p_call));
  delete from platform.confirmation_uses u
   where u.token_digest in (
     select old.token_digest from platform.confirmation_uses old
      where old.expires_at <= pg_catalog.now() order by old.expires_at limit 500 for update skip locked);
  select u.token_digest into v_last from platform.confirmation_uses u
   where u.call_digest = p_call and u.state <> 'refused' and u.expires_at > pg_catalog.now()
   order by u.claimed_at desc, u.token_digest limit 1;
  if v_last is not null and v_last is distinct from p_prior then
    return false;
  end if;
  -- L'heure de l'horloge, pas celle du début de la transaction, qui a pu attendre le verrou.
  insert into platform.confirmation_uses (token_digest, call_digest, claimed_at, expires_at)
  values (p_token, p_call, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '1 hour')
  on conflict (token_digest) do nothing;
  get diagnostics v_claimed = row_count;
  return v_claimed = 1;
end
$$;

-- 4. `settle_confirmation` : l'issue d'un usage, inscrite une fois.
CREATE FUNCTION platform.settle_confirmation(p_token text, p_state text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update platform.confirmation_uses u set state = p_state, settled_at = pg_catalog.clock_timestamp()
   where u.token_digest = p_token and u.state = 'running'
$$;

REVOKE ALL ON FUNCTION platform.read_confirmation(p_token text, p_call text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.read_confirmation(p_token text, p_call text) TO platform_server;
REVOKE ALL ON FUNCTION platform.claim_confirmation(p_token text, p_call text, p_prior text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.claim_confirmation(p_token text, p_call text, p_prior text) TO platform_server;
REVOKE ALL ON FUNCTION platform.settle_confirmation(p_token text, p_state text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_confirmation(p_token text, p_state text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas ces fonctions)
--   drop function platform.settle_confirmation(text, text) ; drop function platform.claim_confirmation(text, text, text) ;
--   drop function platform.read_confirmation(text, text) ; drop table platform.confirmation_uses.

-- ====================================================================================================
-- Partie 3 sur 3 : écrite en 20261229133500_platform_fichiers_droit_d_ecriture.sql.
-- ====================================================================================================

-- Migration : platform_fichiers_droit_d_ecriture
-- Description : une ligne `files` jointe à un nœud s'insère avec l'écriture sur ce nœud (`fichiers-et-stockage.md`), comme
-- sa suppression la demande déjà. Le service l'exige avant chaque envoi ; la base le redit, dans la transaction qui insère.
-- Un fichier en transit (sans nœud) ne change pas.
-- Additive au sens de FR-INST-04 : une policy remplacée, dans `platform` ; le paquet précédent marche avec, ses envois
-- demandant déjà l'écriture. Portable : Supabase comme Postgres nu.

drop policy if exists files_insert_member on platform.files;
create policy files_insert_member on platform.files for insert to authenticated with check (
  created_by = (select auth.uid())
  and status = 'pending'
  and org_id in (select platform.member_orgs())
  and (
    (node_id is null and expires_at is not null)
    or exists (
      select 1 from platform.nodes n
       where n.id = files.node_id and n.org_id = files.org_id
         and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2
      offset 0
    )
  )
);

-- Rollback : rejouer `files_insert_member` telle que l'écrit `20261019090000_platform_fichiers_en_transit.sql`.
