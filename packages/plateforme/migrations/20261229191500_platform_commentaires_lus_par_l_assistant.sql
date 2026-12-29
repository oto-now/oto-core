-- Ce que l'assistant d'une personne a lu des commentaires (`docs/conception/commentaires.md` § Ce que l'assistant a lu).
-- `comment_assistant_reads` : une ligne par fil et par personne, la date de la dernière écriture d'un autre (création ou
-- modification d'un commentaire) transmise à son assistant, et l'heure de cette transmission. Sans elle, la personne ne sait pas ce que son assistant a déjà lu, et
-- `comment.list` sans chemin resservirait toujours les mêmes fils.
--
-- Chacun lit et écrit ses seules lignes, sur un fil qu'il lit (`comment_threads_select_reader` s'applique dans la
-- policy) : l'auteur d'un commentaire n'apprend pas qu'il a été lu. La base ne sait pas si un assistant a lu : la ligne est
-- une indication, comme `via_assistant`. Une personne retirée ou oubliée (clé vers `members`), un fil supprimé ou sa page
-- purgée emportent leurs lignes. Jamais exportée. Aucune suppression sous une session.
--
-- Additif : une table, aucune ligne réécrite. S'applique avant le code qui la lit ; le paquet d'avant marche avec, sauf
-- `org export`, qui refuse une table inconnue jusqu'à sa mise à jour.
CREATE TABLE platform.comment_assistant_reads (
    thread_id uuid NOT NULL,
    user_id uuid NOT NULL,
    org_id uuid NOT NULL,
    last_comment_at timestamp with time zone NOT NULL,
    read_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON TABLE platform.comment_assistant_reads IS 'Les commentaires transmis à l''assistant d''une personne : par fil, la date de la dernière écriture d''un autre transmise et l''heure de la transmission. Lue et écrite par la personne seule.';

ALTER TABLE ONLY platform.comment_assistant_reads
    ADD CONSTRAINT comment_assistant_reads_pkey PRIMARY KEY (thread_id, user_id);

ALTER TABLE ONLY platform.comment_assistant_reads
    ADD CONSTRAINT comment_assistant_reads_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES platform.comment_threads(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.comment_assistant_reads
    ADD CONSTRAINT comment_assistant_reads_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.comment_assistant_reads
    ADD CONSTRAINT comment_assistant_reads_member_fkey FOREIGN KEY (org_id, user_id) REFERENCES platform.members(org_id, user_id) ON DELETE CASCADE;

-- La cascade d'un membre retiré ou oublié.
CREATE INDEX idx_comment_assistant_reads_org_id_user_id ON platform.comment_assistant_reads USING btree (org_id, user_id);

ALTER TABLE platform.comment_assistant_reads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS comment_assistant_reads_select_own ON platform.comment_assistant_reads;
CREATE POLICY comment_assistant_reads_select_own ON platform.comment_assistant_reads FOR SELECT TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

DROP POLICY IF EXISTS comment_assistant_reads_insert_own ON platform.comment_assistant_reads;
CREATE POLICY comment_assistant_reads_insert_own ON platform.comment_assistant_reads FOR INSERT TO authenticated WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (EXISTS ( SELECT 1
   FROM platform.comment_threads t
  WHERE ((t.id = comment_assistant_reads.thread_id) AND (t.org_id = comment_assistant_reads.org_id))
 OFFSET 0))));

DROP POLICY IF EXISTS comment_assistant_reads_update_own ON platform.comment_assistant_reads;
CREATE POLICY comment_assistant_reads_update_own ON platform.comment_assistant_reads FOR UPDATE TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)))) WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (EXISTS ( SELECT 1
   FROM platform.comment_threads t
  WHERE ((t.id = comment_assistant_reads.thread_id) AND (t.org_id = comment_assistant_reads.org_id))
 OFFSET 0))));

REVOKE ALL ON TABLE platform.comment_assistant_reads FROM PUBLIC, anon, authenticated, platform_server;

GRANT SELECT ON TABLE platform.comment_assistant_reads TO authenticated;

GRANT INSERT(thread_id),INSERT(user_id),INSERT(org_id),INSERT(last_comment_at) ON TABLE platform.comment_assistant_reads TO authenticated;

GRANT UPDATE(last_comment_at),UPDATE(read_at) ON TABLE platform.comment_assistant_reads TO authenticated;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop table platform.comment_assistant_reads.
