// Les mots d'une demande de `find` qu'aucun des contenus rendus ne porte. La recherche corrige un mot que le lexique ne
// connaît pas par le plus ressemblant (« subvention » rend « invention ») : sans ce module, ces contenus proches se lisent
// comme une réponse. Il ne parle que des contenus rendus, déjà filtrés par niveau, et ne lit ni le lexique ni la correction :
// un mot d'un nœud illisible et un mot inconnu se disent de même (HN-E01S13-3).
import { normalizeTitle } from "../schemas/nodes"
import type { PlatformDb } from "./db"
import { inTransaction } from "./errors"
import type { Identity } from "./identity"

/** Les mots, sans accent ni casse, dont l'absence n'apprend rien ; ceux de la liste `french` de Postgres s'écartent en base. */
const SILENT_WORDS = new Set(
  [
    // les mots vides de `search_content` (`v_stop`)
    "les a cet cette ca cela ceci celui celle celles ceux ils elles leurs donc or ni car quoi dont si tres comme aussi alors quel quelle quels quelles",
    // les interrogatifs
    "comment combien pourquoi quand",
    // les mots de formulation, et « aujourd'hui », que la recherche coupe en deux
    "dire dis dites trouver trouve cherche chercher recherche rechercher veux veut voudrais voudrait vouloir peux peut pouvez pourrais pourrait pouvoir",
    "sais savoir faut besoin faire voir montre montrer donne donner tout tous toute toutes sans chez aujourd hui",
  ].flatMap((line) => line.split(" ")),
)

/**
 * Les mots de `asked.text`, tels qu'écrits et dans leur ordre, qu'aucun des nœuds `nodeIds` ne porte dans son titre, son résumé ou
 * ses blocs publiés : mêmes racines que `search_content`. `prefix` : le dernier mot vaut aussi comme début de mot.
 */
export async function absentWords(db: PlatformDb, identity: Identity, asked: { text: string; prefix: boolean }, nodeIds: string[]): Promise<string[]> {
  const words = new Map<string, string>()
  for (const word of asked.text.split(/[^\p{L}\p{M}\p{N}]+/u)) {
    const norm = normalizeTitle(word)
    if (norm !== "" && !SILENT_WORDS.has(norm) && !words.has(norm)) words.set(norm, word)
  }
  if (nodeIds.length === 0 || words.size === 0) return []
  const org = identity.org.id
  const rows = await inTransaction(db, "find: absent words", (sql) => sql<{ word: string }[]>`
    with asked as (
      select w.word, w.i, platform.norm_words(w.word) as norm from unnest(${[...words.values()]}::text[]) with ordinality as w(word, i)
    ), terms as materialized (
      select a.word, a.i, r.root || case when ${asked.prefix}::boolean and a.i = ${words.size} then to_tsquery('simple'::regconfig, quote_literal(a.norm) || ':*') else ''::tsquery end as q
        from asked a cross join lateral plainto_tsquery('platform.fr'::regconfig, a.norm) as r(root)
       where a.norm <> '' and numnode(r.root) > 0
    ), served as materialized (
      select n.search_tsv from platform.nodes n where n.org_id = ${org} and n.id = any(${nodeIds})
      union all
      select b.search_tsv from platform.blocks b where b.org_id = ${org} and b.node_id = any(${nodeIds}) and b.state = 'published'
    )
    select t.word from terms t
     where not exists (select 1 from served s where s.search_tsv @@ t.q)
     order by t.i`)
  return rows.map((row) => row.word)
}
