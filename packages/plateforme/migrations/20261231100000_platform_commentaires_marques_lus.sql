-- Migration : platform_commentaires_marques_lus
-- Description : ce qu'une personne marque comme lu des commentaires (`docs/conception/commentaires.md` § Marquer comme lu).
-- `comment_reads` : une ligne par fil et par personne, la dernière écriture (création ou modification d'un commentaire)
-- qu'elle dit avoir vue, nulle quand elle l'a marqué non lu, jusqu'où elle l'a dit à l'écran (`screen_through`, nulle
-- quand seul son assistant a marqué le fil pour elle), et l'heure du dernier geste. Sans elle, un fil ne se lit qu'en
-- ouvrant sa page : traité ailleurs, avec son assistant par exemple, il reste « Non lu ».
--
-- À part de `comment_assistant_reads`, qui dit ce que son assistant a reçu et ne marque rien pour elle. Chacun lit et
-- écrit ses seules lignes, sur un fil qu'il lit (`comment_threads_select_reader` s'applique dans la policy) : la table ne
-- montre à personne d'autre ce qui a été lu ; un appel d'assistant garde sa ligne au journal. Une personne retirée ou oubliée (clé vers `members`), un fil supprimé
-- ou sa page purgée emportent leurs lignes. Aucune suppression sous une session. Exportée dans l'archive de la personne
-- seule.
--
-- `comment_digest_person_reads(commentaires)` rend, pour chaque commentaire, les personnes qui l'ont marqué lu tel qu'il
-- est écrit, et si c'est à l'écran (`on_screen`) : l'email groupé ne le cite plus ; une mention directe part encore quand
-- seul l'assistant l'a marqué. Au rôle du serveur seul, en session sans
-- personne, comme les autres `comment_digest_*`.
--
-- Additif : une table et une fonction, aucune ligne réécrite. S'applique avant le code qui la lit ; le paquet d'avant
-- marche avec, sauf `org export`, qui refuse une table inconnue jusqu'à sa mise à jour.
CREATE TABLE platform.comment_reads (
    thread_id uuid NOT NULL,
    user_id uuid NOT NULL,
    org_id uuid NOT NULL,
    read_through timestamp with time zone,
    screen_through timestamp with time zone,
    marked_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON TABLE platform.comment_reads IS 'Les fils de commentaires qu''une personne a marqués : la dernière écriture qu''elle dit avoir vue, nulle pour un fil marqué non lu ; jusqu''où elle l''a dit à l''écran ; l''heure du geste. Lue et écrite par elle seule.';

ALTER TABLE ONLY platform.comment_reads
    ADD CONSTRAINT comment_reads_pkey PRIMARY KEY (thread_id, user_id);

ALTER TABLE ONLY platform.comment_reads
    ADD CONSTRAINT comment_reads_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES platform.comment_threads(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.comment_reads
    ADD CONSTRAINT comment_reads_org_id_fkey FOREIGN KEY (org_id) REFERENCES platform.orgs(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform.comment_reads
    ADD CONSTRAINT comment_reads_member_fkey FOREIGN KEY (org_id, user_id) REFERENCES platform.members(org_id, user_id) ON DELETE CASCADE;

-- La cascade d'un membre retiré ou oublié.
CREATE INDEX idx_comment_reads_org_id_user_id ON platform.comment_reads USING btree (org_id, user_id);

ALTER TABLE platform.comment_reads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS comment_reads_select_own ON platform.comment_reads;
CREATE POLICY comment_reads_select_own ON platform.comment_reads FOR SELECT TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs))));

DROP POLICY IF EXISTS comment_reads_insert_own ON platform.comment_reads;
CREATE POLICY comment_reads_insert_own ON platform.comment_reads FOR INSERT TO authenticated WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (EXISTS ( SELECT 1
   FROM platform.comment_threads t
  WHERE ((t.id = comment_reads.thread_id) AND (t.org_id = comment_reads.org_id))
 OFFSET 0))));

DROP POLICY IF EXISTS comment_reads_update_own ON platform.comment_reads;
CREATE POLICY comment_reads_update_own ON platform.comment_reads FOR UPDATE TO authenticated USING (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)))) WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (org_id IN ( SELECT platform.member_orgs() AS member_orgs)) AND (EXISTS ( SELECT 1
   FROM platform.comment_threads t
  WHERE ((t.id = comment_reads.thread_id) AND (t.org_id = comment_reads.org_id))
 OFFSET 0))));

REVOKE ALL ON TABLE platform.comment_reads FROM PUBLIC, anon, authenticated, platform_server;

GRANT SELECT ON TABLE platform.comment_reads TO authenticated;

GRANT INSERT(thread_id),INSERT(user_id),INSERT(org_id),INSERT(read_through),INSERT(screen_through) ON TABLE platform.comment_reads TO authenticated;

GRANT UPDATE(read_through),UPDATE(screen_through),UPDATE(marked_at) ON TABLE platform.comment_reads TO authenticated;

CREATE FUNCTION platform.comment_digest_person_reads(p_comments uuid[])
    RETURNS TABLE(comment_id uuid, user_id uuid, on_screen boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select c.id, m.user_id, coalesce(m.screen_through >= greatest(c.created_at, c.edited_at), false)
      from platform.comments c
      join platform.comment_reads m on m.thread_id = c.thread_id and m.read_through >= greatest(c.created_at, c.edited_at)
     where c.id = any (p_comments);
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_person_reads(p_comments uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_person_reads(p_comments uuid[]) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.comment_digest_person_reads(uuid[]) ; drop table platform.comment_reads.
