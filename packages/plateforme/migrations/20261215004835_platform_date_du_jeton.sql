-- La date d'obtention du jeton d'un compte (connecteurs et comptes, § Comptes à plusieurs champs et réglages) : posée à
-- chaque écriture de `token_ciphertext`, effacée avec lui. Après un 401, le jeton d'un échange obtenu depuis moins d'une
-- minute ne se renouvelle pas : le refus du tiers se rend tel quel. Lue par `authenticated` (aucun secret), écrite sous
-- le rôle du serveur seul, avec le jeton. Additif : le paquet sans elle échoue sur l'appel d'un compte à jeton ; un
-- paquet plus ancien avec elle la laisse telle quelle, et un jeton gardé sans date se renouvelle comme avant.

ALTER TABLE platform.accounts ADD COLUMN token_obtained_at timestamp with time zone;

COMMENT ON COLUMN platform.accounts.token_obtained_at IS 'Date d''obtention du jeton rangé dans token_ciphertext ; nulle sans jeton. Écrite sous le rôle du serveur avec le jeton.';

GRANT SELECT(token_obtained_at) ON TABLE platform.accounts TO authenticated;
GRANT UPDATE(token_obtained_at) ON TABLE platform.accounts TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne lit pas la colonne)
--   alter table platform.accounts drop column token_obtained_at.
