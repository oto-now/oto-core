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
