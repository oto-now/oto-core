-- L'email groupé des commentaires ne cite plus ce que l'assistant de la personne a déjà lu
-- (`docs/conception/commentaires.md` § L'email groupé). `comment_digest_assistant_reads(commentaires)` rend, pour chaque
-- commentaire, les personnes dont l'assistant l'a reçu tel qu'il est écrit : comparé à sa dernière écriture, comme à
-- l'écran (`comment_assistant_reads`, `20261229191500`). La règle, une mention directe part toujours, est dans
-- `cli/comments-notify.mjs`. Au rôle du serveur seul, en session sans personne, comme les autres `comment_digest_*`
-- (`20261229190000`). Elle ne dit ni l'heure de la lecture ni le texte.
--
-- Additif : une fonction, rien d'autre. S'applique avant le code qui l'appelle ; le paquet d'avant marche avec elle, et
-- cite encore ce que l'assistant a lu.
CREATE FUNCTION platform.comment_digest_assistant_reads(p_comments uuid[])
    RETURNS TABLE(comment_id uuid, user_id uuid)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
#variable_conflict use_column
begin
  if (select auth.uid()) is not null then
    raise exception 'server session without a person only' using errcode = '42501';
  end if;
  return query
    select c.id, r.user_id
      from platform.comments c
      join platform.comment_assistant_reads r on r.thread_id = c.thread_id and r.last_comment_at >= greatest(c.created_at, c.edited_at)
     where c.id = any (p_comments);
end
$$;

REVOKE ALL ON FUNCTION platform.comment_digest_assistant_reads(p_comments uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION platform.comment_digest_assistant_reads(p_comments uuid[]) TO platform_server;

-- ROLLBACK: (jamais exécuté depuis le paquet)
--   drop function platform.comment_digest_assistant_reads(uuid[]).
