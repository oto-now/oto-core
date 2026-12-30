-- Version 6.0.0 du paquet (un seul fichier de migration par version publiée, database-patterns.md § Règles) :
-- les 3 migrations ajoutées depuis la version précédente, réunies au contenu identique, dans l'ordre
-- de leurs horodatages, chacune précédée d'une bannière qui nomme son fichier d'origine. Aucune ligne des parties
-- n'est changée ; une est ajoutée ci-dessous, le plafond d'attente.

-- Au-delà de 5 s d'attente d'un verrou (`accounts`, `connector_consents`, `hosted_link_requests` et `terms_texts`, dont les
-- lectures comme les écritures attendent un instant, jusqu'à la validation ; `orgs`, dont seules les écritures attendent), la
-- migration échoue sans rien écrire, plutôt qu'attendre derrière une longue transaction en bloquant les autres ; elle se
-- relance. Pour cette transaction seule : la CLI applique chaque fichier dans la sienne.
SET LOCAL lock_timeout = '5s';

-- ====================================================================================================
-- Partie 1 sur 3 : écrite en 20261230200500_platform_accord_avant_tout_branchement.sql.
-- ====================================================================================================

-- L'accord avant tout branchement (`docs/conception/connecteurs-et-comptes.md` § Texte à accepter et § Journal des accords ;
-- proposé) : le texte de l'hôte s'accepte aussi pour une clé et pour un consentement, plus seulement pour un compte rattaché.
-- 1. `account_is_connected` : la seule règle de « branché » : pas désactivé, et un secret, un jeton ou un identifiant chez le
--    tiers. Lue par le débranchement, par la purge et par `account_connected`, qui la rend au serveur pour un compte.
-- 2. `settle_terms_agreements`, `accounts_settle_terms` et `purge_terms_agreements`, re-versionnées à signature identique (la
--    dernière : corps de 20261229170900) sur cette règle. Le déclencheur ne date ni n'efface rien tant qu'un compte ne passe
--    pas de branché à débranché, ou l'inverse, et garde ses accords : un jeton renouvelé ne verrouille aucun accord.
-- 3. `connector_consents.terms_agreement_id` : l'accord sous lequel part un consentement, comme `hosted_link_requests`.
-- 4. La version gardée porte l'empreinte du texte (`<version de l'hôte>+<SHA-256>`) : les deux contraintes passent de 40 à 120
--    caractères. `terms_texts.wording` : l'empreinte du même texte sans l'adresse des conditions, nulle pour un texte d'avant ;
--    `archive_terms_text` à quatre paramètres la range, celle à trois reste pour le paquet d'avant.
-- 5. `terms_text_matches` : le texte rangé d'une version vaut-il le texte courant, l'adresse des conditions mise à part ? Un
--    texte à empreinte : même version d'hôte et même empreinte sans l'adresse. Un texte d'avant : même version et mêmes mots.
-- 6. `own_terms_agreement` : l'accord de la personne connectée au texte courant, dans une organisation dont elle est membre.
--    Le serveur ne lit pas `terms_agreements` ; il n'apprend rien d'une autre personne.
-- 7. `attach_terms_agreement` : range sur un compte l'accord de la personne connectée, jamais celui d'une autre, ni sur le
--    compte personnel d'une autre. `p_replaces` (une clé, un jeton ou un identifiant vient de s'écrire) détache les accords
--    des autres personnes, que le déclencheur date dans la même transaction.
-- 8. `accounts.shares_unconfirmed_at` : le compte rattaché dont le texte vient d'être accepté sans que sa personne confirme les
--    partages déjà posés ; ceux posés après cette date ont leur propre confirmation.
--
-- Additif : trois colonnes nulles, aucune ligne réécrite. S'applique avant le code qui y écrit ; le paquet d'avant marche avec.
SET LOCAL lock_timeout = '5s';

ALTER TABLE platform.connector_consents ADD COLUMN terms_agreement_id uuid;
GRANT SELECT(terms_agreement_id), INSERT(terms_agreement_id) ON TABLE platform.connector_consents TO platform_server;

ALTER TABLE platform.hosted_link_requests DROP CONSTRAINT hosted_link_requests_terms_check, ADD CONSTRAINT hosted_link_requests_terms_check CHECK (((terms_version IS NULL) = (terms_accepted_at IS NULL)) AND (char_length(terms_version) <= 120));
ALTER TABLE platform.accounts DROP CONSTRAINT accounts_terms_check, ADD CONSTRAINT accounts_terms_check CHECK (((terms_version IS NULL) = (terms_accepted_at IS NULL)) AND (char_length(terms_version) <= 120));

ALTER TABLE platform.accounts ADD COLUMN shares_unconfirmed_at timestamp with time zone;
COMMENT ON COLUMN platform.accounts.shares_unconfirmed_at IS 'Le texte de l''hôte accepté sans confirmer les partages déjà posés d''un compte rattaché : ceux posés jusqu''à cette date attendent leur confirmation. Nulle : rien à confirmer.';
GRANT SELECT(shares_unconfirmed_at) ON TABLE platform.accounts TO platform_server;

ALTER TABLE platform.terms_texts ADD COLUMN wording text;
ALTER TABLE platform.terms_texts ADD CONSTRAINT terms_texts_wording_check CHECK ((wording ~ '^[0-9a-f]{64}$'::text));
COMMENT ON COLUMN platform.terms_texts.wording IS 'L''empreinte SHA-256 du texte sans l''adresse des conditions du service ; nulle pour un texte rangé avant elle.';

CREATE FUNCTION platform.account_is_connected(p_status text, p_linked_id text, p_secret text, p_token text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select p_status <> 'disabled' and (p_linked_id is not null or p_secret is not null or p_token is not null)
$$;

REVOKE ALL ON FUNCTION platform.account_is_connected(p_status text, p_linked_id text, p_secret text, p_token text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION platform.account_connected(p_account uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select platform.account_is_connected(a.status, a.linked_id, a.secret_ciphertext, a.token_ciphertext)
    from platform.accounts a where a.id = p_account and a.org_id in (select platform.member_orgs())
$$;

REVOKE ALL ON FUNCTION platform.account_connected(p_account uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.account_connected(p_account uuid) TO platform_server;

-- La date du débranchement de ces accords, d'après les comptes branchés qui les portent. Les accords d'abord verrouillés, dans
-- un ordre fixe : deux comptes du même accord débranchés en même temps s'attendent, et le second voit le premier.
CREATE OR REPLACE FUNCTION platform.settle_terms_agreements(p_ids uuid[]) RETURNS void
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
            where a.org_id = g.org_id and g.id = any (a.terms_agreements)
              and platform.account_is_connected(a.status, a.linked_id, a.secret_ciphertext, a.token_ciphertext));
end
$$;

REVOKE ALL ON FUNCTION platform.settle_terms_agreements(p_ids uuid[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION platform.accounts_settle_terms() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_ids uuid[];
begin
  if tg_op = 'UPDATE' and new.terms_agreements = old.terms_agreements
     and platform.account_is_connected(old.status, old.linked_id, old.secret_ciphertext, old.token_ciphertext)
         = platform.account_is_connected(new.status, new.linked_id, new.secret_ciphertext, new.token_ciphertext) then
    return null;
  end if;
  v_ids := case tg_op when 'DELETE' then old.terms_agreements when 'INSERT' then new.terms_agreements else old.terms_agreements || new.terms_agreements end;
  if pg_catalog.cardinality(v_ids) > 0 then
    perform platform.settle_terms_agreements(v_ids);
  end if;
  return null;
end
$$;

REVOKE ALL ON FUNCTION platform.accounts_settle_terms() FROM PUBLIC;

DROP TRIGGER IF EXISTS accounts_settle_terms ON platform.accounts;
CREATE TRIGGER accounts_settle_terms AFTER INSERT OR DELETE OR UPDATE OF status, linked_id, secret_ciphertext, token_ciphertext, terms_agreements ON platform.accounts FOR EACH ROW EXECUTE FUNCTION platform.accounts_settle_terms();

CREATE OR REPLACE FUNCTION platform.purge_terms_agreements() RETURNS TABLE(disconnected bigint, never_connected bigint)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_ids uuid[];
begin
  select coalesce(pg_catalog.array_agg(g.id), '{}') into v_ids from platform.terms_agreements g
   where g.disconnected_at < pg_catalog.now() - interval '5 years';
  -- Un compte resté débranché oublie l'accord effacé : son prochain branchement demandera le texte. Rebranché entre-temps, il
  -- garde le sien, dont la date vient de s'effacer.
  if pg_catalog.cardinality(v_ids) > 0 then
    update platform.accounts a
       set terms_agreements = array(select u.id from pg_catalog.unnest(a.terms_agreements) with ordinality as u(id, n) where u.id <> all (v_ids) order by u.n),
           terms_version = case when a.terms_agreements[pg_catalog.cardinality(a.terms_agreements)] = any (v_ids) then null else a.terms_version end,
           terms_accepted_at = case when a.terms_agreements[pg_catalog.cardinality(a.terms_agreements)] = any (v_ids) then null else a.terms_accepted_at end
     where a.terms_agreements && v_ids and not platform.account_is_connected(a.status, a.linked_id, a.secret_ciphertext, a.token_ciphertext);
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

-- Range le texte d'une version au premier accord, avec son empreinte sans l'adresse ; vrai si le texte rangé est bien celui-ci.
CREATE FUNCTION platform.archive_terms_text(p_connector text, p_version text, p_content jsonb, p_wording text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into platform.terms_texts (connector, version, content, wording) values (p_connector, p_version, p_content, p_wording)
    on conflict (connector, version) do nothing;
  return (select t.content = p_content and t.wording is not distinct from p_wording
            from platform.terms_texts t where t.connector = p_connector and t.version = p_version);
end
$$;

REVOKE ALL ON FUNCTION platform.archive_terms_text(p_connector text, p_version text, p_content jsonb, p_wording text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.archive_terms_text(p_connector text, p_version text, p_content jsonb, p_wording text) TO platform_server;

-- `p_template` : le texte courant dans la forme d'avant (titre, texte, cases, bouton), le repère `{terms}` à la place de
-- l'adresse, qu'un texte d'avant peut avoir remplie de toute adresse `https` ; nul quand aucun texte d'avant ne peut le valoir.
CREATE FUNCTION platform.terms_text_matches(p_connector text, p_version text, p_host_version text, p_wording text, p_template jsonb) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_text platform.terms_texts;
  v_locale text;
  v_parts text[];
  v_said text;
begin
  select * into v_text from platform.terms_texts t where t.connector = p_connector and t.version = p_version;
  if not found then
    return false;
  end if;
  if v_text.wording is not null then
    return v_text.wording = p_wording and pg_catalog.split_part(v_text.version, '+', 1) = p_host_version;
  end if;
  -- Un texte d'avant l'empreinte porte la version de l'hôte telle quelle : une autre version redemande, mêmes mots compris.
  if v_text.version is distinct from p_host_version then
    return false;
  end if;
  if pg_catalog.jsonb_typeof(p_template) is distinct from 'object' or v_text.content - 'text' is distinct from p_template - 'text' then
    return false;
  end if;
  foreach v_locale in array array['fr', 'en'] loop
    v_said := v_text.content #>> array['text', v_locale];
    v_parts := pg_catalog.string_to_array(p_template #>> array['text', v_locale], '{terms}');
    if v_said is null or v_parts is null or pg_catalog.cardinality(v_parts) > 2 then
      return false;
    elsif pg_catalog.cardinality(v_parts) < 2 then
      if v_said <> coalesce(v_parts[1], '') then
        return false;
      end if;
    elsif pg_catalog.char_length(v_said) <= pg_catalog.char_length(v_parts[1]) + pg_catalog.char_length(v_parts[2])
       or pg_catalog.left(v_said, pg_catalog.char_length(v_parts[1])) <> v_parts[1]
       or pg_catalog.right(v_said, pg_catalog.char_length(v_parts[2])) <> v_parts[2]
       or pg_catalog.substr(v_said, pg_catalog.char_length(v_parts[1]) + 1, pg_catalog.char_length(v_said) - pg_catalog.char_length(v_parts[1]) - pg_catalog.char_length(v_parts[2])) !~ '^https://[^\s<>"]+$' then
      return false;
    end if;
  end loop;
  return true;
end
$$;

REVOKE ALL ON FUNCTION platform.terms_text_matches(p_connector text, p_version text, p_host_version text, p_wording text, p_template jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.terms_text_matches(p_connector text, p_version text, p_host_version text, p_wording text, p_template jsonb) TO platform_server;

-- Le dernier accord de la personne connectée qui vaut le texte courant ; aucune ligne sinon. Un accord à moins d'un jour de son
-- effacement ne sert plus : une demande partie sous lui le trouverait effacé à son retour.
CREATE FUNCTION platform.own_terms_agreement(p_org uuid, p_connector text, p_host_version text, p_wording text, p_template jsonb) RETURNS TABLE(id uuid, version text, accepted_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select g.id, g.version, g.accepted_at
    from platform.terms_agreements g
   where g.user_id = (select auth.uid()) and g.org_id = p_org and g.connector = p_connector
     and p_org in (select platform.member_orgs())
     and case when g.disconnected_at is not null then g.disconnected_at > pg_catalog.now() - interval '5 years' + interval '1 day'
              else g.accepted_at > pg_catalog.now() - interval '29 days'
                or exists (select 1 from platform.accounts a where a.org_id = g.org_id and g.id = any (a.terms_agreements)) end
     and platform.terms_text_matches(g.connector, g.version, p_host_version, p_wording, p_template)
   order by g.accepted_at desc, g.id
   limit 1
$$;

REVOKE ALL ON FUNCTION platform.own_terms_agreement(p_org uuid, p_connector text, p_host_version text, p_wording text, p_template jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.own_terms_agreement(p_org uuid, p_connector text, p_host_version text, p_wording text, p_template jsonb) TO platform_server;

-- Vrai : rangé, en fin de liste. Faux, et rien ne change : accord inconnu, d'une autre personne, d'une autre organisation ou d'un
-- autre connecteur, ou compte personnel d'une autre personne.
CREATE FUNCTION platform.attach_terms_agreement(p_account uuid, p_agreement uuid, p_replaces boolean, p_shares_confirmed boolean) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_user uuid := (select auth.uid());
begin
  update platform.accounts a
     set terms_agreements = array(
           select u.id from pg_catalog.unnest(a.terms_agreements) with ordinality as u(id, n)
            where u.id <> g.id
              and (not p_replaces or exists (select 1 from platform.terms_agreements o where o.id = u.id and o.user_id = v_user))
            order by u.n) || g.id,
         terms_version = g.version,
         terms_accepted_at = g.accepted_at,
         shares_unconfirmed_at = case
           when p_shares_confirmed then null
           when a.linked_id is not null and a.terms_version is distinct from g.version
                and exists (select 1 from platform.access_rules r where r.account_id = a.id and r.level <> 'none') then pg_catalog.now()
           else a.shares_unconfirmed_at end
    from platform.terms_agreements g
   where a.id = p_account and g.id = p_agreement and g.user_id = v_user
     and g.org_id = a.org_id and g.connector = a.connector
     and a.org_id in (select platform.member_orgs())
     and (a.owner_kind <> 'user' or a.owner_user_id = v_user);
  return found;
end
$$;

REVOKE ALL ON FUNCTION platform.attach_terms_agreement(p_account uuid, p_agreement uuid, p_replaces boolean, p_shares_confirmed boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.attach_terms_agreement(p_account uuid, p_agreement uuid, p_replaces boolean, p_shares_confirmed boolean) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; à faire avant qu'une version à empreinte ne soit gardée, sinon les contraintes à
-- 40 caractères sont refusées)
--   drop function platform.attach_terms_agreement(uuid, uuid, boolean, boolean) ; drop function platform.own_terms_agreement(uuid, text, text, text, jsonb) ;
--   drop function platform.terms_text_matches(text, text, text, text, jsonb) ; drop function platform.archive_terms_text(text, text, jsonb, text) ;
--   drop function platform.account_connected(uuid) ;
--   settle_terms_agreements, accounts_settle_terms et son déclencheur : reprendre leurs corps de 20261229170900 ;
--   purge_terms_agreements, celui de 20261229170900 ; drop function platform.account_is_connected(text, text, text, text) ;
--   alter table platform.terms_texts drop column wording ; alter table platform.accounts drop column shares_unconfirmed_at ;
--   alter table platform.connector_consents drop column terms_agreement_id ; remettre les deux contraintes à 40 caractères.

-- ====================================================================================================
-- Partie 2 sur 3 : écrite en 20261230220000_platform_google_ferme_a_l_equipe.sql.
-- ====================================================================================================

-- Les connecteurs Google arrivés depuis la v3.6.0, fermés à l'équipe plateforme comme les sept premiers
-- (`docs/conception/acces-de-l-equipe-plateforme.md` § Les connecteurs fermés) : `google_drive_files` (les fichiers choisis de
-- Drive) et `gemini` (une clé de Google : un connecteur privé qui vise la même adresse l'est déjà).
-- Additive : deux lignes de référence, aucun droit ni aucune fonction. Le paquet d'avant marche avec.
-- Rollback : delete from platform.staff_closed_connectors where connector in ('gemini', 'google_drive_files').
SET LOCAL lock_timeout = '5s';

INSERT INTO platform.staff_closed_connectors (connector) VALUES ('gemini'), ('google_drive_files')
ON CONFLICT DO NOTHING;

-- ====================================================================================================
-- Partie 3 sur 3 : écrite en 20261230233000_platform_trace_des_prestataires.sql.
-- ====================================================================================================

-- La trace de chaque ouverture d'un connecteur dont l'hôte nomme le prestataire (`docs/conception/connecteurs-et-comptes.md`
-- § Prestataire montré à l'adoption ; proposé). `connector_activations` ne tient qu'une ligne par connecteur, que la
-- réouverture suivante réécrit, et le journal se purge : aucun des deux ne dit, plus tard, quel texte a été montré.
--
-- `provider_authorizations` : une ligne par ouverture (adopter, débloquer), l'organisation, le connecteur, la date, le
-- texte montré en français et en anglais et son empreinte. Aucune personne n'y est nommée : l'auteur du geste est au journal.
-- Écrite sous le rôle du serveur, dans la transaction qui ouvre ; aucun droit de la modifier ni de la supprimer. Lue par les
-- administrateurs de l'organisation, et portée par son export. Elle dure autant que l'organisation, et part avec elle.
--
-- `may_open_provider` : qui ouvre. Un membre de l'organisation au rôle administrateur, un accès de l'équipe plateforme n'y
-- suffisant pas ; quelqu'un de cette équipe, présente ou passée, seulement dans une organisation de l'équipe
-- (`was_or_is_staff`, `is_platform_org`, réunies comme dans `closed_connectors_for`). Le service pose la même question.
--
-- Additive : une table et une fonction neuves. Le paquet d'avant marche avec, sauf `org export`, qui refuse une table
-- qu'il ne connaît pas ; ce paquet sans elle : un connecteur à prestataire ne s'ouvre pas, tout le reste marche. À appliquer
-- avant le code. Rollback au bas du fichier.
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION platform.may_open_provider(p_org uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from platform.members m
                  where m.org_id = p_org and m.user_id = (select auth.uid()) and m.role = 'admin')
     and (not platform.was_or_is_staff((select auth.uid())) or platform.is_platform_org(p_org))
$$;
REVOKE ALL ON FUNCTION platform.may_open_provider(p_org uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.may_open_provider(p_org uuid) TO authenticated;

CREATE TABLE platform.provider_authorizations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id uuid NOT NULL,
    connector text NOT NULL,
    gesture text NOT NULL,
    digest text NOT NULL,
    content jsonb NOT NULL,
    authorized_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_authorizations_gesture_check CHECK ((gesture = ANY (ARRAY['adopted'::text, 'unblocked'::text]))),
    CONSTRAINT provider_authorizations_digest_check CHECK ((digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT provider_authorizations_content_check CHECK ((jsonb_typeof(content) = 'object'::text))
);

COMMENT ON TABLE platform.provider_authorizations IS 'Une ligne par ouverture d''un connecteur dont l''hôte nomme le prestataire : quand, et le texte montré, sans personne. Jamais modifiée ; part avec l''organisation.';

ALTER TABLE ONLY platform.provider_authorizations
    ADD CONSTRAINT provider_authorizations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform.provider_authorizations
    ADD CONSTRAINT provider_authorizations_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

CREATE INDEX idx_provider_authorizations_org_id ON platform.provider_authorizations USING btree (org_id, connector, authorized_at);

ALTER TABLE platform.provider_authorizations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS provider_authorizations_select_admin ON platform.provider_authorizations;
CREATE POLICY provider_authorizations_select_admin ON platform.provider_authorizations FOR SELECT TO authenticated USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_org_admin(org_id)));
DROP POLICY IF EXISTS provider_authorizations_insert_admin ON platform.provider_authorizations;
CREATE POLICY provider_authorizations_insert_admin ON platform.provider_authorizations FOR INSERT TO platform_server WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.may_open_provider(org_id)));

REVOKE ALL ON TABLE platform.provider_authorizations FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.provider_authorizations TO authenticated;
GRANT INSERT(org_id,connector,gesture,digest,content) ON TABLE platform.provider_authorizations TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; efface la trace : l'exporter d'abord)
--   drop table platform.provider_authorizations ; drop function platform.may_open_provider(uuid).
