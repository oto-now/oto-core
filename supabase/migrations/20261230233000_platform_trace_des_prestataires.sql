-- La trace de chaque ouverture d'un connecteur dont l'hôte nomme le prestataire (`docs/conception/connecteurs-et-comptes.md`
-- § Prestataire montré à l'adoption ; proposé). `connector_activations` ne tient qu'une ligne par connecteur, que la
-- réouverture suivante réécrit, et le journal se purge : aucun des deux ne dit, plus tard, qui a autorisé quoi.
--
-- `provider_authorizations` : une ligne par ouverture (adopter, débloquer), l'organisation, l'administrateur (identifiant et
-- adresse), la date, le texte montré en français et en anglais et son empreinte. Écrite sous le rôle du serveur, dans la
-- transaction qui ouvre, au nom de l'appelant ; aucun droit de la modifier ni de la supprimer. Lue par les
-- administrateurs de l'organisation, et portée par son export. Elle dure autant que l'organisation, et part avec elle ; une
-- personne oubliée (`forget_user`) y reste nommée, comme dans ses accords (`terms_agreements`).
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
    user_id uuid NOT NULL,
    user_email text NOT NULL,
    gesture text NOT NULL,
    digest text NOT NULL,
    content jsonb NOT NULL,
    authorized_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_authorizations_email_check CHECK ((user_email <> ''::text)),
    CONSTRAINT provider_authorizations_gesture_check CHECK ((gesture = ANY (ARRAY['adopted'::text, 'unblocked'::text]))),
    CONSTRAINT provider_authorizations_digest_check CHECK ((digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT provider_authorizations_content_check CHECK ((jsonb_typeof(content) = 'object'::text))
);

COMMENT ON TABLE platform.provider_authorizations IS 'Une ligne par ouverture d''un connecteur dont l''hôte nomme le prestataire : qui, quand, et le texte montré. Jamais modifiée ; part avec l''organisation.';

ALTER TABLE ONLY platform.provider_authorizations
    ADD CONSTRAINT provider_authorizations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform.provider_authorizations
    ADD CONSTRAINT provider_authorizations_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

CREATE INDEX idx_provider_authorizations_org_id ON platform.provider_authorizations USING btree (org_id, connector, authorized_at);

ALTER TABLE platform.provider_authorizations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS provider_authorizations_select_admin ON platform.provider_authorizations;
CREATE POLICY provider_authorizations_select_admin ON platform.provider_authorizations FOR SELECT TO authenticated USING (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.is_org_admin(org_id)));
DROP POLICY IF EXISTS provider_authorizations_insert_admin ON platform.provider_authorizations;
CREATE POLICY provider_authorizations_insert_admin ON platform.provider_authorizations FOR INSERT TO platform_server WITH CHECK (((org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND platform.may_open_provider(org_id) AND (user_id = ( SELECT auth.uid() AS uid))));

REVOKE ALL ON TABLE platform.provider_authorizations FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.provider_authorizations TO authenticated;
GRANT INSERT(org_id,connector,user_id,user_email,gesture,digest,content) ON TABLE platform.provider_authorizations TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; efface la trace : l'exporter d'abord)
--   drop table platform.provider_authorizations ; drop function platform.may_open_provider(uuid).
