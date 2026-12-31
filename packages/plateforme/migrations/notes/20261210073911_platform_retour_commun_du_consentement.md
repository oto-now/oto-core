`20261210073911_platform_retour_commun_du_consentement.sql` (non publiée ; connecteurs et comptes, § Consentement
d'une personne) : la colonne `connector_consents.origin` (l'origine de confiance de l'organisation d'où part un
consentement, `https://<hôte>[:port]`, `http` sur le poste local seul, 300 caractères au plus ; nulle sans elle et pour
une demande posée avant), écrite au départ par le seul rôle du serveur (`platform_server`), et la fonction `platform.connector_consent_origin(p_state_hash)` (`security
definer`, `stable`, exécutable par `anon` seul), qui rend l'origine retenue d'une demande en cours par l'empreinte de
son `state`, si son hôte est une adresse de l'organisation de la demande (`org_domains`), sans la consommer : le retour commun
d'un hôte qui déclare `consentReturnOrigin` y lit où renvoyer le navigateur. Additif ; le paquet sans elle échoue au
départ d'un consentement ; un paquet plus ancien avec elle laisse la colonne nulle. Rien à relancer avant. Rollback
dans le fichier.
