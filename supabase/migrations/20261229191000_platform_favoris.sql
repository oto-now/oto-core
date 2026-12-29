-- Migration : platform_favoris
-- Description : les favoris de chacun. Une ligne par personne et par contenu : le menu les montre en tête, à elle seule.
-- Sans elle, un contenu ouvert tous les jours se cherche dans tout l'arbre, ou se garde dans un seul navigateur.
--
-- La personne ne lit, n'ajoute et ne retire que ses propres lignes ; elle n'ajoute qu'un contenu de son organisation
-- qu'elle lit (`node_level_for` >= 1). Un favori n'ouvre aucun droit : devenu illisible, il ne se montre plus, et revient
-- avec la lecture. L'ordre est celui de l'ajout. Une personne retirée de l'organisation ou oubliée (`forget_user`) emporte
-- ses lignes (clé vers `members`, en cascade), un contenu purgé aussi (clé vers `nodes`). Jamais exportée.
-- Additive au sens de FR-INST-04 : une table, ses policies et ses privilèges ; aucune ligne réécrite, tout dans
-- `platform`. Portable : Supabase comme Postgres nu.

CREATE TABLE platform.node_favorites (
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    node_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON TABLE platform.node_favorites IS 'Favoris de chacun : une ligne par personne et par contenu, lue et écrite par elle seule.';

ALTER TABLE ONLY platform.node_favorites
    ADD CONSTRAINT node_favorites_pkey PRIMARY KEY (org_id, user_id, node_id);

ALTER TABLE ONLY platform.node_favorites
    ADD CONSTRAINT node_favorites_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.node_favorites
    ADD CONSTRAINT node_favorites_node_id_fkey FOREIGN KEY (node_id) REFERENCES platform.nodes(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.node_favorites
    ADD CONSTRAINT node_favorites_member_fkey FOREIGN KEY (org_id, user_id) REFERENCES platform.members(org_id, user_id) ON DELETE CASCADE;

-- La cascade d'un contenu supprimé (purge de la corbeille) : sans lui, chaque suppression parcourrait la table.
CREATE INDEX idx_node_favorites_node_id ON platform.node_favorites USING btree (node_id);

ALTER TABLE platform.node_favorites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS node_favorites_select_own ON platform.node_favorites;
CREATE POLICY node_favorites_select_own ON platform.node_favorites FOR SELECT TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

DROP POLICY IF EXISTS node_favorites_insert_own ON platform.node_favorites;
CREATE POLICY node_favorites_insert_own ON platform.node_favorites FOR INSERT TO authenticated WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (EXISTS ( SELECT 1
   FROM platform.nodes n
  WHERE ((n.id = node_favorites.node_id) AND (n.org_id = node_favorites.org_id) AND (platform.node_level_for(n.org_id, n.lpath, n.owner_kind, n.owner_team_id, n.owner_user_id) >= 1))))));

DROP POLICY IF EXISTS node_favorites_delete_own ON platform.node_favorites;
CREATE POLICY node_favorites_delete_own ON platform.node_favorites FOR DELETE TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

GRANT SELECT,DELETE ON TABLE platform.node_favorites TO authenticated;

GRANT INSERT(org_id),INSERT(user_id),INSERT(node_id) ON TABLE platform.node_favorites TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop table platform.node_favorites.
