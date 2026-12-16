-- La clé du client contournée (oto-now/oto-core#353, décisions de JB du 15/12) : un appel servi par la clé de l'hôte
-- alors que l'organisation avait son propre compte du connecteur, actif ou en erreur, à l'une des étapes de l'appel,
-- sans qu'aucun compte actif n'atteigne le niveau qu'exige la fonction pour la personne (le plus souvent la garde de
-- dépense : la lecture seule sur le compte de l'organisation ; ou un compte en erreur, à reconnecter). L'appel reste
-- servi par l'hôte ; le grand livre le marque, pour que l'hôte le montre à part.
-- 1. `usage_ledger.client_key_bypassed` : `false` par défaut, lignes déjà écrites comprises.
-- 2. `hold_usage` à dix paramètres, le dernier la marque, sans défaut ; celle à neuf, re-versionnée à signature
--    identique (son corps, celui de 20261215154439, passe dans la nouvelle), l'appelle avec `false` : un seul corps.
-- 3. `read_usage` rend `client_key_bypassed` et regroupe aussi par elle, réglées comme réservées : supprimée puis
--    recréée, son type de retour changeant (elle arrive avec 20261215154439, qu'aucune version publiée ne porte).
-- Additive : une colonne à défaut, une surcharge, une fonction re-versionnée, une fonction de lecture recréée.

ALTER TABLE platform.usage_ledger ADD COLUMN client_key_bypassed boolean DEFAULT false NOT NULL;

COMMENT ON COLUMN platform.usage_ledger.client_key_bypassed IS 'Appel servi par la clé de l''hôte alors que l''organisation avait son propre compte du connecteur, sous le niveau qu''exige la fonction pour la personne ou en erreur.';

CREATE FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer, p_client_key_bypassed boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- La session du serveur sans personne seule (`withRunnerSession`) : `platform_server` sert aussi aux transactions faites
  -- au nom d'une personne, qui n'appellent pas cette fonction.
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_units is null or pg_catalog.cardinality(p_units) = 0 or pg_catalog.cardinality(p_units) <> pg_catalog.cardinality(p_worst) then
    raise exception 'hold_usage needs one worst case per unit' using errcode = '22023';
  end if;
  if p_seconds is null or p_seconds < 1 or p_seconds > 604800 then
    raise exception 'hold_usage needs a hold of 1 second to 7 days' using errcode = '22023';
  end if;
  if not exists (select 1 from platform.accounts a where a.id = p_account and a.org_id = p_org and a.connector = p_connector) then
    raise exception 'account not of this organisation and connector' using errcode = '42501';
  end if;
  -- Une marque nulle est refusée par la colonne (`not null`, 23502) : la réservation ne s'écrit pas, l'appel non plus.
  insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, expires_at, client_key_bypassed)
  select p_call, p_org, p_user, p_account, p_connector, p_function, u.unit, u.worst, u.worst, 'held', pg_catalog.now() + pg_catalog.make_interval(secs => p_seconds), p_client_key_bypassed
    from unnest(p_units, p_worst) as u(unit, worst);
end
$$;

REVOKE ALL ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer, p_client_key_bypassed boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer, p_client_key_bypassed boolean) TO platform_server;

CREATE OR REPLACE FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  -- Un paquet qui ne connaît pas la marque : un appel sans clé du client contournée.
  perform platform.hold_usage(p_call, p_org, p_user, p_account, p_connector, p_function, p_units, p_worst, p_seconds, false);
end
$$;

REVOKE ALL ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) TO platform_server;

DROP FUNCTION IF EXISTS platform.read_usage(uuid, date);
CREATE FUNCTION platform.read_usage(p_org uuid, p_month date) RETURNS TABLE(state text, connector text, function text, user_id uuid, account_id uuid, client_key_bypassed boolean, unit text, quantity numeric, calls bigint)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
declare
  v_from timestamp with time zone;
  v_to timestamp with time zone;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if p_month is null or pg_catalog.date_trunc('month', p_month) <> p_month then
    raise exception 'read_usage needs the first day of a month' using errcode = '22023';
  end if;
  if not exists (select 1 from platform.orgs o where o.id = p_org) then
    raise exception 'organisation not found' using errcode = 'P0002';
  end if;
  -- Le mois civil UTC, compté à la date de règlement.
  v_from := p_month::timestamp at time zone 'UTC';
  v_to := (p_month + interval '1 month')::timestamp at time zone 'UTC';
  -- La clé du client contournée en ligne à part : la somme des deux lignes d'un groupe est celle d'avant la marque.
  return query
    select 'settled'::text, l.connector, l.function, l.user_id, l.account_id, l.client_key_bypassed, l.unit, sum(l.quantity), count(*)
      from platform.usage_ledger l
     where l.org_id = p_org and l.state = 'settled' and l.settled_at >= v_from and l.settled_at < v_to
     group by l.connector, l.function, l.user_id, l.account_id, l.client_key_bypassed, l.unit;
  -- Les réservations en cours se régleront maintenant ou plus tard : elles ne comptent qu'au mois en cours.
  if pg_catalog.now() >= v_from and pg_catalog.now() < v_to then
    return query
      select 'held'::text, l.connector, l.function, null::uuid, null::uuid, l.client_key_bypassed, l.unit, sum(l.quantity), count(*)
        from platform.usage_ledger l
       where l.org_id = p_org and l.state = 'held'
       group by l.connector, l.function, l.client_key_bypassed, l.unit;
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.read_usage(p_org uuid, p_month date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.read_usage(p_org uuid, p_month date) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui ne lit pas la marque)
--   read_usage : drop function platform.read_usage(uuid, date), puis reprendre son corps de 20261215154439 ;
--   hold_usage à neuf paramètres : reprendre son corps de 20261215154439 ;
--   drop function platform.hold_usage(uuid, uuid, uuid, uuid, text, text, text[], numeric[], integer, boolean) ;
--   alter table platform.usage_ledger drop column client_key_bypassed.
