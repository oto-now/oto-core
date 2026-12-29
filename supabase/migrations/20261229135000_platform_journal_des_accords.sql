-- Le journal des accords donnés avant un branchement hébergé (`docs/conception/connecteurs-et-comptes.md` § Journal des
-- accords ; proposé). `terms_version` sur le compte dit sous quel texte il sert ; ce journal garde la preuve, à part du
-- compte, et lui survit.
-- 1. `terms_texts` : le texte exact de chaque version (deux langues, titre, bouton, cases), rangé au premier accord ;
--    jamais modifié. `archive_terms_text` rend faux si la version est déjà rangée sous un autre texte.
-- 2. `terms_agreements` : une ligne par accord donné. La personne (identifiant, adresse), l'organisation, le connecteur,
--    la version, les cases, la langue affichée, la date ; rien du compte. Seule `disconnected_at` change. Aucune clé vers la personne,
--    l'organisation ni le connecteur : leur suppression n'emporte aucune ligne.
-- 3. Le lien est du côté du compte : `accounts.terms_agreements`, les accords sous lesquels il est branché, le dernier
--    en fin de liste ; `hosted_link_requests.terms_agreement_id`, celui d'une demande.
-- 4. `disconnected_at` : posée par la base, quelle que soit la voie (désactivation, retrait d'un siège ou d'un membre,
--    suppression du compte, de la personne ou de l'organisation, identifiant du compte remplacé), dès qu'aucun compte en
--    service ne porte plus l'accord ; effacée si un compte qui le porte est remis en service.
-- 5. `purge_terms_agreements` : cinq ans après le débranchement ; trente jours pour un accord qui n'a rien branché. Appelée
--    par `oto-platform journal purge`, et au passage à chaque accord neuf. Les textes, sans personne, restent.
--
-- Lecture : aucune session, aucun administrateur ; `oto-platform agreements read`, sur la connexion d'administration, la
-- trace au journal de l'équipe plateforme. Écriture : le rôle du serveur seul, par les fonctions ci-dessous.
--
-- Additif : deux tables, deux colonnes, aucune ligne réécrite. S'applique avant le code qui y écrit ; le paquet
-- d'avant marche avec, sans y écrire. Un compte branché avant elle n'a aucun accord : il sert, et le texte se demande à sa
-- reconnexion ou à sa réactivation.

CREATE TABLE platform.terms_texts (
    connector text NOT NULL,
    version text NOT NULL,
    content jsonb NOT NULL,
    archived_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT terms_texts_content_check CHECK ((jsonb_typeof(content) = 'object'::text))
);

COMMENT ON TABLE platform.terms_texts IS 'Le texte exact de chaque version acceptée avant un branchement hébergé, français et anglais. Jamais modifié. Aucune session ne le lit.';

ALTER TABLE ONLY platform.terms_texts
    ADD CONSTRAINT terms_texts_pkey PRIMARY KEY (connector, version);

CREATE TABLE platform.terms_agreements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    user_email text NOT NULL,
    org_id uuid NOT NULL,
    connector text NOT NULL,
    version text NOT NULL,
    checks text[] NOT NULL,
    locale text NOT NULL,
    accepted_at timestamp with time zone DEFAULT now() NOT NULL,
    disconnected_at timestamp with time zone,
    CONSTRAINT terms_agreements_checks_check CHECK ((cardinality(checks) > 0)),
    CONSTRAINT terms_agreements_email_check CHECK ((user_email <> ''::text)),
    CONSTRAINT terms_agreements_locale_check CHECK ((locale = ANY (ARRAY['fr'::text, 'en'::text])))
);

COMMENT ON TABLE platform.terms_agreements IS 'Une ligne par accord donné avant un branchement hébergé, sans rien du compte. Seule la date du débranchement change. Survit au compte, à la personne et à l''organisation ; effacée cinq ans après le débranchement. Aucune session ne la lit.';

