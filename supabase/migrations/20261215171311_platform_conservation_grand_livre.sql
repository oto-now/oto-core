-- La conservation du grand livre de la clé de l'hôte (connecteurs et comptes, § Grand livre de la clé de l'hôte,
-- Conservation) : le détail par appel, qui porte l'identifiant de la personne, se garde un nombre de mois après le mois
-- facturé, puis s'efface. L'hôte fixe la durée pour toutes ses organisations et son outillage purge ce qui la dépasse
-- (`oto-platform journal purge --usage-months <mois>`, connexion d'administration). Sans durée, rien n'est purgé. Le
-- récapitulatif par facture n'est pas dans le paquet : l'hôte le fige à la facturation, avec ses prix. Un seul bloc
-- ROLLBACK en fin de fichier.

-- `purge_usage` balaie toutes les organisations par la date de règlement : l'index `usage_ledger_settled_idx`
-- (`org_id, settled_at`) ne sert que la lecture d'une organisation.
CREATE INDEX usage_ledger_settled_at_idx ON platform.usage_ledger USING btree (settled_at) WHERE (state = 'settled'::text);

-- `purge_usage` : les lignes réglées avant le début du mois civil UTC situé `p_months` mois avant le mois courant,
--    retirées (avec 12, une ligne réglée en janvier 2026 part à partir du 1er février 2027) ; une réservation en cours
--    (`held`) n'est jamais touchée ; une durée nulle ne purge rien ; une durée hors de 1 à 1 200 mois est refusée. Rend
--    le nombre de lignes retirées. Réservée à la connexion d'administration, comme `purge_expired` : aucun rôle de session
--    ne l'exécute.
CREATE FUNCTION platform.purge_usage(p_months integer) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_before timestamp with time zone;
  v_purged bigint := 0;
begin
  if p_months is null then
    return 0;
  end if;
  if p_months < 1 or p_months > 1200 then
    raise exception 'p_months must be between 1 and 1200 (got %)', p_months using errcode = '22023';
  end if;
  v_before := (pg_catalog.date_trunc('month', pg_catalog.now() at time zone 'UTC') - pg_catalog.make_interval(months => p_months)) at time zone 'UTC';
  delete from platform.usage_ledger l where l.state = 'settled' and l.settled_at < v_before;
  get diagnostics v_purged = row_count;
  return v_purged;
end
$$;

REVOKE ALL ON FUNCTION platform.purge_usage(p_months integer) FROM PUBLIC, anon, authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas cette fonction)
--   drop function platform.purge_usage(integer) ; drop index platform.usage_ledger_settled_at_idx.
