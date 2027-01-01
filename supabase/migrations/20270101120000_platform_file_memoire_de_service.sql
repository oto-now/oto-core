-- File de travail : la mémoire de service d'une ligne et le compte de ses réservations sans écriture (tableaux, § File de
-- travail : mémoire de service et plafond de reprises). `last_claimed_at` range la file, la création tenant lieu de date
-- pour une ligne jamais servie ; `unwritten_claims` compte les réservations depuis la dernière écriture. La mise de côté
-- se calcule : elle ne se range pas. Aucune policy ni aucun déclencheur ne change : qui écrit la ligne tient les deux.
-- Additive, aucune ligne reprise ; le paquet de la version précédente marche avec. La création de l'index fait attendre
-- les lectures et les écritures de `blocks` : sa durée suit leur nombre (note de la migration).

-- Un verrou tenu ailleurs fait échouer la migration au bout de 5 s, sans rien écrire : elle se relance.
SET LOCAL lock_timeout = '5s';

ALTER TABLE platform.blocks
  ADD COLUMN last_claimed_at timestamp with time zone,
  ADD COLUMN unwritten_claims integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT blocks_unwritten_claims_check CHECK (unwritten_claims >= 0);

-- L'ordre de la file, rangé par la base. `idx_blocks_node_id_updated_at_key` reste : le paquet précédent le lit.
CREATE INDEX idx_blocks_node_id_last_claimed_at ON platform.blocks USING btree (node_id, (COALESCE(last_claimed_at, created_at)), updated_at, key) WHERE ((state = 'published'::text) AND (type = 'row'::text));

-- La modification seule : une ligne naît jamais servie. `platform_server` hérite d'`authenticated`.
GRANT UPDATE (last_claimed_at, unwritten_claims) ON platform.blocks TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet ; avec le paquet de la version précédente)
--   drop index platform.idx_blocks_node_id_last_claimed_at ;
--   alter table platform.blocks drop column unwritten_claims, drop column last_claimed_at ;
--   la date de dernier service et le compte de chaque ligne se perdent ; aucune donnée d'un tableau ne change.
