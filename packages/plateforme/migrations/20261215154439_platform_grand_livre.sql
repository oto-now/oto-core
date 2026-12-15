-- Le grand livre de la clé de l'hôte (oto-now/oto-core#353, point 4 ; #70) : une ligne par unité de chaque appel servi par
-- la clé de l'hôte (`holder: host`) d'une fonction qui déclare un `cost`, réservée au pire cas avant l'appel au tiers,
-- puis réglée au réel. Des quantités, jamais un prix : l'hôte tient son barème. Un appel servi par la clé du client n'y
-- entre pas.
-- 1. `platform.usage_ledger` : l'appel (`call_id`), l'organisation, la personne (`null` : un appel sans personne), le
--    compte qui a servi l'appel, le connecteur, la fonction (nom déclaré `<connecteur>.<fonction>`), l'unité, le pire
--    cas, la quantité (le pire cas tant que la ligne est réservée), l'état (`held` ou `settled`), d'où vient la quantité
--    réglée (`response`, `requests`, `worst_case`, `unreadable` comme `settledQuantities` ; `unknown_outcome`, un envoi
--    resté sans réponse, délai ou coupure ; `swept`, le balayage), et les dates de réservation, d'échéance et de
--    règlement. Lecture accordée aux personnes mais fermée par sa politique (`usage_ledger_select_none`, `false`, comme
--    le lexique) : aucune ligne visible ; aucun droit d'écriture ; seules les fonctions ci-dessous la touchent.
--    Supprimer une organisation efface son grand livre (cascade) : l'hôte facture avant.
-- 2. `hold_usage`, `settle_usage`, `release_usage`, `sweep_usage`, `read_usage` : `security definer`, accordées au rôle
--    du serveur seul, en session sans personne (`withRunnerSession`) ; une transaction qui porte une personne lève 42501.
--    Réserver vérifie que le compte est de l'organisation et du connecteur ; régler ne touche qu'une réservation en cours
--    (une réservation déjà balayée garde son pire cas) ; libérer supprime la réservation ; le balayage règle au pire cas
--    les réservations échues (`swept`) ; la lecture rend les quantités réglées d'un mois (à la date de règlement) et les
--    réservations en cours.
-- 3. `forget_user`, re-versionnée à signature identique (corps de 20261211141649) : la personne s'efface du grand livre
--    (`user_id` à nul), les quantités restent.
-- Purement additive : une table, cinq fonctions, une fonction re-versionnée.

CREATE TABLE platform.usage_ledger (
    call_id uuid NOT NULL,
    org_id uuid NOT NULL,
    user_id uuid,
    account_id uuid NOT NULL,
    connector text NOT NULL,
    function text NOT NULL,
    unit text NOT NULL,
    worst numeric NOT NULL,
    quantity numeric NOT NULL,
    state text NOT NULL,
    settled_from text,
    held_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    settled_at timestamp with time zone,
    CONSTRAINT usage_ledger_names_check CHECK (((char_length(connector) BETWEEN 1 AND 200) AND (char_length(function) BETWEEN 1 AND 400) AND (char_length(unit) BETWEEN 1 AND 100))),
    CONSTRAINT usage_ledger_quantities_check CHECK (((worst >= (0)::numeric) AND (worst < 'Infinity'::numeric) AND (quantity >= (0)::numeric) AND (quantity < 'Infinity'::numeric))),
    CONSTRAINT usage_ledger_state_check CHECK (((state = 'held'::text) AND (settled_from IS NULL) AND (settled_at IS NULL)) OR ((state = 'settled'::text) AND (settled_from = ANY (ARRAY['response'::text, 'requests'::text, 'worst_case'::text, 'unreadable'::text, 'unknown_outcome'::text, 'swept'::text])) AND (settled_at IS NOT NULL)))
);

COMMENT ON TABLE platform.usage_ledger IS 'Grand livre de la clé de l''hôte : une ligne par unité de chaque appel servi par la clé de l''hôte, réservée au pire cas puis réglée au réel ; des quantités, jamais un prix. Touchée par les fonctions du rôle du serveur seules.';

ALTER TABLE ONLY platform.usage_ledger
    ADD CONSTRAINT usage_ledger_pkey PRIMARY KEY (call_id, unit);

ALTER TABLE ONLY platform.usage_ledger
    ADD CONSTRAINT usage_ledger_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

CREATE INDEX usage_ledger_settled_idx ON platform.usage_ledger USING btree (org_id, settled_at) WHERE (state = 'settled'::text);

CREATE INDEX usage_ledger_held_idx ON platform.usage_ledger USING btree (expires_at) WHERE (state = 'held'::text);

ALTER TABLE platform.usage_ledger ENABLE ROW LEVEL SECURITY;

-- Une lecture fermée, comme celle du lexique (`lexicon_select_none`) : une session lit la table sans jamais y voir une
-- ligne ; aucune n'y écrit. Seules les fonctions ci-dessous la lisent et l'écrivent.
DROP POLICY IF EXISTS usage_ledger_select_none ON platform.usage_ledger;
CREATE POLICY usage_ledger_select_none ON platform.usage_ledger FOR SELECT TO authenticated USING (false);

