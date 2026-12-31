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
