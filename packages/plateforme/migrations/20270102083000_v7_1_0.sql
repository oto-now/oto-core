-- Version 7.1.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 7 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne n'est changée.

-- ====================================================================================================
-- Partie 1 sur 7 : écrite en 20261231140000_platform_sources_d_une_page.sql.
-- ====================================================================================================

-- Migration : platform_sources_d_une_page
-- Description : les sources d'une page (`docs/conception/sources-d-une-page.md`), la base seule : rien ne les écrit ni ne
-- les lit encore.
--   1. `citations` : une ligne par source d'une page et par état (`published`, `draft`), 20 au plus ; sa cible est une page,
--      un fichier ou une adresse `https://`. Une ligne se lit quand on lit la page qui cite (au niveau écriture pour un
--      brouillon) et sa cible, l'une et l'autre hors corbeille. Aucune session ne l'écrit directement.
--   2. `hidden_citations(page, état)` : le nombre de sources que l'appelant ne lit pas.
--   3. `set_citations(page, à poser, à retirer)` : pose et retire des sources dans le brouillon ouvert.
--   4. `open_draft`, `publish_node`, `discard_draft` portent les sources avec les blocs ; `duplicate_subtree` reprend celles
--      qui sont publiées. Mêmes signatures, mêmes droits ; chaque corps est le précédent, ces lignes ajoutées.
-- Additive : une table et deux fonctions neuves, aucune ligne réécrite. S'applique avant le code qui s'en sert ; le paquet
-- précédent marche avec, sauf `org export`, qui refuse une table inconnue, et `grants check`, qui sort en 3.
-- Portable : Supabase comme Postgres nu. Un seul bloc ROLLBACK en fin de fichier.
SET LOCAL lock_timeout = '5s';

-- 1. La table.
CREATE TABLE platform.citations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES platform.orgs(id) ON DELETE CASCADE,
    node_id uuid NOT NULL REFERENCES platform.nodes(id) ON DELETE CASCADE,
    state text NOT NULL,
    position smallint NOT NULL,
    target_node_id uuid REFERENCES platform.nodes(id) ON DELETE CASCADE,
    target_key text,
    target_file_id uuid REFERENCES platform.files(id) ON DELETE CASCADE,
    target_url text,
    label text,
    dated_on date,
    CONSTRAINT citations_state_check CHECK ((state = ANY (ARRAY['published'::text, 'draft'::text]))),
    CONSTRAINT citations_position_check CHECK (((position >= 1) AND (position <= 20))),
    CONSTRAINT citations_target_check CHECK ((num_nonnulls(target_node_id, target_file_id, target_url) = 1)),
    CONSTRAINT citations_target_key_check CHECK (((target_key IS NULL) OR ((target_node_id IS NOT NULL) AND (char_length(target_key) >= 1) AND (char_length(target_key) <= 500)))),
    CONSTRAINT citations_target_url_check CHECK (((target_url IS NULL) OR ((target_url ~ '^https://'::text) AND (octet_length(target_url) <= 500)))),
    CONSTRAINT citations_itself_check CHECK ((target_node_id IS DISTINCT FROM node_id)),
    CONSTRAINT citations_label_check CHECK (((label IS NULL) OR ((char_length(btrim(label)) >= 1) AND (char_length(label) <= 200)))),
    -- Vingt positions : vingt sources au plus par page et par état. Jugée en fin de transaction : une liste se renumérote.
    CONSTRAINT citations_node_state_position_key UNIQUE (node_id, state, position) DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT citations_node_state_target_key UNIQUE NULLS NOT DISTINCT (node_id, state, target_node_id, target_key, target_file_id, target_url)
);

COMMENT ON TABLE platform.citations IS 'Les sources d''une page, publiées ou en brouillon : une page, un fichier ou une adresse. Lue par qui lit la page et la cible ; écrite par `set_citations` et le cycle du brouillon seuls.';

-- Un par cible : les pages qui la citent, et la cascade de son effacement.
CREATE INDEX idx_citations_target_node_id ON platform.citations USING btree (target_node_id) WHERE (target_node_id IS NOT NULL);
CREATE INDEX idx_citations_target_file_id ON platform.citations USING btree (target_file_id) WHERE (target_file_id IS NOT NULL);
CREATE INDEX idx_citations_org_id_target_url ON platform.citations USING btree (org_id, target_url) WHERE (target_url IS NOT NULL);
CREATE INDEX idx_citations_org_id ON platform.citations USING btree (org_id);

ALTER TABLE platform.citations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS citations_select_reader ON platform.citations;
CREATE POLICY citations_select_reader ON platform.citations FOR SELECT TO authenticated USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = citations.node_id) AND (n.org_id = citations.org_id) AND (n.deleted_at IS NULL) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >=
        CASE citations.state
            WHEN 'published'::text THEN 1
            ELSE 2
        END))
 OFFSET 0)) AND ((target_url IS NOT NULL) OR (EXISTS ( SELECT 1
   FROM platform.nodes t
  WHERE ((t.id = COALESCE(citations.target_node_id, ( SELECT f.node_id
           FROM platform.files f
          WHERE (f.id = citations.target_file_id)))) AND (t.org_id = citations.org_id) AND (t.deleted_at IS NULL) AND (platform.node_level_for(t.org_id, t.lpath, t.owner_kind, t.owner_team_id, t.owner_user_id) >= 1))
 OFFSET 0)))));

REVOKE ALL ON TABLE platform.citations FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.citations TO authenticated;

-- 2. Le nombre de sources que l'appelant ne lit pas : les lignes que `citations_select_reader` lui tait pour leur cible.
--    0 aussi pour une page inconnue, à la corbeille ou qu'il ne lit pas, et pour un brouillon qu'il n'écrit pas.
CREATE FUNCTION platform.hidden_citations(p_node uuid, p_state text) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select count(*)::integer
    from platform.citations c
    join platform.nodes n on n.id = c.node_id
   where c.node_id = p_node and c.state = p_state and c.target_url is null
     and n.org_id in (select platform.member_orgs()) and n.deleted_at is null
     and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= case c.state when 'published' then 1 else 2 end
     and not exists (select 1 from platform.nodes t
                      where t.id = coalesce(c.target_node_id, (select f.node_id from platform.files f where f.id = c.target_file_id))
                        and t.org_id = c.org_id and t.deleted_at is null
                        and platform.node_level_for(t.org_id, t.lpath, t.owner_kind, t.owner_team_id, t.owner_user_id) >= 1)
$$;