ALTER TABLE ONLY platform.terms_agreements
    ADD CONSTRAINT terms_agreements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform.terms_agreements
    ADD CONSTRAINT terms_agreements_text_fkey FOREIGN KEY (connector, version) REFERENCES platform.terms_texts(connector, version) ON DELETE RESTRICT;

CREATE INDEX idx_terms_agreements_disconnected_at ON platform.terms_agreements USING btree (disconnected_at, accepted_at);

CREATE INDEX idx_terms_agreements_org_id_user_id ON platform.terms_agreements USING btree (org_id, user_id);

ALTER TABLE platform.terms_texts ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.terms_agreements ENABLE ROW LEVEL SECURITY;

-- Une lecture fermée, comme celle du grand livre : une session n'y voit aucune ligne, la personne et l'administrateur
-- compris, et n'y écrit pas.
DROP POLICY IF EXISTS terms_texts_select_none ON platform.terms_texts;
CREATE POLICY terms_texts_select_none ON platform.terms_texts FOR SELECT TO authenticated USING (false);
DROP POLICY IF EXISTS terms_agreements_select_none ON platform.terms_agreements;
CREATE POLICY terms_agreements_select_none ON platform.terms_agreements FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.terms_texts FROM PUBLIC, anon, authenticated, platform_server;
REVOKE ALL ON TABLE platform.terms_agreements FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.terms_texts TO authenticated;
GRANT SELECT ON TABLE platform.terms_agreements TO authenticated;

-- Rien ne se réécrit, même par une fonction à venir : hors de la date du débranchement, toute modification est refusée.
CREATE FUNCTION platform.terms_proof_is_final() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if pg_catalog.to_jsonb(new) - 'disconnected_at' is distinct from pg_catalog.to_jsonb(old) - 'disconnected_at' then
    raise exception '% is never rewritten', tg_table_name using errcode = '42501';
  end if;
  return new;
end
$$;

REVOKE ALL ON FUNCTION platform.terms_proof_is_final() FROM PUBLIC;

CREATE TRIGGER terms_texts_final BEFORE UPDATE ON platform.terms_texts FOR EACH ROW EXECUTE FUNCTION platform.terms_proof_is_final();
CREATE TRIGGER terms_agreements_final BEFORE UPDATE ON platform.terms_agreements FOR EACH ROW EXECUTE FUNCTION platform.terms_proof_is_final();

ALTER TABLE platform.accounts ADD COLUMN terms_agreements uuid[] DEFAULT '{}'::uuid[] NOT NULL;
ALTER TABLE platform.hosted_link_requests ADD COLUMN terms_agreement_id uuid;

COMMENT ON COLUMN platform.accounts.terms_agreements IS 'Les accords (terms_agreements) sous lesquels le compte est branché, le dernier en fin de liste. Sans clé : l''accord survit au compte.';

GRANT SELECT(terms_agreements), UPDATE(terms_agreements) ON TABLE platform.accounts TO platform_server;
GRANT INSERT(terms_agreement_id) ON TABLE platform.hosted_link_requests TO platform_server;

