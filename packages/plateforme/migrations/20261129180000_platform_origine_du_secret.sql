-- L'origine d'un secret de compte (connecteurs privés, § Origine d'un secret) : le compte d'un connecteur privé garde,
-- à la saisie de son secret, l'origine de la définition servie (`https://hôte`, celles de l'API et du jeton, triées) ;
-- à l'appel, une origine qui a changé depuis refuse le compte jusqu'à une nouvelle saisie : un secret ne part que vers
-- l'origine pour laquelle il a été posé. Nulle pour un compte d'un connecteur de l'instance, dont l'adresse est du code.
-- Lue par `authenticated` (aucun secret), écrite sous le rôle du serveur seul, avec le secret (`setAccountSecret`).
-- Additif : le paquet sans elle échoue sur la saisie d'un secret et sur l'appel d'un compte.

ALTER TABLE platform.accounts ADD COLUMN secret_origin text;

COMMENT ON COLUMN platform.accounts.secret_origin IS 'Origine pour laquelle le secret d''un compte de connecteur privé a été posé (connecteurs privés) ; nulle ailleurs. Écrite sous le rôle du serveur avec le secret.';

GRANT SELECT(secret_origin) ON TABLE platform.accounts TO authenticated;
GRANT UPDATE(secret_origin) ON TABLE platform.accounts TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne lit pas la colonne)
--   alter table platform.accounts drop column secret_origin.