REVOKE ALL ON FUNCTION platform.hidden_citations(p_node uuid, p_state text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.hidden_citations(p_node uuid, p_state text) TO authenticated;

-- 3. Pose et retire des sources dans le brouillon ouvert de la page, dans la transaction de l'écriture ; rend le tampon du
--    brouillon, que `publish_node` compare.
--    `p_set` : `[{node_id, key?} | {file_id} | {url}, label?, dated_on?]`, 20 au plus : une cible nouvelle s'ajoute à la
--    suite, une cible déjà citée prend ce libellé et cette date. `p_remove` : les mêmes cibles, sans libellé ni date.
--    Toute source qui n'est pas nommée reste. Un refus désigne l'entrée par son rang, `p_remove` comptée après `p_set`,
--    sans sa valeur ; une cible que l'appelant ne peut pas nommer a la même phrase, quelle qu'en soit la raison.
CREATE FUNCTION platform.set_citations(p_node uuid, p_set jsonb, p_remove jsonb) RETURNS timestamp with time zone
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_node platform.nodes%rowtype;
  v_set jsonb := coalesce(nullif(p_set, 'null'::jsonb), '[]'::jsonb);
  v_remove jsonb := coalesce(nullif(p_remove, 'null'::jsonb), '[]'::jsonb);
  -- `p_set` puis `p_remove`, chaque entrée avec son rang et `removal`
  v_entries jsonb;
  v_rank int;
  v_kept int;
  v_added int;
  v_stamp timestamptz;
begin
  -- Une page d'une organisation de l'appelant, qu'il écrit (niveau 2) ; une page inconnue ou cachée est refusée de même.
  select * into v_node from platform.nodes n
   where n.id = p_node and n.deleted_at is null and n.org_id in (select platform.member_orgs())
     and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2;
  if v_node.id is null then
    raise exception 'node outside the organizations of the caller, or not written by the caller' using errcode = '42501';
  end if;
  if v_node.kind = 'table' then
    raise exception 'a table has no sources' using errcode = '22023';
  end if;

  if jsonb_typeof(v_set) <> 'array' or jsonb_typeof(v_remove) <> 'array' then
    raise exception 'p_set and p_remove are arrays of sources' using errcode = '22023';
  end if;
  if jsonb_array_length(v_set) > 20 or jsonb_array_length(v_remove) > 20 then
    raise exception 'p_set and p_remove hold 20 sources at most' using errcode = '22023';
  end if;
  -- Une clé absente ou nulle rend sa condition nulle : elle ne compte pas.
  select min(e.rank) into v_rank
    from (select s.value, s.rank, false as removal from jsonb_array_elements(v_set) with ordinality s(value, rank)
          union all
          select r.value, jsonb_array_length(v_set) + r.rank, true from jsonb_array_elements(v_remove) with ordinality r(value, rank)) e
   where case when jsonb_typeof(e.value) <> 'object' then true
              else exists (select 1 from jsonb_each(e.value) k
                            where k.key <> all (array['node_id', 'key', 'file_id', 'url', 'label', 'dated_on'])
                               or (e.removal and k.key in ('label', 'dated_on'))
                               or jsonb_typeof(k.value) not in ('string', 'null'))
                or num_nonnulls(e.value ->> 'node_id', e.value ->> 'file_id', e.value ->> 'url') <> 1
                or coalesce(e.value ->> 'node_id', e.value ->> 'file_id') !~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
                or (e.value ->> 'key' is not null and e.value ->> 'node_id' is null)
                or char_length(e.value ->> 'key') not between 1 and 500
                or e.value ->> 'url' !~ '^https://'
                or octet_length(e.value ->> 'url') > 500
                or btrim(e.value ->> 'label') = ''
                or char_length(e.value ->> 'label') > 200
                or (e.value ->> 'dated_on' is not null
                    and (e.value ->> 'dated_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or e.value ->> 'dated_on' ~ '^0000'
                         or jsonb_path_exists(e.value, '$.dated_on.datetime("YYYY-MM-DD")', '{}', true) is not true)) end;
  if v_rank is not null then
    raise exception 'source % is not {node_id, key?}, {file_id} or {url}, with a label and a date to set', v_rank using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(e.entry), '[]'::jsonb) into v_entries
    from (select s.value || jsonb_build_object('rank', s.rank, 'removal', false) as entry from jsonb_array_elements(v_set) with ordinality s(value, rank)
          union all
          select r.value || jsonb_build_object('rank', jsonb_array_length(v_set) + r.rank, 'removal', true) from jsonb_array_elements(v_remove) with ordinality r(value, rank)) e;
  select min(e.rank) into v_rank
    from (select x.rank, x.node_id, row_number() over (partition by x.node_id, x.key, x.file_id, x.url order by x.rank) as nth
            from jsonb_to_recordset(v_entries) as x(rank int, node_id uuid, key text, file_id uuid, url text)) e
   where e.node_id = p_node or e.nth > 1;
  if v_rank is not null then
    raise exception 'source % is the page itself, or is named twice', v_rank using errcode = '22023';
  end if;

  -- Le brouillon, verrouillé dans l'ordre de `blocks_lock_draft` : la publication attend, une autre écriture aussi.
  if not pg_catalog.pg_try_advisory_xact_lock_shared(7401, pg_catalog.hashtext(p_node::text)) then
    if not pg_catalog.pg_try_advisory_xact_lock(7401, pg_catalog.hashtext(p_node::text)) then
      raise exception 'the draft of this node is being published' using errcode = 'PT409';
    end if;
  end if;
  perform 1 from platform.nodes n where n.id = p_node for key share;
  perform 1 from platform.node_drafts d where d.node_id = p_node for no key update;
  if not found then
    raise exception 'no open draft on this node: it was published meanwhile, or never opened' using errcode = 'PT409';
  end if;

  -- Chaque cible nommée, retraits compris, est une page ou le fichier d'une page que l'appelant lit, dans cette
  -- organisation, hors corbeille ; un fichier à poser est reçu en entier.
  select min(e.rank) into v_rank
    from jsonb_to_recordset(v_entries) as e(rank int, removal boolean, node_id uuid, file_id uuid, url text)
    left join platform.files f on f.id = e.file_id
    left join platform.nodes t on t.id = coalesce(e.node_id, f.node_id) and t.org_id = v_node.org_id and t.deleted_at is null
   where e.url is null
     and (t.id is null
          or platform.node_level_for(t.org_id, t.lpath, t.owner_kind, t.owner_team_id, t.owner_user_id) < 1
          or (not e.removal and f.status <> 'ready'));
  if v_rank is not null then
    raise exception 'source % is not available', v_rank using errcode = '22023';
  end if;
  select min(e.rank) into v_rank
    from jsonb_to_recordset(v_entries) as e(rank int, removal boolean, node_id uuid, key text, file_id uuid, url text)
   where e.removal
     and not exists (select 1 from platform.citations c
                      where c.node_id = p_node and c.state = 'draft'
                        and (c.target_node_id, c.target_key, c.target_file_id, c.target_url) is not distinct from (e.node_id, e.key, e.file_id, e.url));
  if v_rank is not null then
    raise exception 'source % is not cited by this page', v_rank using errcode = '22023';
  end if;

  delete from platform.citations c
   using jsonb_to_recordset(v_entries) as e(removal boolean, node_id uuid, key text, file_id uuid, url text)
   where c.node_id = p_node and c.state = 'draft' and e.removal
     and (c.target_node_id, c.target_key, c.target_file_id, c.target_url) is not distinct from (e.node_id, e.key, e.file_id, e.url);
  update platform.citations c set label = e.label, dated_on = e.dated_on
    from jsonb_to_recordset(v_entries) as e(removal boolean, node_id uuid, key text, file_id uuid, url text, label text, dated_on date)
   where c.node_id = p_node and c.state = 'draft' and not e.removal
     and (c.target_node_id, c.target_key, c.target_file_id, c.target_url) is not distinct from (e.node_id, e.key, e.file_id, e.url);
  -- Les places qu'un retrait ou un effacement a laissées se referment : la suite commence après la dernière.
  update platform.citations c set position = o.position
    from (select k.id, (row_number() over (order by k.position))::smallint as position
            from platform.citations k where k.node_id = p_node and k.state = 'draft') o
   where c.id = o.id and c.position <> o.position;

  select count(*) into v_kept from platform.citations c where c.node_id = p_node and c.state = 'draft';
  select count(*) into v_added
    from jsonb_to_recordset(v_entries) as e(removal boolean, node_id uuid, key text, file_id uuid, url text)
   where not e.removal
     and not exists (select 1 from platform.citations c
                      where c.node_id = p_node and c.state = 'draft'
                        and (c.target_node_id, c.target_key, c.target_file_id, c.target_url) is not distinct from (e.node_id, e.key, e.file_id, e.url));
  if v_kept + v_added > 20 then
    raise exception 'a page has 20 sources at most: this one would have %, % of them not available to the caller',
      v_kept + v_added, platform.hidden_citations(p_node, 'draft') using errcode = '22023';
  end if;
  insert into platform.citations (org_id, node_id, state, position, target_node_id, target_key, target_file_id, target_url, label, dated_on)
  select v_node.org_id, p_node, 'draft', v_kept + row_number() over (order by e.rank), e.node_id, e.key, e.file_id, e.url, e.label, e.dated_on
    from jsonb_to_recordset(v_entries) as e(rank int, removal boolean, node_id uuid, key text, file_id uuid, url text, label text, dated_on date)
   where not e.removal
     and not exists (select 1 from platform.citations c
                      where c.node_id = p_node and c.state = 'draft'
                        and (c.target_node_id, c.target_key, c.target_file_id, c.target_url) is not distinct from (e.node_id, e.key, e.file_id, e.url));

  update platform.node_drafts d set updated_by = (select auth.uid()) where d.node_id = p_node returning d.updated_at into v_stamp;
  return v_stamp;
end;
$$;

