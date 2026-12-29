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
