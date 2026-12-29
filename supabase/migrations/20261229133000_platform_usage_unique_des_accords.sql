-- L'usage unique d'un jeton de confirmation (connecteurs et comptes, § H86) : une fonction sensible ne court qu'une fois
-- sur un jeton. La prise s'inscrit ici juste avant l'exécution, puis son issue ; un jeton déjà pris ne relance rien, et la
-- réponse dit ce qu'il est devenu. Des empreintes, un état et des dates : ni jeton, ni argument, ni texte, ni personne,
-- ni organisation. Une ligne vit une heure, bien plus que son jeton (dix minutes) ; les lignes échues partent à la
-- prise suivante, comme les travaux effacés au passage de leur ménage. Additive : le paquet de la version précédente
-- marche avec, sans y écrire. Un seul bloc ROLLBACK en fin de fichier.

-- 1. La table. `token_digest` : l'empreinte du jeton, la clé qui rend la prise unique. `call_digest` : l'empreinte signée de
--    l'appel (personne, organisation, fonction, équipe, compte, arguments), pour reconnaître un appel identique.
--    `state` : `running` (pris, sans issue inscrite), `queued` (mis en file), `done` (a couru), `refused` (refus certain,
--    rien n'est fait), `unknown` (l'action a pu aboutir).
CREATE TABLE platform.confirmation_uses (
    token_digest text NOT NULL,
    call_digest text NOT NULL,
    state text DEFAULT 'running'::text NOT NULL,
    claimed_at timestamp with time zone DEFAULT now() NOT NULL,
    settled_at timestamp with time zone,
    expires_at timestamp with time zone DEFAULT (now() + '01:00:00'::interval) NOT NULL,
    CONSTRAINT confirmation_uses_digests_check CHECK (((token_digest ~ '^[0-9a-f]{64}$'::text) AND (call_digest ~ '^[0-9a-f]{64}$'::text))),
    CONSTRAINT confirmation_uses_state_check CHECK ((((state = 'running'::text) AND (settled_at IS NULL)) OR ((state = ANY (ARRAY['queued'::text, 'done'::text, 'refused'::text, 'unknown'::text])) AND (settled_at IS NOT NULL))))
);

COMMENT ON TABLE platform.confirmation_uses IS 'Jetons de confirmation déjà pris : une empreinte, un état et des dates, une heure au plus. Touchée par ses fonctions, au rôle du serveur seul.';

ALTER TABLE ONLY platform.confirmation_uses
    ADD CONSTRAINT confirmation_uses_pkey PRIMARY KEY (token_digest);

CREATE INDEX idx_confirmation_uses_call_digest_claimed_at ON platform.confirmation_uses USING btree (call_digest, claimed_at);

CREATE INDEX idx_confirmation_uses_expires_at ON platform.confirmation_uses USING btree (expires_at);

ALTER TABLE platform.confirmation_uses ENABLE ROW LEVEL SECURITY;

-- Une lecture fermée, comme celle du grand livre (`usage_ledger_select_none`) : une session n'y voit aucune ligne et n'y
-- écrit pas ; seules les fonctions ci-dessous la touchent.
DROP POLICY IF EXISTS confirmation_uses_select_none ON platform.confirmation_uses;
CREATE POLICY confirmation_uses_select_none ON platform.confirmation_uses FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.confirmation_uses FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.confirmation_uses TO authenticated;

-- 2. `read_confirmation` : l'usage de ce jeton pour cet appel (`same` vrai), et le dernier autre appel identique qui a pu
--    aboutir (`same` faux) ; aucune ligne sans l'un ni l'autre. Un usage sans issue depuis dix minutes se lit `unknown` : le processus
--    qui le tenait a pu tomber pendant l'appel.
CREATE FUNCTION platform.read_confirmation(p_token text, p_call text) RETURNS TABLE(same boolean, token_digest text, state text, claimed_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select u.token_digest is not distinct from p_token,
         u.token_digest,
         case when u.state = 'running' and u.claimed_at < pg_catalog.now() - interval '10 minutes' then 'unknown' else u.state end,
         u.claimed_at
    from platform.confirmation_uses u
   where u.call_digest = p_call and u.expires_at > pg_catalog.now()
     and (u.token_digest is not distinct from p_token
       or u.token_digest = (
         select last.token_digest from platform.confirmation_uses last
          where last.call_digest = p_call and last.state <> 'refused' and last.expires_at > pg_catalog.now()
            and last.token_digest is distinct from p_token
          order by last.claimed_at desc, last.token_digest limit 1))
$$;

-- 3. `claim_confirmation` : prend le jeton. Vrai pour une seule transaction. Faux quand le jeton est déjà pris, ou quand un
--    appel identique a été confirmé depuis le récapitulatif : `p_prior` est l'empreinte de celui que le récapitulatif
--    disait (nulle : aucun). Le verrou sur l'appel met ses prises en file. Les lignes échues partent d'abord.
CREATE FUNCTION platform.claim_confirmation(p_token text, p_call text, p_prior text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_last text;
  v_claimed integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(8001, pg_catalog.hashtext(p_call));
  delete from platform.confirmation_uses u
   where u.token_digest in (
     select old.token_digest from platform.confirmation_uses old
      where old.expires_at <= pg_catalog.now() order by old.expires_at limit 500 for update skip locked);
  select u.token_digest into v_last from platform.confirmation_uses u
   where u.call_digest = p_call and u.state <> 'refused' and u.expires_at > pg_catalog.now()
   order by u.claimed_at desc, u.token_digest limit 1;
  if v_last is not null and v_last is distinct from p_prior then
    return false;
  end if;
  -- L'heure de l'horloge, pas celle du début de la transaction, qui a pu attendre le verrou.
  insert into platform.confirmation_uses (token_digest, call_digest, claimed_at, expires_at)
  values (p_token, p_call, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '1 hour')
  on conflict (token_digest) do nothing;
  get diagnostics v_claimed = row_count;
  return v_claimed = 1;
end
$$;

-- 4. `settle_confirmation` : l'issue d'un usage, inscrite une fois.
CREATE FUNCTION platform.settle_confirmation(p_token text, p_state text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update platform.confirmation_uses u set state = p_state, settled_at = pg_catalog.clock_timestamp()
   where u.token_digest = p_token and u.state = 'running'
$$;

REVOKE ALL ON FUNCTION platform.read_confirmation(p_token text, p_call text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.read_confirmation(p_token text, p_call text) TO platform_server;
REVOKE ALL ON FUNCTION platform.claim_confirmation(p_token text, p_call text, p_prior text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.claim_confirmation(p_token text, p_call text, p_prior text) TO platform_server;
REVOKE ALL ON FUNCTION platform.settle_confirmation(p_token text, p_state text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_confirmation(p_token text, p_state text) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas ces fonctions)
--   drop function platform.settle_confirmation(text, text) ; drop function platform.claim_confirmation(text, text, text) ;
--   drop function platform.read_confirmation(text, text) ; drop table platform.confirmation_uses.