REVOKE ALL ON FUNCTION platform.set_citations(p_node uuid, p_set jsonb, p_remove jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.set_citations(p_node uuid, p_set jsonb, p_remove jsonb) TO authenticated;

-- 4. Le cycle du brouillon et la copie. `open_draft`, au corps de 20261021100000, les sources ajoutées.
CREATE OR REPLACE FUNCTION platform.open_draft(p_node uuid) RETURNS TABLE(base_revision integer, created boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_uid uuid := (select auth.uid());
  v_kind text;
  v_revision int;
  v_created boolean;
begin
  -- Sous une session, un nœud d'une organisation de l'appelant, qu'il écrit (`openDraft`, après `requireNodeLevel`
  -- ou l'écriture du parent d'une création : niveau 2, 20261021100000) ; un nœud inconnu ou caché est refusé de même.
  if v_uid is not null and not exists (select 1 from platform.nodes n
                                        where n.id = p_node and n.org_id in (select platform.member_orgs())
                                          and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2) then
    raise exception 'node outside the organizations of the caller, or not written by the caller' using errcode = '42501';
  end if;
  select n.kind, n.revision into v_kind, v_revision
    from platform.nodes n where n.id = p_node for update;
  if v_kind is null then
    raise exception 'node not found' using errcode = 'P0002';
  end if;
  insert into platform.node_drafts (node_id, base_revision, created_by, updated_by)
  values (p_node, v_revision, v_uid, v_uid)
  on conflict (node_id) do nothing;
  v_created := found;
  -- Un bloc de brouillon écrit pendant la publication précédente lui survit, sans marque : il part
  -- avant la copie.
  if v_created then
    delete from platform.blocks b where b.node_id = p_node and b.state = 'draft';
    delete from platform.citations c where c.node_id = p_node and c.state = 'draft';
  end if;
  if v_created and v_kind <> 'table' then
    insert into platform.blocks (id, state, org_id, node_id, position, type, text, data, key,
                                 provenance, revision, created_by, updated_by, created_at, updated_at)
    select b.id, 'draft', b.org_id, b.node_id, b.position, b.type, b.text, b.data, b.key,
           b.provenance, b.revision, b.created_by, b.updated_by, b.created_at, b.updated_at
      from platform.blocks b
     where b.node_id = p_node and b.state = 'published';
    insert into platform.citations (org_id, node_id, state, position, target_node_id, target_key, target_file_id, target_url, label, dated_on)
    select c.org_id, c.node_id, 'draft', c.position, c.target_node_id, c.target_key, c.target_file_id, c.target_url, c.label, c.dated_on
      from platform.citations c
     where c.node_id = p_node and c.state = 'published';
  end if;
  return query select d.base_revision, v_created from platform.node_drafts d where d.node_id = p_node;
end;
$$;

REVOKE ALL ON FUNCTION platform.open_draft(p_node uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION platform.open_draft(p_node uuid) TO authenticated;

-- `publish_node`, au corps de 20261021100000 : les sources du brouillon remplacent les publiées.
CREATE OR REPLACE FUNCTION platform.publish_node(p_node uuid, p_base_revision integer, p_draft_stamp timestamp with time zone, p_links jsonb DEFAULT NULL::jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_uid uuid := (select auth.uid());
  v_node platform.nodes%rowtype;
  v_draft platform.node_drafts%rowtype;
begin
  -- Sous une session, un nœud d'une organisation de l'appelant, qu'il écrit (`publishNode`, `requireNodeLevel`
  -- action `publish` : niveau 2, 20261021100000) ; un nœud inconnu ou caché est refusé de même.
  if v_uid is not null and not exists (select 1 from platform.nodes n
                                        where n.id = p_node and n.org_id in (select platform.member_orgs())
                                          and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2) then
    raise exception 'node outside the organizations of the caller, or not written by the caller' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7401, pg_catalog.hashtext(p_node::text));
  select * into v_node from platform.nodes n where n.id = p_node for update;
  if v_node.id is null then
    raise exception 'node not found' using errcode = 'P0002';
  end if;
  if p_base_revision is distinct from v_node.revision then
    raise exception 'stale revision: the node is at revision %', v_node.revision
      using errcode = 'PT409';
  end if;
  select * into v_draft from platform.node_drafts d where d.node_id = p_node for update;
  if v_draft.node_id is null then
    raise exception 'nothing to publish: no open draft' using errcode = '55000';
  end if;
  if v_draft.base_revision <> v_node.revision then
    raise exception 'stale draft: opened on revision %, the node is at revision %',
      v_draft.base_revision, v_node.revision using errcode = 'PT409';
  end if;
  if p_draft_stamp is not null and v_draft.updated_at is distinct from p_draft_stamp then
    raise exception 'stale draft: saved again after the stamp read' using errcode = 'PT409';
  end if;
  if v_draft.meta is not null and v_node.kind <> 'table' then
    raise exception 'meta holds the schema of a table only' using errcode = '22023';
  end if;
  if p_links is not null and (jsonb_typeof(p_links) <> 'array' or jsonb_array_length(p_links) > 1000) then
    raise exception 'p_links must be an array of 1000 links at most' using errcode = '22023';
  end if;

  if v_node.kind <> 'table' then
    delete from platform.blocks b where b.node_id = p_node and b.state = 'published';
    insert into platform.blocks (id, state, org_id, node_id, position, type, text, data, key,
                                 provenance, revision, created_by, updated_by, created_at, updated_at)
    select b.id, 'published', b.org_id, b.node_id, b.position, b.type, b.text, b.data, b.key,
           b.provenance, b.revision, b.created_by, b.updated_by, b.created_at, b.updated_at
      from platform.blocks b
     where b.node_id = p_node and b.state = 'draft';
    delete from platform.blocks b where b.node_id = p_node and b.state = 'draft';
    delete from platform.citations c where c.node_id = p_node and c.state = 'published';
    update platform.citations c set state = 'published' where c.node_id = p_node and c.state = 'draft';
  end if;

  update platform.nodes n
     set title = coalesce(v_draft.title, n.title),
         summary = coalesce(v_draft.summary, n.summary),
         kind = coalesce(v_draft.kind, n.kind),
         meta = coalesce(v_draft.meta, n.meta),
         status = 'published',
         revision = n.revision + 1,
         updated_by = coalesce(v_uid, n.updated_by)
   where n.id = p_node;

  insert into platform.node_versions (node_id, revision, title, summary, kind, meta, blocks, author)
  select n.id, n.revision, n.title, n.summary, n.kind, n.meta,
         coalesce((select jsonb_agg(jsonb_build_object(
                             'id', b.id, 'type', b.type, 'position', b.position, 'key', b.key,
                             'text', b.text, 'data', b.data, 'provenance', b.provenance,
                             'revision', b.revision) order by b.position, b.id)
                     from platform.blocks b
                    where b.node_id = n.id and b.state = 'published' and b.type <> 'row'), '[]'),
         v_uid
    from platform.nodes n where n.id = p_node;

  if p_links is not null then
    if exists (
      select 1 from jsonb_array_elements(p_links) e
       where jsonb_typeof(e) <> 'object'
          or coalesce(e ->> 'path', '') !~ '^[a-z0-9_]+(/[a-z0-9_]+)*$'
          or char_length(e ->> 'path') > 1000
          or (e -> 'key' is not null and jsonb_typeof(e -> 'key') not in ('string', 'null'))
          or char_length(coalesce(e ->> 'key', '')) > 500
          or case when coalesce(e ->> 'block_id', '') ~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
                  then not exists (select 1 from platform.blocks b
                                    where b.id = (e ->> 'block_id')::uuid and b.node_id = p_node
                                      and b.state = 'published')
                  else true end) then
      raise exception 'each link is {block_id, path, key?} with block_id a block of the published node'
        using errcode = '22023';
    end if;
    delete from platform.links l where l.source_node_id = p_node;
    insert into platform.links (org_id, source_node_id, source_block_id, target_path, target_key,
                                target_node_id)
    select distinct v_node.org_id, p_node, (e ->> 'block_id')::uuid, e ->> 'path',
           nullif(e ->> 'key', ''),
           (select t.id from platform.nodes t
             where t.org_id = v_node.org_id and t.path = e ->> 'path')
      from jsonb_array_elements(p_links) e;
  end if;

  delete from platform.node_drafts d where d.node_id = p_node;
  return v_node.revision + 1;
end;
$_$;

REVOKE ALL ON FUNCTION platform.publish_node(p_node uuid, p_base_revision integer, p_draft_stamp timestamp with time zone, p_links jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION platform.publish_node(p_node uuid, p_base_revision integer, p_draft_stamp timestamp with time zone, p_links jsonb) TO authenticated;

-- `discard_draft`, au corps de 20261021100000 : les sources du brouillon partent avec lui.
CREATE OR REPLACE FUNCTION platform.discard_draft(p_node uuid, p_draft_stamp timestamp with time zone) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_node platform.nodes%rowtype;
  v_draft platform.node_drafts%rowtype;
begin
  -- Un nœud d'une organisation de l'appelant, qu'il écrit (`discardPlan`, `requireNodeLevel` action `write` : niveau
  -- 2, 20261021100000) ; un nœud inconnu ou caché est refusé de même.
  if not exists (select 1 from platform.nodes n
                  where n.id = p_node and n.org_id in (select platform.member_orgs())
                    and platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 2) then
    raise exception 'node outside the organizations of the caller, or not written by the caller' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7401, pg_catalog.hashtext(p_node::text));
  select * into v_node from platform.nodes n where n.id = p_node for update;
  select * into v_draft from platform.node_drafts d where d.node_id = p_node for update;
  if v_draft.node_id is null then
    raise exception 'nothing to discard: no open draft' using errcode = '55000';
  end if;
  if p_draft_stamp is not null and v_draft.updated_at is distinct from p_draft_stamp then
    raise exception 'stale draft: saved again after the stamp read' using errcode = 'PT409';
  end if;
  -- `discardPlan` : une page jamais publiée n'a pas de révision à laquelle revenir (20261021100000).
  if v_node.revision = 0 then
    raise exception '% has never been published: discarding its draft would leave it empty', v_node.path
      using errcode = '42501';
  end if;

  delete from platform.blocks b where b.node_id = p_node and b.state = 'draft';
  delete from platform.citations c where c.node_id = p_node and c.state = 'draft';
  delete from platform.node_drafts d where d.node_id = p_node;
  return v_node.revision;
end;
$$;