REVOKE ALL ON TABLE platform.usage_ledger FROM PUBLIC, anon, authenticated, platform_server;
GRANT SELECT ON TABLE platform.usage_ledger TO authenticated;

CREATE FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) RETURNS void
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
  insert into platform.usage_ledger (call_id, org_id, user_id, account_id, connector, function, unit, worst, quantity, state, expires_at)
  select p_call, p_org, p_user, p_account, p_connector, p_function, u.unit, u.worst, u.worst, 'held', pg_catalog.now() + pg_catalog.make_interval(secs => p_seconds)
    from unnest(p_units, p_worst) as u(unit, worst);
end
$$;

REVOKE ALL ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.hold_usage(p_call uuid, p_org uuid, p_user uuid, p_account uuid, p_connector text, p_function text, p_units text[], p_worst numeric[], p_seconds integer) TO platform_server;

CREATE FUNCTION platform.settle_usage(p_call uuid, p_units text[], p_quantities numeric[], p_from text[]) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_settled integer;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  if pg_catalog.cardinality(p_units) <> pg_catalog.cardinality(p_quantities) or pg_catalog.cardinality(p_units) <> pg_catalog.cardinality(p_from) then
    raise exception 'settle_usage needs one quantity and one source per unit' using errcode = '22023';
  end if;
  -- Une réservation déjà réglée (balayée à son échéance) garde son pire cas : rien ne se règle deux fois.
  update platform.usage_ledger l
     set quantity = s.quantity, state = 'settled', settled_from = s.source, settled_at = pg_catalog.now()
    from unnest(p_units, p_quantities, p_from) as s(unit, quantity, source)
   where l.call_id = p_call and l.unit = s.unit and l.state = 'held';
  get diagnostics v_settled = row_count;
  return v_settled;
end
$$;

REVOKE ALL ON FUNCTION platform.settle_usage(p_call uuid, p_units text[], p_quantities numeric[], p_from text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.settle_usage(p_call uuid, p_units text[], p_quantities numeric[], p_from text[]) TO platform_server;

CREATE FUNCTION platform.release_usage(p_call uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_released integer;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  delete from platform.usage_ledger l where l.call_id = p_call and l.state = 'held';
  get diagnostics v_released = row_count;
  return v_released;
end
$$;

REVOKE ALL ON FUNCTION platform.release_usage(p_call uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.release_usage(p_call uuid) TO platform_server;

CREATE FUNCTION platform.sweep_usage() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_swept integer;
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  -- Une réservation échue : le processus qui la tenait est tombé pendant l'appel, que le tiers a peut-être servi.
  update platform.usage_ledger l
     set state = 'settled', settled_from = 'swept', settled_at = pg_catalog.now()
   where l.state = 'held' and l.expires_at < pg_catalog.now();
  get diagnostics v_swept = row_count;
  return v_swept;
end
$$;

REVOKE ALL ON FUNCTION platform.sweep_usage() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.sweep_usage() TO platform_server;

CREATE FUNCTION platform.read_usage(p_org uuid, p_month date) RETURNS TABLE(state text, connector text, function text, user_id uuid, account_id uuid, unit text, quantity numeric, calls bigint)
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
  return query
    select 'settled'::text, l.connector, l.function, l.user_id, l.account_id, l.unit, sum(l.quantity), count(*)
      from platform.usage_ledger l
     where l.org_id = p_org and l.state = 'settled' and l.settled_at >= v_from and l.settled_at < v_to
     group by l.connector, l.function, l.user_id, l.account_id, l.unit;
  -- Les réservations en cours se régleront maintenant ou plus tard : elles ne comptent qu'au mois en cours.
  if pg_catalog.now() >= v_from and pg_catalog.now() < v_to then
    return query
      select 'held'::text, l.connector, l.function, null::uuid, null::uuid, l.unit, sum(l.quantity), count(*)
        from platform.usage_ledger l
       where l.org_id = p_org and l.state = 'held'
       group by l.connector, l.function, l.unit;
  end if;
end
$$;

REVOKE ALL ON FUNCTION platform.read_usage(p_org uuid, p_month date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.read_usage(p_org uuid, p_month date) TO platform_server;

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
  delete from platform.ctx where user_id = p_user;
  delete from platform.platform_grants where user_id = p_user;
  delete from platform.platform_staff where user_id = p_user;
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
end;
$$;

REVOKE ALL ON FUNCTION platform.forget_user(p_user uuid) FROM PUBLIC;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente, qui n'appelle pas ces fonctions)
--   drop function platform.read_usage(uuid, date) ; drop function platform.sweep_usage() ;
--   drop function platform.release_usage(uuid) ; drop function platform.settle_usage(uuid, text[], numeric[], text[]) ;
--   drop function platform.hold_usage(uuid, uuid, uuid, uuid, text, text, text[], numeric[], integer) ;
--   forget_user : reprendre son corps de 20261211141649 ; drop table platform.usage_ledger.
