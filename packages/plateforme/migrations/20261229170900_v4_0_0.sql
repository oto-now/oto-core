-- Version 4.0.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 11 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne des parties
-- n'est changée ; une est ajoutée ci-dessous, le plafond d'attente.

-- Au-delà de 5 s d'attente d'un verrou (`accounts` et `hosted_link_requests`, qui gagnent des colonnes), la migration échoue sans
-- rien écrire, plutôt qu'attendre derrière une longue transaction en bloquant les autres ; elle se relance. Pour cette
-- transaction seule : la CLI applique chaque fichier dans la sienne.
SET LOCAL lock_timeout = '5s';

-- ====================================================================================================
-- Partie 1 sur 11 : écrite en 20261229134000_platform_debranchement_d_un_compte.sql.
-- ====================================================================================================

-- Débrancher le compte d'un autre sans le gérer (`docs/conception/droits-d-acces.md` § Compte jamais partagé ; proposé).
-- Un connecteur peut déclarer que ses comptes ne se partagent jamais (`accountsNeverShared`) : l'administrateur n'a alors
-- aucun niveau sur le compte d'un membre, que les gardes de `platform.accounts` lui refusent donc de modifier.
--
-- `disconnect_account(compte)` : `disconnectUnsharedAccount` (`server/connectors/unshared-accounts.ts`), une fois décidé
-- par le service. À qui administre l'organisation du compte (`is_org_admin`), relu ici : passe le compte `disabled`, rien
-- d'autre (ni secret, ni identifiant chez le tiers, ni règle). Rend `false` sans rien écrire sinon (compte inconnu, d'une
-- organisation que l'appelant n'administre pas). Réservée au rôle du serveur : la base ne connaît pas la déclaration du
-- connecteur, le service seul dit que ce compte est de ceux qu'on débranche ainsi.
--
-- Additif : aucune table, colonne, policy ni index. S'applique avant le code qui l'appelle.
CREATE FUNCTION platform.disconnect_account(p_account uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.accounts a
     set status = 'disabled'
   where a.id = p_account and platform.is_org_admin(a.org_id);
  return found;
end;
$$;

REVOKE ALL ON FUNCTION platform.disconnect_account(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.disconnect_account(p_account uuid) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.disconnect_account(uuid) ;
--   (et `server/connectors/unshared-accounts.ts` ne débranche plus aucun compte).

-- ====================================================================================================
-- Partie 2 sur 11 : écrite en 20261229134500_platform_texte_accepte.sql.
-- ====================================================================================================

-- Le texte accepté avant un branchement hébergé (`docs/conception/connecteurs-et-comptes.md` § Texte à accepter ; proposé).
-- L'hôte peut déclarer, pour un connecteur à compte rattaché, un texte à accepter (`hostedTerms`). La version acceptée et
-- sa date se gardent avec la demande (`hosted_link_requests`), puis avec le compte (`accounts`), car les demandes échues
-- sont effacées. Ni l'une ni l'autre pour un connecteur sans texte, ou un compte branché avant lui.
--
-- Écrites sous le rôle du serveur seul (`startHostedLink`, `linkHostedAccount`), dans la transaction de la demande et de
-- la liaison ; lues par qui lit la ligne. Une session ne peut pas s'écrire un accord : elle n'insère ni ne modifie ces
-- colonnes.
--
-- Additif : quatre colonnes nulles et deux contraintes, aucune ligne réécrite, `link_hosted_account` inchangée. S'applique
-- avant le code qui écrit ces colonnes ; le code d'avant les ignore.
ALTER TABLE platform.hosted_link_requests
    ADD COLUMN terms_version text,
    ADD COLUMN terms_accepted_at timestamptz,
    ADD CONSTRAINT hosted_link_requests_terms_check CHECK (((terms_version IS NULL) = (terms_accepted_at IS NULL)) AND (char_length(terms_version) <= 40));

ALTER TABLE platform.accounts
    ADD COLUMN terms_version text,
    ADD COLUMN terms_accepted_at timestamptz,
    ADD CONSTRAINT accounts_terms_check CHECK (((terms_version IS NULL) = (terms_accepted_at IS NULL)) AND (char_length(terms_version) <= 40));

GRANT INSERT(terms_version, terms_accepted_at) ON TABLE platform.hosted_link_requests TO platform_server;

GRANT SELECT(terms_version, terms_accepted_at) ON TABLE platform.accounts TO authenticated;
GRANT UPDATE(terms_version, terms_accepted_at) ON TABLE platform.accounts TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; efface les accords gardés)
--   alter table platform.accounts drop column terms_version, drop column terms_accepted_at ;
--   alter table platform.hosted_link_requests drop column terms_version, drop column terms_accepted_at ;

-- ====================================================================================================
-- Partie 3 sur 11 : écrite en 20261229135000_platform_journal_des_accords.sql.
-- ====================================================================================================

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

-- ====================================================================================================
-- Partie 4 sur 11 : écrite en 20261229135500_platform_plafonds_d_envoi.sql.
-- ====================================================================================================

-- Les plafonds d'envoi d'un compte hébergé (`docs/conception/connecteurs-et-comptes.md` § Plafonds d'envoi ; proposé).
-- 1. `connector_sends` : une ligne par envoi d'une fonction qui déclare `send`, réservée avant l'appel au tiers. Elle naît
--    `uncertain` et y reste si le serveur tombe : seule une réponse lue la dit `sent` ou `refused`. Un envoi `refused` rend
--    sa place, les deux autres comptent. Ni texte ni destinataire en clair : `target_digest`, une empreinte à clé.
-- 2. `reserve_send` : juge les plafonds que le serveur lui passe (la déclaration du connecteur et l'hôte les fixent), puis
--    réserve. Un verrou consultatif, par personne et connecteur : deux envois simultanés se suivent. Sans
--    `p_id`, elle juge sans réserver. Comptent sur vingt-quatre heures glissantes : les envois du même compte du tiers,
--    quelle que soit l'organisation, et ceux de la même personne depuis un compte du même connecteur qui n'est plus en
--    service : débrancher, supprimer ou remplacer le compte ne remet rien à zéro.
-- 3. `settle_send` : l'issue, une seule fois.
-- 4. `purge_connector_sends` : deux jours, au-delà des vingt-quatre heures que lisent les plafonds. Appelée par
--    `oto-platform journal purge`.
-- 5. `forget_user`, re-versionnée à signature identique (corps de 20261229101500) : les envois de la personne partent avec
--    elle ; ceux d'une organisation, par la clé.
--
-- Additif : une table, aucune ligne réécrite. S'applique avant le code qui y écrit ; le paquet d'avant marche avec.
CREATE TABLE platform.connector_sends (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    connector text NOT NULL,
    linked_id text NOT NULL,
    function text NOT NULL,
    kind text NOT NULL,
    target_digest text NOT NULL,
    state text DEFAULT 'uncertain'::text NOT NULL,
    reserved_at timestamp with time zone NOT NULL,
    settled_at timestamp with time zone,
    CONSTRAINT connector_sends_state_check CHECK ((state = ANY (ARRAY['uncertain'::text, 'sent'::text, 'refused'::text]))),
    CONSTRAINT connector_sends_settled_check CHECK (((state = 'uncertain'::text) OR (settled_at IS NOT NULL)))
);

COMMENT ON TABLE platform.connector_sends IS 'Une ligne par envoi depuis un compte hébergé, réservée avant l''appel au tiers ; l''API ne la rend qu''à la personne qui tient le compte. Jamais le texte. Écrite par reserve_send et settle_send seules.';

ALTER TABLE ONLY platform.connector_sends
    ADD CONSTRAINT connector_sends_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform.connector_sends
    ADD CONSTRAINT connector_sends_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

CREATE INDEX idx_connector_sends_org_id_user_id ON platform.connector_sends USING btree (org_id, user_id, connector, reserved_at DESC);

CREATE INDEX idx_connector_sends_connector_user_id ON platform.connector_sends USING btree (connector, user_id, reserved_at DESC);

CREATE INDEX idx_connector_sends_connector_linked_id ON platform.connector_sends USING btree (connector, linked_id, reserved_at DESC);

CREATE INDEX idx_connector_sends_reserved_at ON platform.connector_sends USING btree (reserved_at);

ALTER TABLE platform.connector_sends ENABLE ROW LEVEL SECURITY;

-- Une session ne lit que les envois de sa personne, dans une organisation dont elle est membre ; ni administrateur, ni équipe. L'identifiant chez le tiers
-- et l'empreinte du destinataire ne se lisent sous aucune session.
DROP POLICY IF EXISTS connector_sends_select_own ON platform.connector_sends;
CREATE POLICY connector_sends_select_own ON platform.connector_sends FOR SELECT TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

REVOKE ALL ON TABLE platform.connector_sends FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT(id,org_id,user_id,account_id,connector,function,kind,state,reserved_at,settled_at) ON TABLE platform.connector_sends TO authenticated;

CREATE FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer) RETURNS TABLE(refusal text, retry_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_account platform.accounts%rowtype;
  v_now timestamptz;
  v_refusal text;
  v_retry timestamptz;
begin
  -- Le compte de l'appelant, branché et en service : l'envoi se compte à la personne qui le tient, elle seule envoie.
  select a.* into v_account from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.owner_user_id = v_user and a.linked_id is not null
     and a.status <> 'disabled' and a.org_id in (select platform.member_orgs());
  if not found then
    raise exception 'account not reachable' using errcode = '42501';
  end if;
  -- Un compte du tiers n'a qu'une personne (`link_hosted_account`) : le verrou de la personne couvre ses deux décomptes.
  if p_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(8101, pg_catalog.hashtext(v_account.connector || '/' || v_user::text));
  end if;
  -- L'heure après le verrou, pas celle du début de la transaction : l'envoi attendu est déjà inscrit.
  v_now := pg_catalog.clock_timestamp();
  if p_per_day = 0 then
    return query select 'closed'::text, null::timestamptz;
    return;
  end if;
  with counted as materialized (
    select s.kind, s.target_digest, s.reserved_at, s.settled_at
      from platform.connector_sends s
     where s.connector = v_account.connector and s.state <> 'refused' and s.reserved_at > v_now - interval '24 hours'
       and (s.linked_id = v_account.linked_id
         or (s.user_id = v_user and not exists (
               select 1 from platform.accounts a
                where a.connector = s.connector and a.linked_id = s.linked_id and a.status <> 'disabled')))
  ), walls as (
    select 'after_link'::text as wall, coalesce(v_account.linked_at, v_account.created_at) + p_after_link_ms * interval '1 millisecond' as until
    union all
    select 'per_day', (select c.reserved_at from counted c where c.kind = p_kind order by c.reserved_at desc offset p_per_day - 1 limit 1) + interval '24 hours'
    union all
    select 'per_target', (select c.reserved_at from counted c where c.kind = p_kind and c.target_digest = any (p_targets)
                           order by c.reserved_at desc offset coalesce(p_per_target, 1) - 1 limit 1) + interval '24 hours'
     where p_per_target is not null
    union all
    select 'interval', (select max(greatest(c.reserved_at, c.settled_at)) from counted c) + p_interval_ms * interval '1 millisecond'
  )
  -- Plusieurs plafonds atteints : le dernier à se rouvrir, dont l'heure est la vraie heure de reprise.
  select w.wall, w.until into v_refusal, v_retry from walls w where w.until > v_now order by w.until desc limit 1;
  if v_refusal is not null then
    return query select v_refusal, v_retry;
    return;
  end if;
  if p_id is not null then
    insert into platform.connector_sends (id, org_id, user_id, account_id, connector, linked_id, function, kind, target_digest, reserved_at)
    values (p_id, v_account.org_id, v_user, v_account.id, v_account.connector, v_account.linked_id, p_function, p_kind, p_targets[1], v_now);
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer) TO platform_server;

CREATE FUNCTION platform.settle_send(p_id uuid, p_state text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.connector_sends s set state = p_state, settled_at = pg_catalog.clock_timestamp()
   where s.id = p_id and s.user_id = (select auth.uid()) and s.settled_at is null;
  return found;
end
$$;

REVOKE ALL ON FUNCTION platform.settle_send(p_id uuid, p_state text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_send(p_id uuid, p_state text) TO platform_server;

CREATE FUNCTION platform.purge_connector_sends() RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_purged bigint;
begin
  delete from platform.connector_sends s where s.reserved_at < pg_catalog.now() - interval '2 days';
  get diagnostics v_purged = row_count;
  return v_purged;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_connector_sends() FROM PUBLIC, anon, authenticated;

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
  -- ses envois depuis un compte hébergé (plafonds d'envoi)
  delete from platform.connector_sends where user_id = p_user;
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
$$;

REVOKE ALL ON FUNCTION platform.forget_user(p_user uuid) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet ; les plafonds repartent de zéro)
--   forget_user : reprendre son corps de 20261229101500 ;
--   drop function platform.purge_connector_sends() ; drop function platform.settle_send(uuid, text) ;
--   drop function platform.reserve_send(uuid, uuid, text, text, text[], bigint, bigint, integer, integer) ;
--   drop table platform.connector_sends.

-- ====================================================================================================
-- Partie 5 sur 11 : écrite en 20261229143000_platform_liste_des_envois.sql.
-- ====================================================================================================

-- La liste des envois d'une personne depuis ses comptes hébergés (`docs/conception/connecteurs-et-comptes.md` § Liste des
-- envois ; proposé), sur la table des plafonds (`connector_sends`, 20261229135500).
-- 1. `target_ciphertext`, `message_ciphertext` : le destinataire et l'identifiant du message, chiffrés par l'application
--    sous la clé du coffre, liés à la ligne ; lus par le rôle du serveur seul, sous la politique de la personne. Le texte
--    d'un message ne s'écrit nulle part.
-- 2. `note_send` : les pose, chacun une fois, sur un envoi de l'appelant.
-- 3. `purge_connector_sends`, re-versionnée à signature identique : quatre-vingt-dix jours au lieu de deux, le temps qu'une
--    personne relise et conteste ce qui est parti de son compte. Les plafonds ne lisent que vingt-quatre heures.
--
-- Additif : deux colonnes nulles, aucune ligne réécrite. S'applique avant le code qui y écrit ; le paquet d'avant marche avec.
ALTER TABLE platform.connector_sends ADD COLUMN target_ciphertext text;
ALTER TABLE platform.connector_sends ADD COLUMN message_ciphertext text;

GRANT SELECT(target_ciphertext,message_ciphertext) ON TABLE platform.connector_sends TO platform_server;

CREATE FUNCTION platform.note_send(p_id uuid, p_target text, p_message text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.connector_sends s
     set target_ciphertext = coalesce(s.target_ciphertext, p_target), message_ciphertext = coalesce(s.message_ciphertext, p_message)
   where s.id = p_id and s.user_id = (select auth.uid());
  return found;
end
$$;

REVOKE ALL ON FUNCTION platform.note_send(p_id uuid, p_target text, p_message text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.note_send(p_id uuid, p_target text, p_message text) TO platform_server;

CREATE OR REPLACE FUNCTION platform.purge_connector_sends() RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_purged bigint;
begin
  delete from platform.connector_sends s where s.reserved_at < pg_catalog.now() - interval '90 days';
  get diagnostics v_purged = row_count;
  return v_purged;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_connector_sends() FROM PUBLIC, anon, authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet ; la liste perd ses destinataires, les plafonds restent)
--   purge_connector_sends : reprendre son corps de 20261229135500 ;
--   drop function platform.note_send(uuid, text, text) ;
--   alter table platform.connector_sends drop column target_ciphertext, drop column message_ciphertext.

-- ====================================================================================================
-- Partie 6 sur 11 : écrite en 20261229150000_platform_deconnexion_des_comptes.sql.
-- ====================================================================================================

-- Migration : platform_deconnexion_des_comptes
-- Description : déconnecter et supprimer un compte à consentement (`docs/conception/connecteurs-et-comptes.md`
-- § Déconnecter et supprimer).
--   1. `accounts.provider_grant` : l'empreinte de l'autorisation donnée chez le tiers (son adresse de révocation, ce
--      qu'il révoque d'un coup, l'identifiant stable du compte chez lui), posée au consentement par le serveur. Deux comptes qui la partagent,
--      quelles que soient leur personne et leur organisation, tombent ensemble quand le tiers révoque l'un d'eux. Nulle :
--      un connecteur sans révocation, ou un compte connecté avant cette migration. Accordée en lecture à aucun rôle client.
--   2. `account_disconnection(compte)` : ce qu'il faut au serveur pour déconnecter un compte personnel, à qui le gère ou
--      administre le départ de sa personne ; dit si un autre compte tient à la même autorisation, jamais lequel.
--   3. `delete_disconnected_account(compte)` : la suppression, par qui gère le compte d'un membre présent.
--   4. `forget_provider_grant(compte, raison)` : une autorisation révoquée chez le tiers par son titulaire ; les jetons de
--      tous les comptes qui y tenaient s'effacent, ils restent à reconnecter.
-- Les trois fonctions sont réservées au rôle du serveur : elles jugent des comptes d'autres organisations ou écrivent un
-- fait venu du tiers. Additive : une colonne nullable, un index, trois fonctions. Le paquet précédent sert sur cette base.
SET LOCAL lock_timeout = '5s';

-- 1. L'empreinte de l'autorisation.
ALTER TABLE platform.accounts ADD COLUMN provider_grant text;
COMMENT ON COLUMN platform.accounts.provider_grant IS 'Empreinte de l''autorisation chez le tiers, posée au consentement ; jamais lue sous une session.';
GRANT UPDATE(provider_grant) ON TABLE platform.accounts TO platform_server;
CREATE INDEX accounts_provider_grant_idx ON platform.accounts USING btree (provider_grant) WHERE (provider_grant IS NOT NULL);

-- 2. Ce que lit une déconnexion. `shared` compte tout compte qui garde un secret ou un jeton, désactivé compris : il
--    pourrait resservir. Aucune ligne : compte inconnu, d'une équipe ou de l'organisation, relié chez un tiers, ou que
--    l'appelant ne gère pas.
CREATE FUNCTION platform.account_disconnection(p_account uuid)
    RETURNS TABLE(provider_grant text, secret text, token text, shared boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select a.provider_grant, a.secret_ciphertext, a.token_ciphertext,
         a.provider_grant is not null and exists (
           select 1 from platform.accounts b
            where b.provider_grant = a.provider_grant and b.id <> a.id
              and (b.secret_ciphertext is not null or b.token_ciphertext is not null))
    from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.linked_id is null
     and (platform.may_clean_departed_account(a.id)
          or (platform.manages_account(a.id) and not platform.account_owner_left(a.id)))
$$;

REVOKE ALL ON FUNCTION platform.account_disconnection(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.account_disconnection(p_account uuid) TO platform_server;

-- 3. La suppression par qui gère le compte. Ses règles, son journal des partages et ses messages simulés partent avec lui
--    (cascade) ; le journal des appels garde ses lignes. Le compte d'un membre parti : `delete_departed_account`.
CREATE FUNCTION platform.delete_disconnected_account(p_account uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform 1 from platform.accounts a where a.id = p_account and a.owner_kind = 'user' and a.linked_id is null for update;
  if not found or not platform.manages_account(p_account) or platform.account_owner_left(p_account) then
    return false;
  end if;
  delete from platform.accounts a where a.id = p_account;
  return true;
end;
$$;

REVOKE ALL ON FUNCTION platform.delete_disconnected_account(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.delete_disconnected_account(p_account uuid) TO platform_server;

-- 4. L'autorisation retirée par son titulaire, sur son propre compte. La date du secret avance : un renouvellement en cours
--    ne range plus rien. Un compte désactivé le reste.
CREATE FUNCTION platform.forget_provider_grant(p_account uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_grant text;
begin
  select a.provider_grant into v_grant
    from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.owner_user_id = (select auth.uid());
  if not found then
    raise exception 'platform.accounts: only its owner withdraws the authorization of an account' using errcode = '42501';
  end if;
  update platform.accounts a
     set secret_ciphertext = null, secret_fields = '{}'::text[], secret_updated_at = now(),
         token_ciphertext = null, token_expires_at = null, token_obtained_at = null, granted_scopes = null, provider_grant = null,
         status_reason = case when a.status = 'active' then p_reason else a.status_reason end,
         status = case when a.status = 'active' then 'error' else a.status end
   where a.id = p_account or a.provider_grant = v_grant;
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_provider_grant(p_account uuid, p_reason text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.forget_provider_grant(p_account uuid, p_reason text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.forget_provider_grant(uuid, text) ;
--   drop function platform.delete_disconnected_account(uuid) ;
--   drop function platform.account_disconnection(uuid) ;
--   drop index platform.accounts_provider_grant_idx ;
--   alter table platform.accounts drop column provider_grant.

-- ====================================================================================================
-- Partie 7 sur 11 : écrite en 20261229153000_platform_depart_et_connecteur_ferme.sql.
-- ====================================================================================================

-- Migration : platform_depart_et_connecteur_ferme
-- Description : le compte personnel d'un membre parti suit la règle des connecteurs fermés à l'équipe plateforme
-- (`docs/conception/acces-de-l-equipe-plateforme.md` § Les connecteurs fermés). Deux fonctions remplacées, même
-- signature et mêmes droits :
--   1. `may_clean_departed_account(compte)` : l'administrateur de l'organisation, ou l'équipe plateforme sous un accès en
--      cours, sauf, pour qui est ou a été de l'équipe plateforme, le compte d'un autre d'un connecteur qui lui est fermé
--      dans cette organisation (`closed_connectors_for`, la question que pose `account_level_of`). Le retrait d'un partage
--      (`access_rules_delete_manager`) et la révocation chez le tiers (`account_disconnection`) la lisent.
--   2. `delete_departed_account(compte)` : le droit est celui de `may_clean_departed_account` ; le verrou 7901, la
--      relecture sous le verrou de la ligne et la suppression ne changent pas.
-- Aucune table, colonne, policy ni ligne. Le paquet précédent sert sur cette base.
SET LOCAL lock_timeout = '5s';

-- 1. Le droit sur le compte personnel d'une personne partie (`departedAccountCleanup`).
CREATE OR REPLACE FUNCTION platform.may_clean_departed_account(p_account uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.accounts a
                  where a.id = p_account and a.owner_kind = 'user' and platform.is_org_admin(a.org_id)
                    and not exists (select 1 from platform.members m where m.org_id = a.org_id and m.user_id = a.owner_user_id)
                    and (a.owner_user_id = (select auth.uid())
                         or a.connector not in (select c.connector from platform.closed_connectors_for(a.org_id, (select auth.uid())) c(connector))))
$$;

REVOKE ALL ON FUNCTION platform.may_clean_departed_account(p_account uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.may_clean_departed_account(p_account uuid) TO authenticated;

-- 2. La suppression, à qui en a le droit.
CREATE OR REPLACE FUNCTION platform.delete_departed_account(p_account uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_org uuid;
  v_owner uuid;
begin
  select a.org_id, a.owner_user_id into v_org, v_owner
    from platform.accounts a
   where a.id = p_account and platform.may_clean_departed_account(a.id);
  if not found then
    return false;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7901, pg_catalog.hashtext(v_org::text || ':' || v_owner::text));
  perform 1
    from platform.accounts a
   where a.id = p_account and a.org_id = v_org and a.owner_kind = 'user' and a.owner_user_id = v_owner
   for update;
  if not found or exists (select 1 from platform.members m where m.org_id = v_org and m.user_id = v_owner) then
    return false;
  end if;
  delete from platform.accounts a where a.id = p_account;
  return true;
end;
$$;

REVOKE ALL ON FUNCTION platform.delete_departed_account(p_account uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.delete_departed_account(p_account uuid) TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   create or replace function platform.delete_departed_account(uuid), puis platform.may_clean_departed_account(uuid),
--     tels que les écrit 20261218100938_v3_2_0.sql.

-- ====================================================================================================
-- Partie 8 sur 11 : écrite en 20261229161500_platform_retours_d_un_branchement.sql.
-- ====================================================================================================

-- Une demande de branchement d'un compte hébergé par un tiers (connecteurs et comptes, § Compte de l'hôte et compte
-- rattaché) se ferme après cinq retours refusés : la personne la recommence.
-- 1. `hosted_link_requests.return_count` : les retours pris sur la demande, sauf ceux rendus.
-- 2. `take_hosted_return(demande)`, `security definer`, accordée au rôle du serveur seul, appelée au retour avant tout
--    appel au tiers : compte ce retour, dans sa propre transaction, et rend `null` ; sinon le refus : `not_found` (demande
--    qui n'est pas à l'appelant, ou consommée), `expired` (échue, ou qui a déjà cinq retours). Deux retours simultanés se comptent l'un après l'autre (verrou de ligne).
-- 3. `settle_hosted_return(demande, refusé)`, de même : refusé, la demande qui a ses cinq retours échoit aussitôt ; sinon
--    (panne du tiers, connecteur fermé, limite), le retour est rendu.
-- Additive, aucune ligne réécrite : le paquet précédent marche avec ; le paquet sans elle échoue à tout retour.

ALTER TABLE platform.hosted_link_requests
    ADD COLUMN return_count integer DEFAULT 0 NOT NULL,
    ADD CONSTRAINT hosted_link_requests_return_count_check CHECK ((return_count >= 0) AND (return_count <= 5));

CREATE FUNCTION platform.take_hosted_return(p_request uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update platform.hosted_link_requests r set return_count = r.return_count + 1
   where r.id = p_request and r.user_id = (select auth.uid()) and r.org_id in (select platform.member_orgs())
     and r.consumed_at is null and r.expires_at > now() and r.return_count < 5;
  if found then
    return null;
  end if;
  if exists (select 1 from platform.hosted_link_requests r
              where r.id = p_request and r.user_id = (select auth.uid()) and r.org_id in (select platform.member_orgs())
                and r.consumed_at is null) then
    return 'expired';
  end if;
  return 'not_found';
end
$$;

REVOKE ALL ON FUNCTION platform.take_hosted_return(p_request uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.take_hosted_return(p_request uuid) TO platform_server;

CREATE FUNCTION platform.settle_hosted_return(p_request uuid, p_refused boolean) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update platform.hosted_link_requests r
     set return_count = case when p_refused then r.return_count else greatest(r.return_count - 1, 0) end,
         expires_at = case when p_refused and r.return_count >= 5 then least(r.expires_at, now()) else r.expires_at end
   where r.id = p_request and r.user_id = (select auth.uid()) and r.org_id in (select platform.member_orgs())
     and r.consumed_at is null
$$;

REVOKE ALL ON FUNCTION platform.settle_hosted_return(p_request uuid, p_refused boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_hosted_return(p_request uuid, p_refused boolean) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne les appelle pas)
--   drop function platform.settle_hosted_return(uuid, boolean);
--   drop function platform.take_hosted_return(uuid);
--   alter table platform.hosted_link_requests drop column return_count.

-- ====================================================================================================
-- Partie 9 sur 11 : écrite en 20261229170000_platform_envois_d_un_compte_partage.sql.
-- ====================================================================================================

-- Les plafonds d'envoi d'un compte hébergé que d'autres personnes utilisent (`docs/conception/connecteurs-et-comptes.md`
-- § Plafonds d'envoi), sur la table `connector_sends` (20261229135500, 20261229143000).
-- 1. `holder_user_id` : la personne qui tient le compte à l'envoi ; `user_id` reste celle qui envoie. Vide sur une ligne
--    écrite sans elle : l'expéditeur tenait alors le compte, `coalesce(holder_user_id, user_id)` le lit ainsi.
-- 2. `user_id` peut se vider : l'envoi d'une personne oubliée depuis le compte d'une autre compte encore vingt-quatre heures.
-- 3. `reserve_send`, une forme de plus : `p_shared` admet, en plus de la personne qui tient le compte, celle à qui il est
--    partagé au niveau qu'exige une fonction sensible (`account_level_of`, 3), relu ici. Sans lui, la forme d'origine
--    n'admet que la personne qui tient le compte. Comptent : tous les envois du compte du tiers, quels qu'en soient
--    l'expéditeur et l'organisation, et ceux partis des comptes de la même personne qui ne sont plus en service.
--    Deux verrous, toujours dans cet ordre : 8101, la personne qui tient le compte ; 8102, le compte du tiers.
-- 4. `purge_connector_sends` : une ligne sans expéditeur part dès que les plafonds ne la lisent plus.
-- 5. `forget_user`, re-versionnée à signature identique (corps de 20261229135500) : les envois partis des comptes de la
--    personne s'effacent ; ceux qu'elle a faits depuis le compte d'une autre restent sans elle, le temps des plafonds.
--
-- Additif : une colonne nulle, une contrainte levée, un index, aucune ligne réécrite. S'applique avant le code qui passe
-- `p_shared` ; le paquet d'avant marche avec, sous la forme d'origine de `reserve_send`.
ALTER TABLE platform.connector_sends ADD COLUMN holder_user_id uuid;
ALTER TABLE platform.connector_sends ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE platform.connector_sends ADD CONSTRAINT connector_sends_person_check CHECK (((user_id IS NOT NULL) OR (holder_user_id IS NOT NULL)));

COMMENT ON COLUMN platform.connector_sends.user_id IS 'Qui a envoyé ; vide quand cette personne est oubliée et que le compte est celui d''une autre.';
COMMENT ON COLUMN platform.connector_sends.holder_user_id IS 'Qui tenait le compte à l''envoi ; vide sur une ligne d''avant cette colonne, où c''est l''expéditeur.';

CREATE INDEX idx_connector_sends_connector_holder ON platform.connector_sends USING btree (connector, COALESCE(holder_user_id, user_id), reserved_at DESC);

CREATE FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer, p_shared boolean) RETURNS TABLE(refusal text, retry_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_account platform.accounts%rowtype;
  v_now timestamptz;
  v_refusal text;
  v_retry timestamptz;
begin
  -- Le compte du tiers et sa personne ne changent plus jusqu'à la fin : ce sont eux que les verrous nomment.
  if p_id is not null then
    perform 1 from platform.accounts a where a.id = p_account for share;
  end if;
  select a.* into v_account from platform.accounts a
   where a.id = p_account and a.owner_kind = 'user' and a.linked_id is not null and a.status <> 'disabled';
  if not found then
    raise exception 'account not reachable' using errcode = '42501';
  end if;
  if p_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(8101, pg_catalog.hashtext(v_account.connector || '/' || v_account.owner_user_id::text));
    perform pg_catalog.pg_advisory_xact_lock(8102, pg_catalog.hashtext(v_account.connector || '/' || v_account.linked_id));
  end if;
  -- Le droit après l'attente : un partage retiré entre-temps ne sert plus, ni le compte d'une personne partie.
  if (v_account.owner_user_id is distinct from v_user and not p_shared)
     or not platform.uses_account(p_account) or platform.account_level_of(v_user, p_account) < 3 then
    raise exception 'account not reachable' using errcode = '42501';
  end if;
  -- L'heure après le verrou, pas celle du début de la transaction : l'envoi attendu est déjà inscrit.
  v_now := pg_catalog.clock_timestamp();
  if p_per_day = 0 then
    return query select 'closed'::text, null::timestamptz;
    return;
  end if;
  with counted as materialized (
    select s.kind, s.target_digest, s.reserved_at, s.settled_at
      from platform.connector_sends s
     where s.connector = v_account.connector and s.state <> 'refused' and s.reserved_at > v_now - interval '24 hours'
       and (s.linked_id = v_account.linked_id
         or (coalesce(s.holder_user_id, s.user_id) = v_account.owner_user_id and not exists (
               select 1 from platform.accounts a
                where a.connector = s.connector and a.linked_id = s.linked_id and a.status <> 'disabled')))
  ), walls as (
    select 'after_link'::text as wall, coalesce(v_account.linked_at, v_account.created_at) + p_after_link_ms * interval '1 millisecond' as until
    union all
    select 'per_day', (select c.reserved_at from counted c where c.kind = p_kind order by c.reserved_at desc offset p_per_day - 1 limit 1) + interval '24 hours'
    union all
    select 'per_target', (select c.reserved_at from counted c where c.kind = p_kind and c.target_digest = any (p_targets)
                           order by c.reserved_at desc offset coalesce(p_per_target, 1) - 1 limit 1) + interval '24 hours'
     where p_per_target is not null
    union all
    -- Sans intervalle, rien à attendre : une issue inscrite à l'instant même daterait d'après `v_now`.
    select 'interval', (select max(greatest(c.reserved_at, c.settled_at)) from counted c) + p_interval_ms * interval '1 millisecond'
     where p_interval_ms > 0
  )
  -- Plusieurs plafonds atteints : le dernier à se rouvrir, dont l'heure est la vraie heure de reprise.
  select w.wall, w.until into v_refusal, v_retry from walls w where w.until > v_now order by w.until desc limit 1;
  if v_refusal is not null then
    return query select v_refusal, v_retry;
    return;
  end if;
  if p_id is not null then
    insert into platform.connector_sends (id, org_id, user_id, holder_user_id, account_id, connector, linked_id, function, kind, target_digest, reserved_at)
    values (p_id, v_account.org_id, v_user, v_account.owner_user_id, v_account.id, v_account.connector, v_account.linked_id, p_function, p_kind, p_targets[1], v_now);
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer, p_shared boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer, p_shared boolean) TO platform_server;

CREATE OR REPLACE FUNCTION platform.reserve_send(p_id uuid, p_account uuid, p_function text, p_kind text, p_targets text[], p_interval_ms bigint, p_after_link_ms bigint, p_per_day integer, p_per_target integer) RETURNS TABLE(refusal text, retry_at timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select * from platform.reserve_send(p_id, p_account, p_function, p_kind, p_targets, p_interval_ms, p_after_link_ms, p_per_day, p_per_target, false)
$$;

CREATE OR REPLACE FUNCTION platform.purge_connector_sends() RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_purged bigint;
begin
  delete from platform.connector_sends s
   where s.reserved_at < pg_catalog.now() - interval '90 days' or (s.user_id is null and s.reserved_at < pg_catalog.now() - interval '24 hours');
  get diagnostics v_purged = row_count;
  return v_purged;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_connector_sends() FROM PUBLIC, anon, authenticated;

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

-- ROLLBACK: (jamais exécuté depuis le paquet ; les envois d'un compte partagé ne se comptent plus à sa personne)
--   forget_user, reserve_send à neuf arguments : reprendre leurs corps de 20261229135500 ; purge_connector_sends, celui de
--   20261229143000 ;
--   drop function platform.reserve_send(uuid, uuid, text, text, text[], bigint, bigint, integer, integer, boolean) ;
--   delete from platform.connector_sends where user_id is null ;
--   drop index platform.idx_connector_sends_connector_holder ;
--   alter table platform.connector_sends drop constraint connector_sends_person_check, drop column holder_user_id,
--     alter column user_id set not null.

-- ====================================================================================================
-- Partie 10 sur 11 : écrite en 20261229170300_platform_trace_des_partages.sql.
-- ====================================================================================================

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

-- ====================================================================================================
-- Partie 11 sur 11 : écrite en 20261229170500_platform_envois_lus_par_le_titulaire.sql.
-- ====================================================================================================

-- La personne qui tient un compte hébergé lit les envois faits depuis lui par une autre (`docs/conception/connecteurs-et-comptes.md`
-- § Liste des envois ; proposé). `holder_user_id` (20261229170000) dit qui le tenait au moment de l'envoi.
-- 1. `connector_sends_select_holder` : ces lignes, dans une organisation dont elle est membre. Qui a envoyé lit toujours les
--    siennes (`connector_sends_select_own`, inchangée), et elles seules ; ni administrateur, ni équipe, ni équipe plateforme.
-- 2. `holder_user_id` devient lisible au rôle du serveur, sous ces politiques. L'identifiant chez le tiers et l'empreinte du
--    destinataire ne se lisent toujours sous aucune session.
--
-- Additif : une politique, un droit de colonne, aucune ligne réécrite. S'applique avec le code qui la lit ; le paquet d'avant
-- marche avec, et ne rend à chacun que ses envois.
DROP POLICY IF EXISTS connector_sends_select_holder ON platform.connector_sends;
CREATE POLICY connector_sends_select_holder ON platform.connector_sends FOR SELECT TO authenticated USING (((holder_user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

GRANT SELECT(holder_user_id) ON TABLE platform.connector_sends TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; revenir d'abord au code d'avant)
--   drop policy connector_sends_select_holder on platform.connector_sends ;
--   revoke select (holder_user_id) on platform.connector_sends from platform_server.