REVOKE ALL ON FUNCTION platform.discard_draft(p_node uuid, p_draft_stamp timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION platform.discard_draft(p_node uuid, p_draft_stamp timestamp with time zone) TO authenticated;

-- `duplicate_subtree`, au corps de 20261218100938 : la copie reprend les sources publiées.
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
  -- `duplicateNode` : la page d'une autre personne se copie dans le Privé de qui la copie (`private/<handle>`).
  if v_source.owner_kind = 'user' and v_source.owner_user_id is distinct from v_uid then
    select n.* into v_parent
      from platform.nodes n join platform.members m on m.org_id = n.org_id and m.user_id = v_uid
     where n.org_id = v_source.org_id and n.deleted_at is null and n.path = 'private/' || (m.profile ->> 'handle');
    if v_parent.id is null then
      raise exception 'duplicating % needs a private space of the caller, where the copy goes', v_source.path using errcode = '42501';
    end if;
  else
    select * into v_parent from platform.nodes n where n.id = v_source.parent_id;
  end if;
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

  -- E10-S02 (AC-e3) : un identifiant neuf pour chaque fichier d'un nœud copié qu'un bloc publié de ce nœud cite, ou
  -- qu'une page copiée cite comme source (20261231140000) ;
  -- un fichier que seul un brouillon ou une version ancienne cite ne se lit pas dans la copie, il ne se copie pas.
  select coalesce(jsonb_object_agg(f.id::text, gen_random_uuid()), '{}'::jsonb) into v_files
    from platform.files f
   where f.org_id = v_source.org_id and f.node_id = any (v_ids)
     and (exists (select 1 from platform.blocks b
                   where b.node_id = f.node_id and b.state = 'published' and b.type in ('file', 'image')
                     and b.data ->> 'file_id' = f.id::text)
          or exists (select 1 from platform.citations c
                      where c.target_file_id = f.id and c.node_id = any (v_ids) and c.state = 'published'));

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
                                position, owner_kind, owner_team_id, owner_user_id, created_by, updated_by)
    values (v_new, r.org_id,
            case when r.id = p_source then v_parent.id else (v_map ->> r.parent_id::text)::uuid end,
            copy_path, r.kind, case when r.id = p_source then btrim(p_title) else r.title end, r.summary,
            case when r.revision > 0 then 'published' else 'draft' end,
            case when r.revision > 0 then 1 else 0 end,
            r.meta, case when r.id = p_source then p_position else r.position end,
            -- la copie du contenu d'une autre personne appartient à qui la copie
            r.owner_kind, r.owner_team_id,
            case when r.owner_kind = 'user' then v_uid else r.owner_user_id end, v_uid, v_uid);
    v_map := v_map || jsonb_build_object(r.id::text, v_new);
    -- La copie garde les masquages (27/11) : toutes les règles `none` de l'original, écrites sous l'appelant. Si elles
    -- cachent la copie à l'appelant, qui lit l'original (par une règle qui ouvre, non reprise), une règle à son seul nom
    -- lui rend sur la copie le niveau auquel il lit l'original : les règles déjà posées au-dessus lui laissent ses
    -- ancêtres, seules celles de la page peuvent la lui cacher.
    -- Jamais une règle qui nomme la personne de la copie, quand la copie est dans un espace personnel (18/12/2026) :
    -- elle la gère avant toute règle. La règle à son seul nom, plus bas, ne se pose pas sur une telle copie, que
    -- l'appelant gère.
    insert into platform.access_rules (org_id, node_id, subject_team_id, subject_user_id, subject_org, level, created_by)
    select a.org_id, v_new, a.subject_team_id, a.subject_user_id, a.subject_org, 'none', v_uid
      from platform.access_rules a
     where a.node_id = r.id and a.level = 'none'
       and (r.owner_kind is distinct from 'user' or a.subject_user_id is distinct from v_uid);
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

  -- Toutes les sources publiées, celles que l'appelant ne lit pas comprises (20261231140000) : le fichier d'un nœud copié
  -- devient sa copie, comme dans les blocs ; une page citée reste celle d'origine, comme dans les liens.
  insert into platform.citations (org_id, node_id, state, position, target_node_id, target_key, target_file_id, target_url, label, dated_on)
  select c.org_id, (v_map ->> c.node_id::text)::uuid, 'published', c.position, c.target_node_id, c.target_key,
         coalesce((v_files ->> c.target_file_id::text)::uuid, c.target_file_id), c.target_url, c.label, c.dated_on
    from platform.citations c
   where c.node_id = any (v_ids) and c.state = 'published';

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

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.duplicate_subtree(…) … : le corps de 20261218100938_v3_2_0.sql ;
--   create or replace function platform.discard_draft(…), platform.publish_node(p_node uuid, p_base_revision integer,
--     p_draft_stamp timestamp with time zone, p_links jsonb), platform.open_draft(p_node uuid) … : les corps de
--     20261021100000_platform_role_dans_les_fonctions.sql ;
--   drop function platform.set_citations(uuid, jsonb, jsonb) ; drop function platform.hidden_citations(uuid, text) ;
--   drop table platform.citations.

-- ====================================================================================================
-- Partie 2 sur 7 : écrite en 20261231190000_platform_effacements.sql.
-- ====================================================================================================

-- La liste des effacements et des retraits d'accès (base et portabilité, § Effacements gardés hors de la base). Une
-- sauvegarde restaurée fait revenir ce qui est parti depuis qu'elle est prise : la liste doit donc vivre aussi hors de la
-- base. Un déclencheur inscrit chaque effacement dans la transaction qui le fait, quel que soit le chemin (service,
-- outillage, SQL) : annulée, elle n'inscrit rien. `oto-platform erasures send` dépose chaque ligne dans un stockage à
-- part, et la garde en attente tant que le stockage ne l'a pas prise. Après une restauration, la liste dit ce qui est à
-- refaire.
-- Certaines natures s'inscrivent sans que rien ne les refasse seul (règle d'accès posée, changée ou retirée, contenu passé
-- à une personne ou à une équipe, ou sorti de son dossier, entrée sans invitation refermée, second facteur exigé ou levé, équipe supprimée, secret de
-- compte saisi de nouveau) : elles se revoient à la main.
-- Une ligne porte une nature, des identifiants techniques et une date : ni nom, ni adresse, ni contenu.
-- Additive : le paquet de la version précédente marche avec, sans rien déposer. Un seul bloc ROLLBACK en fin de fichier.

-- Un verrou tenu ailleurs fait échouer la migration au bout de 5 s, sans rien écrire : elle se relance.
SET LOCAL lock_timeout = '5s';

-- 1. La table. Aucune clé vers `orgs` : une ligne survit à l'organisation qu'elle dit supprimée.
CREATE TABLE platform.erasures (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    subject jsonb NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    CONSTRAINT erasures_kind_check CHECK ((kind ~ '^[a-z_]{1,40}$'::text)),
    CONSTRAINT erasures_subject_check CHECK ((jsonb_typeof(subject) = 'object'::text))
);

COMMENT ON TABLE platform.erasures IS 'Effacements et retraits d''accès : nature, identifiants techniques, date. Inscrits par le déclencheur `record_erasure`, déposés hors de la base par `oto-platform erasures send` (`sent_at`), pour être refaits après une restauration.';

ALTER TABLE ONLY platform.erasures
    ADD CONSTRAINT erasures_pkey PRIMARY KEY (id);

-- Ce qui attend son dépôt.
CREATE INDEX idx_erasures_pending ON platform.erasures USING btree (at) WHERE (sent_at IS NULL);

ALTER TABLE platform.erasures ENABLE ROW LEVEL SECURITY;

-- 2. Une lecture fermée, comme celle de `file_removals` : une session n'y voit aucune ligne et n'y écrit pas ; seuls le
--    déclencheur et la connexion d'administration la touchent.
DROP POLICY IF EXISTS erasures_select_none ON platform.erasures;
CREATE POLICY erasures_select_none ON platform.erasures FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.erasures FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.erasures TO authenticated;

-- 3. Ce que cette base est, une ligne : l'identifiant de sa liste, que porte chaque effacement déposé, et l'endroit où elle
--    a été créée. Une base restaurée ou copiée garde la ligne mais change d'endroit : `erasures send` n'y dépose rien.
CREATE FUNCTION platform.erasures_place() RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select s.system_identifier::text || '/' || d.oid::text
    from pg_catalog.pg_control_system() s, pg_catalog.pg_database d where d.datname = pg_catalog.current_database()
$$;

REVOKE ALL ON FUNCTION platform.erasures_place() FROM PUBLIC, anon, authenticated;

CREATE TABLE platform.erasures_origin (
    singleton boolean DEFAULT true NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    place text NOT NULL,
    CONSTRAINT erasures_origin_singleton_check CHECK (singleton)
);

COMMENT ON TABLE platform.erasures_origin IS 'La liste des effacements de cette base : son identifiant (`id`) et l''endroit où elle vit (`place`, `erasures_place()`). Une seule ligne.';

ALTER TABLE ONLY platform.erasures_origin
    ADD CONSTRAINT erasures_origin_pkey PRIMARY KEY (singleton);

ALTER TABLE platform.erasures_origin ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS erasures_origin_select_none ON platform.erasures_origin;
CREATE POLICY erasures_origin_select_none ON platform.erasures_origin FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.erasures_origin FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.erasures_origin TO authenticated;

INSERT INTO platform.erasures_origin (place) SELECT platform.erasures_place();

-- 4. Le déclencheur. Ses arguments : la nature ; le parent dont la suppression emporte la ligne (`orgs`, `teams`, ou vide)
--    et la colonne qui le désigne ; puis les colonnes à garder. Une ligne partie avec son parent n'est pas inscrite : le
--    parent l'est. `security definer` : la session qui efface n'a aucun droit d'écrire la liste.
CREATE FUNCTION platform.record_erasure() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_parent boolean;
begin
  if tg_argv[1] <> '' then
    execute pg_catalog.format('select exists (select 1 from platform.%I p where p.id = $1)', tg_argv[1])
       into v_parent using (v_row ->> tg_argv[2])::uuid;
    if not v_parent then
      return null;
    end if;
  end if;
  insert into platform.erasures (kind, subject)
  select tg_argv[0], pg_catalog.jsonb_object_agg(k.name, v_row -> k.name) from unnest(tg_argv[3:]) as k(name);
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.record_erasure() FROM PUBLIC, anon, authenticated;

-- Une personne oubliée : plus aucune ligne `identities`, ni `members`, que `forget_user` supprime avant. Une correspondance
-- retirée ou remplacée seule n'est pas un oubli.
CREATE FUNCTION platform.record_forgotten_person() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.erasures (kind, subject)
  select 'person', pg_catalog.jsonb_build_object('user_id', g.user_id)
    from (select distinct o.user_id from old_rows o) g
   where not exists (select 1 from platform.identities i where i.user_id = g.user_id)
     and not exists (select 1 from platform.members m where m.user_id = g.user_id);
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.record_forgotten_person() FROM PUBLIC, anon, authenticated;

-- Un contenu mis à la corbeille avec son sous-arbre s'inscrit une fois, par son sommet ; restauré, il annule cette ligne
-- (`node_restored`).
CREATE FUNCTION platform.record_node_trash() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if new.deleted_at is not null then
    insert into platform.erasures (kind, subject)
    select 'node_trashed', pg_catalog.jsonb_build_object('id', new.id)
     where not exists (select 1 from platform.nodes p where p.id = new.parent_id and p.deleted_at = new.deleted_at);
  else
    insert into platform.erasures (kind, subject)
    select 'node_restored', pg_catalog.jsonb_build_object('id', new.id)
     where exists (select 1 from platform.erasures e where e.kind = 'node_trashed' and e.subject = pg_catalog.jsonb_build_object('id', new.id));
  end if;
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.record_node_trash() FROM PUBLIC, anon, authenticated;

