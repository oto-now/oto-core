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