-- La date du débranchement de ces accords, d'après les comptes en service (branchés chez le tiers, pas désactivés) qui les
-- portent. Les accords d'abord verrouillés, dans un ordre fixe : deux comptes du même accord débranchés en même temps
-- s'attendent, et le second voit le premier.
CREATE FUNCTION platform.settle_terms_agreements(p_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform 1 from platform.terms_agreements g where g.id = any (p_ids) order by g.id for update;
  update platform.terms_agreements g
     set disconnected_at = case when g.disconnected_at is null then pg_catalog.now() end
   where g.id = any (p_ids)
     and (g.disconnected_at is not null) = exists (
           select 1 from platform.accounts a
            where a.org_id = g.org_id and a.status <> 'disabled' and a.linked_id is not null and g.id = any (a.terms_agreements));
end
$$;

REVOKE ALL ON FUNCTION platform.settle_terms_agreements(p_ids uuid[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION platform.accounts_settle_terms() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_ids uuid[];
begin
  v_ids := case tg_op when 'DELETE' then old.terms_agreements when 'INSERT' then new.terms_agreements else old.terms_agreements || new.terms_agreements end;
  if pg_catalog.cardinality(v_ids) > 0 then
    perform platform.settle_terms_agreements(v_ids);
  end if;
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.accounts_settle_terms() FROM PUBLIC;

CREATE TRIGGER accounts_settle_terms AFTER INSERT OR DELETE OR UPDATE OF status, linked_id, terms_agreements ON platform.accounts FOR EACH ROW EXECUTE FUNCTION platform.accounts_settle_terms();

-- Un compte dont l'identifiant chez le tiers est remplacé n'est plus branché sous ses accords d'avant : la liaison y range
-- ensuite le sien (`keepTerms`).
CREATE FUNCTION platform.accounts_reset_terms() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  new.terms_agreements := '{}';
  new.terms_version := null;
  new.terms_accepted_at := null;
  return new;
end
$$;

REVOKE ALL ON FUNCTION platform.accounts_reset_terms() FROM PUBLIC;

CREATE TRIGGER accounts_reset_terms BEFORE UPDATE OF linked_id ON platform.accounts FOR EACH ROW WHEN (((old.linked_id IS NOT NULL) AND (old.linked_id IS DISTINCT FROM new.linked_id))) EXECUTE FUNCTION platform.accounts_reset_terms();

-- Range le texte d'une version au premier accord ; vrai si le texte rangé est bien celui-ci.
CREATE FUNCTION platform.archive_terms_text(p_connector text, p_version text, p_content jsonb) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.terms_texts (connector, version, content) values (p_connector, p_version, p_content)
    on conflict (connector, version) do nothing;
  return (select t.content = p_content from platform.terms_texts t where t.connector = p_connector and t.version = p_version);
end
$$;

REVOKE ALL ON FUNCTION platform.archive_terms_text(p_connector text, p_version text, p_content jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.archive_terms_text(p_connector text, p_version text, p_content jsonb) TO platform_server;

CREATE FUNCTION platform.purge_terms_agreements() RETURNS TABLE(disconnected bigint, never_connected bigint)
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
  return next;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_terms_agreements() FROM PUBLIC, anon, authenticated;

-- Écrit l'accord de la personne connectée, pour une organisation dont elle est membre, et rend son identifiant. Les lignes
-- échues partent d'abord.
CREATE FUNCTION platform.record_terms_agreement(p_org uuid, p_connector text, p_version text, p_checks text[], p_locale text, p_email text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_id uuid;
begin
  if not coalesce(p_org in (select platform.member_orgs()), false) then
    raise exception 'organisation not reachable' using errcode = '42501';
  end if;
  perform platform.purge_terms_agreements();
  insert into platform.terms_agreements (user_id, user_email, org_id, connector, version, checks, locale)
  values ((select auth.uid()), p_email, p_org, p_connector, p_version, p_checks, p_locale)
  returning id into v_id;
  return v_id;
end
$$;

REVOKE ALL ON FUNCTION platform.record_terms_agreement(p_org uuid, p_connector text, p_version text, p_checks text[], p_locale text, p_email text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.record_terms_agreement(p_org uuid, p_connector text, p_version text, p_checks text[], p_locale text, p_email text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; efface les preuves gardées : les exporter d'abord)
--   drop trigger accounts_settle_terms on platform.accounts ; drop trigger accounts_reset_terms on platform.accounts ;
--   drop function platform.accounts_settle_terms() ; drop function platform.accounts_reset_terms() ;
--   drop function platform.record_terms_agreement(uuid, text, text, text[], text, text) ; drop function platform.purge_terms_agreements() ;
--   drop function platform.archive_terms_text(text, text, jsonb) ; drop function platform.settle_terms_agreements(uuid[]) ;
--   alter table platform.accounts drop column terms_agreements ;
--   alter table platform.hosted_link_requests drop column terms_agreement_id ;
--   drop table platform.terms_agreements ; drop table platform.terms_texts ; drop function platform.terms_proof_is_final().