-- Un contenu passé à une personne ou à une équipe (`node_moved`), ou sorti de son dossier (`node_left`) : son propriétaire et
-- son dossier d'après, ensemble, pour que le dernier geste dise à lui seul où il est. Le sommet seul s'inscrit : un descendant
-- suit un parent changé dans la même transaction.
CREATE FUNCTION platform.record_node_move() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.erasures (kind, subject)
  select tg_argv[0], pg_catalog.jsonb_build_object('id', new.id, 'parent_id', new.parent_id,
           'owner_kind', new.owner_kind, 'owner_id', coalesce(new.owner_team_id, new.owner_user_id, new.org_id))
   where new.parent_id is distinct from old.parent_id
      or not exists (select 1 from platform.nodes p
                      where p.id = new.parent_id and p.updated_at = pg_catalog.now()
                        and (p.owner_kind, p.owner_team_id, p.owner_user_id) is not distinct from (new.owner_kind, new.owner_team_id, new.owner_user_id));
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.record_node_move() FROM PUBLIC, anon, authenticated;

-- Une règle d'accès : la cible, le sujet et le niveau final, ou `removed`. La règle la plus proche l'emporte : une règle posée
-- ferme autant qu'une règle retirée. Rien pour une cible partie : ses règles partent avec elle.
CREATE FUNCTION platform.record_access_rule() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_rule platform.access_rules := case when tg_op = 'DELETE' then old else new end;
begin
  insert into platform.erasures (kind, subject)
  select 'access_rule', pg_catalog.jsonb_build_object(
           'target_kind', case when v_rule.node_id is null then 'account' else 'node' end, 'target_id', coalesce(v_rule.node_id, v_rule.account_id),
           'subject_kind', case when v_rule.subject_org then 'org' when v_rule.subject_team_id is null then 'user' else 'team' end,
           'subject_id', coalesce(v_rule.subject_team_id, v_rule.subject_user_id, v_rule.org_id),
           'level', case when tg_op = 'DELETE' then 'removed' else v_rule.level end)
   where exists (select 1 from platform.nodes n where n.id = v_rule.node_id) or exists (select 1 from platform.accounts a where a.id = v_rule.account_id);
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.record_access_rule() FROM PUBLIC, anon, authenticated;

-- 5. Ce qui s'inscrit.
CREATE TRIGGER orgs_record_erasure AFTER DELETE ON platform.orgs FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('org', '', '', 'id');
CREATE TRIGGER identities_record_erasure AFTER DELETE ON platform.identities REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION platform.record_forgotten_person();
CREATE TRIGGER members_record_erasure AFTER DELETE ON platform.members FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('member', 'orgs', 'org_id', 'org_id', 'user_id');
CREATE TRIGGER members_record_demotion AFTER UPDATE OF role ON platform.members FOR EACH ROW WHEN (((old.role = 'admin'::text) AND (new.role <> 'admin'::text))) EXECUTE FUNCTION platform.record_erasure('member_role', '', '', 'org_id', 'user_id');
CREATE TRIGGER member_exclusions_record_erasure AFTER INSERT ON platform.member_exclusions FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('member_exclusion', '', '', 'org_id', 'user_id');
CREATE TRIGGER team_members_record_erasure AFTER DELETE ON platform.team_members FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('team_member', 'teams', 'team_id', 'team_id', 'user_id');
CREATE TRIGGER team_members_record_demotion AFTER UPDATE OF role ON platform.team_members FOR EACH ROW WHEN (((old.role = 'lead'::text) AND (new.role <> 'lead'::text))) EXECUTE FUNCTION platform.record_erasure('team_member_role', '', '', 'team_id', 'user_id');
CREATE TRIGGER teams_record_erasure AFTER DELETE ON platform.teams FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('team', 'orgs', 'org_id', 'id', 'org_id');
CREATE TRIGGER platform_staff_record_erasure AFTER DELETE ON platform.platform_staff FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('platform_staff', '', '', 'user_id');
CREATE TRIGGER platform_grants_record_erasure AFTER UPDATE OF revoked_at ON platform.platform_grants FOR EACH ROW WHEN (((old.revoked_at IS NULL) AND (new.revoked_at IS NOT NULL))) EXECUTE FUNCTION platform.record_erasure('platform_grant', '', '', 'id');
CREATE TRIGGER platform_grants_record_deletion AFTER DELETE ON platform.platform_grants FOR EACH ROW WHEN ((old.revoked_at IS NULL)) EXECUTE FUNCTION platform.record_erasure('platform_grant', 'orgs', 'org_id', 'id');
CREATE TRIGGER invitations_record_erasure AFTER UPDATE OF revoked_at ON platform.invitations FOR EACH ROW WHEN (((old.revoked_at IS NULL) AND (new.revoked_at IS NOT NULL))) EXECUTE FUNCTION platform.record_erasure('invitation', '', '', 'id');
CREATE TRIGGER node_shares_record_erasure AFTER UPDATE OF revoked_at ON platform.node_shares FOR EACH ROW WHEN (((old.revoked_at IS NULL) AND (new.revoked_at IS NOT NULL))) EXECUTE FUNCTION platform.record_erasure('node_share', '', '', 'id');
CREATE TRIGGER node_shares_record_deletion AFTER DELETE ON platform.node_shares FOR EACH ROW WHEN ((old.revoked_at IS NULL)) EXECUTE FUNCTION platform.record_erasure('node_share', 'nodes', 'node_id', 'id');
CREATE TRIGGER node_shares_record_reduction AFTER UPDATE OF include_children ON platform.node_shares FOR EACH ROW WHEN ((old.include_children AND (NOT new.include_children))) EXECUTE FUNCTION platform.record_erasure('node_share_reduced', '', '', 'id');
CREATE TRIGGER nodes_record_trash AFTER UPDATE OF deleted_at ON platform.nodes FOR EACH ROW WHEN (((old.deleted_at IS NULL) <> (new.deleted_at IS NULL))) EXECUTE FUNCTION platform.record_node_trash();
CREATE TRIGGER nodes_record_move AFTER UPDATE OF parent_id, path, owner_kind, owner_team_id, owner_user_id ON platform.nodes FOR EACH ROW WHEN (((new.owner_kind = ANY (ARRAY['team'::text, 'user'::text])) AND ((old.owner_kind, old.owner_team_id, old.owner_user_id) IS DISTINCT FROM (new.owner_kind, new.owner_team_id, new.owner_user_id)))) EXECUTE FUNCTION platform.record_node_move('node_moved');
-- Un contenu sorti de son dossier sans passer à une personne ni à une équipe : il quitte les règles et les liens d'où il était.
CREATE TRIGGER nodes_record_leaving AFTER UPDATE OF parent_id ON platform.nodes FOR EACH ROW WHEN (((old.parent_id IS DISTINCT FROM new.parent_id) AND ((new.owner_kind = 'org'::text) OR ((old.owner_kind, old.owner_team_id, old.owner_user_id) IS NOT DISTINCT FROM (new.owner_kind, new.owner_team_id, new.owner_user_id))))) EXECUTE FUNCTION platform.record_node_move('node_left');
-- L'entrée sans invitation refermée, ou réduite d'un domaine au moins ; les domaines ne s'inscrivent pas.
CREATE TRIGGER orgs_record_open_entry AFTER UPDATE OF settings ON platform.orgs FOR EACH ROW WHEN ((((old.settings #>> '{open_entry,enabled}'::text[]) = 'true'::text) AND (((new.settings #>> '{open_entry,enabled}'::text[]) IS DISTINCT FROM 'true'::text) OR (NOT (COALESCE((new.settings #> '{open_entry,email_domains}'::text[]), '[]'::jsonb) @> COALESCE((old.settings #> '{open_entry,email_domains}'::text[]), '[]'::jsonb)))))) EXECUTE FUNCTION platform.record_erasure('open_entry_reduced', '', '', 'id');
-- Un second facteur exigé dans une organisation, ou qui ne l'est plus : le dernier geste compte seul.
CREATE TRIGGER second_factor_orgs_record_requirement AFTER INSERT ON platform.second_factor_orgs FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('second_factor_required', '', '', 'org_id');
CREATE TRIGGER second_factor_orgs_record_lifting AFTER DELETE ON platform.second_factor_orgs FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('second_factor_lifted', 'orgs', 'org_id', 'org_id');
CREATE TRIGGER access_rules_record_change AFTER INSERT OR DELETE OR UPDATE OF level ON platform.access_rules FOR EACH ROW EXECUTE FUNCTION platform.record_access_rule();
-- Un compte désactivé ; réactivé, il annule cette ligne (`account_enabled`).
CREATE TRIGGER accounts_record_disabling AFTER UPDATE OF status ON platform.accounts FOR EACH ROW WHEN (((old.status <> 'disabled'::text) AND (new.status = 'disabled'::text))) EXECUTE FUNCTION platform.record_erasure('account_disabled', '', '', 'id');
CREATE TRIGGER accounts_record_enabling AFTER UPDATE OF status ON platform.accounts FOR EACH ROW WHEN (((old.status = 'disabled'::text) AND (new.status <> 'disabled'::text))) EXECUTE FUNCTION platform.record_erasure('account_enabled', '', '', 'id');
-- Un secret saisi de nouveau, ou effacé, jeton seul compris ; un jeton que le connecteur renouvelle ne s'inscrit pas (il reste un jeton).
CREATE TRIGGER accounts_record_secret AFTER UPDATE OF secret_updated_at, token_ciphertext ON platform.accounts FOR EACH ROW WHEN (((new.token_ciphertext IS NULL) AND ((old.token_ciphertext IS NOT NULL) OR ((old.secret_ciphertext IS NOT NULL) AND (old.secret_updated_at IS DISTINCT FROM new.secret_updated_at))))) EXECUTE FUNCTION platform.record_erasure('account_secret', '', '', 'id');
CREATE TRIGGER accounts_record_erasure AFTER DELETE ON platform.accounts FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('account', 'orgs', 'org_id', 'id');
CREATE TRIGGER connector_activations_record_erasure AFTER INSERT OR UPDATE OF state ON platform.connector_activations FOR EACH ROW WHEN ((new.state = 'inactive'::text)) EXECUTE FUNCTION platform.record_erasure('connector_closed', '', '', 'org_id', 'connector');
CREATE TRIGGER private_connectors_record_erasure AFTER UPDATE OF removed_at ON platform.private_connectors FOR EACH ROW WHEN (((old.removed_at IS NULL) AND (new.removed_at IS NOT NULL))) EXECUTE FUNCTION platform.record_erasure('private_connector', '', '', 'id');
CREATE TRIGGER private_connector_versions_record_erasure AFTER UPDATE OF purged_at ON platform.private_connector_versions FOR EACH ROW WHEN (((old.purged_at IS NULL) AND (new.purged_at IS NOT NULL))) EXECUTE FUNCTION platform.record_erasure('private_connector_version', '', '', 'private_connector_id', 'version');

-- 6. Vider le journal des appels d'une organisation avant une date, à la main, sur la connexion d'administration : le
--    geste et son inscription ensemble. La rétention (`purge_expired`) ne s'inscrit pas : relancée, elle refait le même
--    travail.
CREATE FUNCTION platform.empty_journal(p_org uuid, p_before timestamp with time zone) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  v_count integer;
begin
  if p_org is null or p_before is null or p_before > pg_catalog.now() then
    raise exception 'empty_journal needs an organisation and a date in the past' using errcode = '22023';
  end if;
  delete from platform.journal where org_id = p_org and ts < p_before;
  get diagnostics v_count = row_count;
  insert into platform.erasures (kind, subject) values ('journal', pg_catalog.jsonb_build_object('org_id', p_org, 'before', p_before));
  return v_count;
end
$$;

REVOKE ALL ON FUNCTION platform.empty_journal(p_org uuid, p_before timestamp with time zone) FROM PUBLIC, anon, authenticated;

-- 7. Une ligne quitte la base 120 jours après son effacement, déposée ou non : plus que la garde du stockage et que la plus
--    vieille sauvegarde, la refaire n'aurait plus d'objet. Les lignes jamais déposées sont rendues à part. `journal purge`
--    l'appelle, sous le rôle du serveur sans personne, qui n'a aucun droit sur la table, et `erasures send` aussi : la durée
--    est fixée ici.
CREATE FUNCTION platform.purge_erasures() RETURNS TABLE(sent bigint, never_sent bigint)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    with gone as (delete from platform.erasures e where e.at < pg_catalog.now() - interval '120 days' returning e.sent_at)
    select count(g.sent_at), count(*) - count(g.sent_at) from gone g;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_erasures() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.purge_erasures() TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop function platform.purge_erasures() ;
--   drop function platform.empty_journal(uuid, timestamp with time zone) ;
--   drop function platform.record_erasure(), platform.record_forgotten_person(), platform.record_node_trash(),
--     platform.record_node_move(), platform.record_access_rule() cascade (les déclencheurs partent avec elles) ;
--   drop table platform.erasures_origin ; drop function platform.erasures_place() ;
--   drop table platform.erasures (ce qui n'est pas encore déposé se perd : lancer `erasures send` avant).

-- ====================================================================================================
-- Partie 3 sur 7 : écrite en 20261231200000_platform_effacements_acces_de_l_equipe.sql.
-- ====================================================================================================

-- La révocation de l'équipe plateforme par un client entre dans la liste des effacements (base et portabilité, § Effacements
-- gardés hors de la base ; accès de l'équipe plateforme, § Une révocation du client tient). Sans elle, une sauvegarde
-- restaurée oublierait le blocage, et l'équipe pourrait de nouveau s'ouvrir un accès. Le blocage se refait ; sa levée se
-- revoit à la main, et ne se rejoue jamais seule.
-- Une ligne porte l'organisation et l'origine du blocage, sans la personne qui l'a posé.
-- Additive : trois déclencheurs, aucune table ni colonne ; le paquet précédent marche avec. Un seul bloc ROLLBACK en fin de
-- fichier.

-- Un verrou tenu ailleurs fait échouer la migration au bout de 5 s, sans rien écrire : elle se relance.
SET LOCAL lock_timeout = '5s';

-- Un blocage posé, ou une décision du client qui en remplace un repris par la migration `20261231133000` (`history`).
CREATE TRIGGER platform_access_blocks_record_block AFTER INSERT ON platform.platform_access_blocks FOR EACH ROW WHEN ((new.lifted_at IS NULL)) EXECUTE FUNCTION platform.record_erasure('platform_access_blocked', '', '', 'org_id', 'origin');
CREATE TRIGGER platform_access_blocks_record_decision AFTER UPDATE OF origin ON platform.platform_access_blocks FOR EACH ROW WHEN (((new.lifted_at IS NULL) AND (old.origin = 'history'::text) AND (new.origin <> 'history'::text))) EXECUTE FUNCTION platform.record_erasure('platform_access_blocked', '', '', 'org_id', 'origin');
CREATE TRIGGER platform_access_blocks_record_lifting AFTER UPDATE OF lifted_at ON platform.platform_access_blocks FOR EACH ROW WHEN (((old.lifted_at IS NULL) AND (new.lifted_at IS NOT NULL))) EXECUTE FUNCTION platform.record_erasure('platform_access_allowed', '', '', 'org_id');

-- Les blocages en cours, posés avant ces déclencheurs, à leur date : une sauvegarde plus vieille qu'eux les oublierait.
INSERT INTO platform.erasures (kind, subject, at)
  SELECT 'platform_access_blocked', pg_catalog.jsonb_build_object('org_id', b.org_id, 'origin', b.origin), b.blocked_at
    FROM platform.platform_access_blocks b
   WHERE b.lifted_at IS NULL AND b.blocked_at > pg_catalog.now() - interval '120 days';

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop trigger platform_access_blocks_record_block on platform.platform_access_blocks ;
--   drop trigger platform_access_blocks_record_decision on platform.platform_access_blocks ;
--   drop trigger platform_access_blocks_record_lifting on platform.platform_access_blocks ;
--   delete from platform.erasures where kind in ('platform_access_blocked', 'platform_access_allowed') (le paquet précédent
--     ne connaît pas ces natures).

-- ====================================================================================================
-- Partie 4 sur 7 : écrite en 20261231201500_platform_effacements_acces.sql.
-- ====================================================================================================

-- La liste des effacements, suite (base et portabilité, § Effacements gardés hors de la base) : les retraits d'accès que
-- `20261231190000` n'inscrivait pas. Un connecteur refermé à une organisation ou à l'équipe plateforme, une application OAuth
-- retirée ou remplacée, une adresse retirée, un accès de l'équipe raccourci, une autorisation à révoquer chez un tiers, un nom
-- d'origine oublié. Même règle : le déclencheur inscrit dans la transaction du geste, quel que soit son chemin, une nature,
-- des identifiants techniques et une date ; ni nom, ni adresse, ni domaine, ni secret, ni empreinte d'une autorisation.
-- Ce qui se refait seul et ce qui se revoit à la main : `cli/erasures-kinds-access.mjs`.
-- Additive : ni table, ni colonne, ni ligne réécrite ; le paquet de la version précédente marche avec. Un seul bloc ROLLBACK.

-- Un verrou tenu ailleurs fait échouer la migration au bout de 5 s, sans rien écrire : elle se relance.
SET LOCAL lock_timeout = '5s';

-- 1. Une adresse retirée. Son nom est sa clé : la ligne ne le porte pas, ni son empreinte, qu'on retrouverait en essayant des
--    noms. Elle porte la date à laquelle l'adresse a été rattachée. `alone` : aucune autre adresse de l'organisation n'a la
--    même date ; sinon la date ne suffit pas à la désigner, et une personne la choisit.
CREATE FUNCTION platform.record_org_domain() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.erasures (kind, subject)
  select 'org_domain', pg_catalog.jsonb_build_object('org_id', old.org_id, 'created_at', old.created_at,
           'alone', not exists (select 1 from platform.org_domains d where d.org_id = old.org_id and d.created_at = old.created_at))
   where exists (select 1 from platform.orgs o where o.id = old.org_id);
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.record_org_domain() FROM PUBLIC, anon, authenticated;

-- 2. Un nom d'origine retiré des contenus repris d'une autre plateforme : une ligne par organisation et par transaction,
--    quel que soit le nombre de contenus. Le nom ne s'inscrit pas.
CREATE FUNCTION platform.record_forgotten_origin() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
begin
  if tg_table_name = 'node_origins' then
    select n.org_id into v_org from platform.nodes n where n.id = new.node_id;
  else
    select b.org_id into v_org from platform.blocks b where b.id = new.block_id and b.state = new.block_state;
  end if;
  insert into platform.erasures (kind, subject)
  select 'origins_forgotten', pg_catalog.jsonb_build_object('org_id', v_org)
   where v_org is not null
     and not exists (select 1 from platform.erasures e
                      where e.sent_at is null and e.at = pg_catalog.now() and e.kind = 'origins_forgotten'
                        and e.subject = pg_catalog.jsonb_build_object('org_id', v_org));
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.record_forgotten_origin() FROM PUBLIC, anon, authenticated;

-- 3. Ce qui s'inscrit.
-- Un connecteur refermé à une organisation ; son ouverture changée, ou rouverte : le dernier geste compte seul.
CREATE TRIGGER connector_openings_record_closing AFTER DELETE ON platform.connector_openings FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('connector_opening_closed', 'orgs', 'org_id', 'org_id', 'connector');
CREATE TRIGGER connector_openings_record_opening AFTER INSERT ON platform.connector_openings FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('connector_opening_changed', '', '', 'org_id', 'connector');
CREATE TRIGGER connector_openings_record_change AFTER UPDATE OF application, domains ON platform.connector_openings FOR EACH ROW WHEN (((old.application, old.domains) IS DISTINCT FROM (new.application, new.domains))) EXECUTE FUNCTION platform.record_erasure('connector_opening_changed', '', '', 'org_id', 'connector');
-- Un connecteur dont les comptes d'un client se ferment à l'équipe plateforme : la ligne ajoutée est la fermeture.
CREATE TRIGGER staff_closed_connectors_record_closing AFTER INSERT ON platform.staff_closed_connectors FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('staff_connector_closed', '', '', 'connector');
-- Une application OAuth retirée, ou saisie de nouveau. Une saisie écrit toujours `client_id` ; `account reseal`, qui chiffre
-- le même secret avec une autre clé, ne l'écrit pas et ne s'inscrit pas.
CREATE TRIGGER private_connector_applications_record_removal AFTER DELETE ON platform.private_connector_applications FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('private_application_removed', 'orgs', 'org_id', 'private_connector_id');
CREATE TRIGGER private_connector_applications_record_replacement AFTER UPDATE OF client_id ON platform.private_connector_applications FOR EACH ROW WHEN (((old.client_id, old.client_secret_ciphertext) IS DISTINCT FROM (new.client_id, new.client_secret_ciphertext))) EXECUTE FUNCTION platform.record_erasure('private_application_replaced', '', '', 'private_connector_id');
CREATE TRIGGER org_oauth_applications_record_removal AFTER DELETE ON platform.org_oauth_applications FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('org_application_removed', 'orgs', 'org_id', 'id');
CREATE TRIGGER org_oauth_applications_record_replacement AFTER UPDATE OF client_id ON platform.org_oauth_applications FOR EACH ROW WHEN (((old.client_id, old.client_secret_ciphertext) IS DISTINCT FROM (new.client_id, new.client_secret_ciphertext))) EXECUTE FUNCTION platform.record_erasure('org_application_replaced', '', '', 'id');
CREATE TRIGGER org_domains_record_removal AFTER DELETE ON platform.org_domains FOR EACH ROW EXECUTE FUNCTION platform.record_org_domain();
-- Un accès de l'équipe plateforme dont l'échéance avance ; prolongé, il ne s'inscrit pas.
CREATE TRIGGER platform_grants_record_shortening AFTER UPDATE OF expires_at ON platform.platform_grants FOR EACH ROW WHEN (((new.revoked_at IS NULL) AND (new.expires_at IS NOT NULL) AND ((old.expires_at IS NULL) OR (new.expires_at < old.expires_at)))) EXECUTE FUNCTION platform.record_erasure('platform_grant_shortened', '', '', 'id', 'expires_at');
-- Une autorisation à révoquer chez un tiers, puis réglée ; réglée aussi quand son organisation ou sa personne part, d'où
-- l'absence de parent. Celle qu'aucun essai n'a révoquée (sans jeton) quitte la base à son terme sans être réglée.
CREATE TRIGGER pending_revocations_record_pending AFTER INSERT ON platform.pending_revocations FOR EACH ROW EXECUTE FUNCTION platform.record_erasure('revocation_pending', '', '', 'id', 'org_id', 'user_id', 'connector');
CREATE TRIGGER pending_revocations_record_settling AFTER DELETE ON platform.pending_revocations FOR EACH ROW WHEN ((old.token_ciphertext IS NOT NULL)) EXECUTE FUNCTION platform.record_erasure('revocation_settled', '', '', 'id');
CREATE TRIGGER node_origins_record_forgetting AFTER UPDATE OF created_by, updated_by ON platform.node_origins FOR EACH ROW WHEN ((((old.created_by IS NOT NULL) AND (new.created_by IS NULL)) OR ((old.updated_by IS NOT NULL) AND (new.updated_by IS NULL)))) EXECUTE FUNCTION platform.record_forgotten_origin();
CREATE TRIGGER row_origins_record_forgetting AFTER UPDATE OF created_by, updated_by ON platform.row_origins FOR EACH ROW WHEN ((((old.created_by IS NOT NULL) AND (new.created_by IS NULL)) OR ((old.updated_by IS NOT NULL) AND (new.updated_by IS NULL)))) EXECUTE FUNCTION platform.record_forgotten_origin();

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop trigger connector_openings_record_closing on platform.connector_openings ;
--   drop trigger connector_openings_record_opening on platform.connector_openings ;
--   drop trigger connector_openings_record_change on platform.connector_openings ;
--   drop trigger staff_closed_connectors_record_closing on platform.staff_closed_connectors ;
--   drop trigger private_connector_applications_record_removal on platform.private_connector_applications ;
--   drop trigger private_connector_applications_record_replacement on platform.private_connector_applications ;
--   drop trigger org_oauth_applications_record_removal on platform.org_oauth_applications ;
--   drop trigger org_oauth_applications_record_replacement on platform.org_oauth_applications ;
--   drop trigger platform_grants_record_shortening on platform.platform_grants ;
--   drop trigger pending_revocations_record_pending on platform.pending_revocations ;
--   drop trigger pending_revocations_record_settling on platform.pending_revocations ;
--   drop function platform.record_org_domain(), platform.record_forgotten_origin() cascade (leurs trois déclencheurs avec elles) ;
--   les lignes déjà inscrites restent : le paquet précédent les dépose, mais arrête un rejeu sur leur nature.

-- ====================================================================================================
-- Partie 5 sur 7 : écrite en 20270101120000_platform_file_memoire_de_service.sql.
-- ====================================================================================================

-- File de travail : la mémoire de service d'une ligne et le compte de ses réservations sans écriture (tableaux, § File de
-- travail : mémoire de service et plafond de reprises). `last_claimed_at` range la file, la création tenant lieu de date
-- pour une ligne jamais servie ; `unwritten_claims` compte les réservations depuis la dernière écriture. La mise de côté
-- se calcule : elle ne se range pas. Aucune policy ni aucun déclencheur ne change : qui écrit la ligne tient les deux.
-- Additive, aucune ligne reprise ; le paquet de la version précédente marche avec. La création de l'index fait attendre
-- les lectures et les écritures de `blocks` : sa durée suit leur nombre (note de la migration).

-- Un verrou tenu ailleurs fait échouer la migration au bout de 5 s, sans rien écrire : elle se relance.
SET LOCAL lock_timeout = '5s';

ALTER TABLE platform.blocks
  ADD COLUMN last_claimed_at timestamp with time zone,
  ADD COLUMN unwritten_claims integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT blocks_unwritten_claims_check CHECK (unwritten_claims >= 0);

-- L'ordre de la file, rangé par la base. `idx_blocks_node_id_updated_at_key` reste : le paquet précédent le lit.
CREATE INDEX idx_blocks_node_id_last_claimed_at ON platform.blocks USING btree (node_id, (COALESCE(last_claimed_at, created_at)), updated_at, key) WHERE ((state = 'published'::text) AND (type = 'row'::text));

-- La modification seule : une ligne naît jamais servie. `platform_server` hérite d'`authenticated`.
GRANT UPDATE (last_claimed_at, unwritten_claims) ON platform.blocks TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop index platform.idx_blocks_node_id_last_claimed_at ;
--   alter table platform.blocks drop column unwritten_claims, drop column last_claimed_at ;
--   la date de dernier service et le compte de chaque ligne se perdent ; aucune donnée d'un tableau ne change.

-- ====================================================================================================
-- Partie 6 sur 7 : écrite en 20270102060700_platform_purge_du_transit_sous_le_role_du_serveur.sql.
-- ====================================================================================================

-- La purge des fichiers en transit sous le rôle du serveur (base et portabilité, § Port de base) : `oto-platform transit
-- purge` tournait sur la connexion d'administration. Elle se connecte désormais comme `journal purge` et `comments notify`
-- (`20261229193100`) : par la connexion du serveur (`PLATFORM_DATABASE_URL`), sous `platform_server`, sans personne. Ce
-- rôle ne voit aucune ligne de `files`, `file_removals`, `erased_files` ni `orgs` sans personne : chaque geste passe par
-- une fonction `security definer`, `search_path` vide, accordée à lui seul, qui refuse une transaction portant une
-- personne (42501). Chaque condition de la purge est jugée ici, à l'horloge de la base : aucun argument n'élargit ce
-- qu'une fonction rend ou efface. `p_orgs` ne fait que restreindre, à des organisations ; nul, toutes : la commande passe
-- nul, les essais d'une base partagée nomment les leurs.
--
-- 1. `transit_purge_rows(organisations)` : les traces d'effacement passé leurs 30 jours, les fichiers en transit échus (le
--    prédicat de `purge_transit_files`) et les envois vers une page jamais confirmés au bout de 24 heures. Rend les trois
--    nombres et l'heure de la passe. Les déclencheurs de `files` posent la trace et mettent chaque objet en file.
-- 2. `transit_purge_queue(heure de la passe, après, jusqu'à, organisations)`, en lecture : huit entrées de la file au plus,
--    dans l'ordre de leur clé, avec ce qui dit quels objets retirer. Jamais une entrée plus récente que la passe, ni celle
--    d'un objet rangé sous `transit/` avant 10 minutes : une garde commencée avant la suppression a pu copier l'objet à
--    l'adresse d'un fichier joint, et une copie arrivée après la passe ne serait plus reprise.
-- 3. `transit_purge_settle(fichier, heure, objet à part, ligne présente, heure de la passe)` : efface l'entrée lue, et elle
--    seule : une ligne supprimée depuis la lecture a remis la sienne en file, avec une autre heure. Elle ne part que si la
--    ligne du fichier est présente (rien de plus à retirer), ou passé 10 minutes en file : l'adresse d'envoi (5 minutes)
--    reprend un objet une fois qu'il est supprimé, l'entrée reste donc jusqu'à ce qu'elle ait expiré.
-- 4. `transit_purge_orgs(organisations)`, en lecture : l'identifiant de chaque organisation, et rien d'autre, pour retirer
--    du stockage ses exports échus, qu'aucune ligne n'inscrit.
-- Additive : aucune table, colonne, policy ni index ; aucune ligne réécrite. Le paquet sans elle échoue sur cette commande
-- seule, sans rien supprimer ; un paquet plus ancien avec elle ne les appelle pas.

CREATE FUNCTION platform.transit_purge_rows(p_orgs uuid[])
    RETURNS TABLE(files bigint, unconfirmed bigint, traces bigint, started timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_files bigint;
  v_unconfirmed bigint;
  v_traces bigint;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  delete from platform.erased_files e
   where e.keep_until <= pg_catalog.now() and (p_orgs is null or e.org_id = any (p_orgs));
  get diagnostics v_traces = row_count;
  delete from platform.files f
   where f.node_id is null and f.expires_at <= pg_catalog.now() and (p_orgs is null or f.org_id = any (p_orgs));
  get diagnostics v_files = row_count;
  delete from platform.files f
   where f.node_id is not null and f.status = 'pending' and f.created_at <= pg_catalog.now() - interval '24 hours'
     and (p_orgs is null or f.org_id = any (p_orgs));
  get diagnostics v_unconfirmed = row_count;
  return query select v_files, v_unconfirmed, v_traces, pg_catalog.now();
end
$$;

REVOKE ALL ON FUNCTION platform.transit_purge_rows(p_orgs uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.transit_purge_rows(p_orgs uuid[]) TO platform_server;

-- L'heure de la passe vient de l'appelant : bornée par l'horloge de la base, une heure à venir n'avance rien, et nulle, elle
-- ne rend rien.
CREATE FUNCTION platform.transit_purge_queue(p_started timestamp with time zone, p_after uuid, p_until uuid, p_orgs uuid[])
    RETURNS TABLE(file_id uuid, org_id uuid, transit_object boolean, queued_at timestamp with time zone, present boolean, present_apart boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select r.file_id, r.org_id, r.transit_object, r.queued_at, f.id is not null, coalesce(f.transit_object, false)
      from platform.file_removals r
      left join platform.files f on f.org_id = r.org_id and f.id = r.file_id
     where r.queued_at <= p_started - case when r.transit_object then interval '10 minutes' else interval '0' end
       and r.queued_at <= pg_catalog.now() - case when r.transit_object then interval '10 minutes' else interval '0' end
       and (p_orgs is null or r.org_id = any (p_orgs))
       and (p_after is null or r.file_id > p_after)
       and (p_until is null or r.file_id <= p_until)
     order by r.file_id limit 8;
end
$$;

REVOKE ALL ON FUNCTION platform.transit_purge_queue(p_started timestamp with time zone, p_after uuid, p_until uuid, p_orgs uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.transit_purge_queue(p_started timestamp with time zone, p_after uuid, p_until uuid, p_orgs uuid[]) TO platform_server;

-- `p_present` est ce que la lecture a rendu, et la ligne est relue ici : l'un sans l'autre, l'entrée attend son délai.
CREATE FUNCTION platform.transit_purge_settle(p_file uuid, p_queued_at timestamp with time zone, p_transit_object boolean, p_present boolean, p_started timestamp with time zone)
    RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  delete from platform.file_removals r
   where r.file_id = p_file and r.queued_at = p_queued_at and r.transit_object = p_transit_object
     and ((p_present and exists (select 1 from platform.files f where f.org_id = r.org_id and f.id = r.file_id))
          or (r.queued_at <= p_started - interval '10 minutes' and r.queued_at <= pg_catalog.now() - interval '10 minutes'));
end
$$;

REVOKE ALL ON FUNCTION platform.transit_purge_settle(p_file uuid, p_queued_at timestamp with time zone, p_transit_object boolean, p_present boolean, p_started timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.transit_purge_settle(p_file uuid, p_queued_at timestamp with time zone, p_transit_object boolean, p_present boolean, p_started timestamp with time zone) TO platform_server;

CREATE FUNCTION platform.transit_purge_orgs(p_orgs uuid[]) RETURNS SETOF uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select o.id from platform.orgs o where p_orgs is null or o.id = any (p_orgs) order by o.id;
end
$$;

REVOKE ALL ON FUNCTION platform.transit_purge_orgs(p_orgs uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.transit_purge_orgs(p_orgs uuid[]) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop function platform.transit_purge_rows(uuid[]) ; drop function platform.transit_purge_orgs(uuid[]) ;
--   drop function platform.transit_purge_queue(timestamp with time zone, uuid, uuid, uuid[]) ;
--   drop function platform.transit_purge_settle(uuid, timestamp with time zone, boolean, boolean, timestamp with time zone).

-- ====================================================================================================
-- Partie 7 sur 7 : écrite en 20270102080000_platform_regions_d_une_application_oauth.sql.
-- ====================================================================================================

-- Migration : platform_regions_d_une_application_oauth
-- Description : la région d'une application OAuth d'organisation, et l'oubli de l'organisation du tiers
-- (`docs/conception/application-oauth-d-une-organisation.md` § Un tiers à régions).
--   1. `org_oauth_applications.address` admet, en plus d'une adresse de connexion, les régions de Zoho, une à une.
--   2. `accounts.provider_org_id` : l'organisation du tiers sous laquelle un compte a été rangé ; il ne sert que tant que son
--      application tient la même. Reprise depuis l'application pour les comptes déjà rangés.
--   3. `forget_provider_organization` : un administrateur efface l'organisation du tiers retenue ; les comptes de
--      l'application passent à reconnecter.
-- Additive : une contrainte élargie, une colonne nullable, une fonction neuve ; seules lignes réécrites, les comptes déjà connectés
-- par l'application d'une organisation qui tient une organisation du tiers. Le paquet précédent sert sur cette base tant
-- qu'aucune application à région n'est saisie. Un seul bloc ROLLBACK en fin de fichier.
SET LOCAL lock_timeout = '5s';

-- 1. La liste est exacte ; le code refuse en plus la valeur d'un autre tiers. Une région de plus demande une migration.
ALTER TABLE platform.org_oauth_applications DROP CONSTRAINT org_oauth_applications_address_check,
    ADD CONSTRAINT org_oauth_applications_address_check CHECK (((address = ANY (ARRAY['com'::text, 'eu'::text])) OR (address ~ '^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.(sandbox|develop|scratch|demo|patch|free|trailblaze))?\.my\.salesforce\.com$'::text)));
COMMENT ON COLUMN platform.org_oauth_applications.address IS 'Adresse de connexion de l''organisation chez le tiers, ou sa région, saisie avec le client et le secret ; nulle : le tiers a des adresses fixes.';

-- 2. Au rôle du serveur seul, comme celle de l'application : une personne ne la lit ni ne l'écrit.
ALTER TABLE platform.accounts ADD COLUMN provider_org_id text;
ALTER TABLE ONLY platform.accounts
    ADD CONSTRAINT accounts_provider_org_check CHECK (((provider_org_id IS NULL) OR ((char_length(provider_org_id) >= 1) AND (char_length(provider_org_id) <= 200))));
COMMENT ON COLUMN platform.accounts.provider_org_id IS 'Organisation du tiers sous laquelle le compte a été rangé, par une application à adresse de connexion ; autre que celle de l''application : le compte est à reconnecter.';
GRANT SELECT(provider_org_id), UPDATE(provider_org_id) ON TABLE platform.accounts TO platform_server;
UPDATE platform.accounts a SET provider_org_id = o.provider_org_id
  FROM platform.org_oauth_applications o
 WHERE o.org_id = a.org_id AND o.id = a.application_id AND o.provider_org_id IS NOT NULL;

-- 3. À qui administre l'organisation, comme la saisie de l'application : il ne voit ni n'écrit les comptes personnels des autres.
CREATE FUNCTION platform.forget_provider_organization(p_application uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
begin
  select o.org_id into v_org from platform.org_oauth_applications o where o.id = p_application for update;
  if v_org is null or v_org not in (select platform.member_orgs()) or not platform.may_open_provider(v_org) then
    raise exception 'platform.org_oauth_applications: only an administrator of the organisation forgets the organization it keeps' using errcode = '42501';
  end if;
  update platform.org_oauth_applications o set provider_org_id = null where o.id = p_application;
  update platform.accounts a set status = 'error', status_reason = left(p_reason, 500)
   where a.org_id = v_org and a.application_id = p_application and a.status = 'active';
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_provider_organization(p_application uuid, p_reason text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.forget_provider_organization(p_application uuid, p_reason text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   d'abord retirer les comptes, les autorisations à révoquer puis les applications dont `address` est une région ;
--   drop function platform.forget_provider_organization(uuid, text) ;
--   alter table platform.accounts drop column provider_org_id ;
--   alter table platform.org_oauth_applications drop constraint org_oauth_applications_address_check, puis la contrainte et
--   le commentaire de 20261231133000 (partie 5).
