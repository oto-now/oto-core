// Ressource `search` de l'API du paquet (E05-S09, AC-a7) : `GET /api/platform/search?q=` sert à la
// palette du rail (⌘K) les nœuds que la personne lit, trouvés dans leur titre, leur résumé ou leur
// contenu publié, par le service de l'outil `find` (même recherche, architecture § 5 : « MCP,
// écrans »). Adaptateur mince : la recherche et le filtre de niveau sont dans `server/find.ts` ; sans
// catalogue passé, aucune fonction n'est cherchée. Sans elle, la palette ne cherche que les titres
// que le rail montre. Pour un hôte dont les écrans lisent par l'API (la palette, « @ ») : un genre (`kind`, le `type` de
// `find`), un sous-arbre (`root`, filtré sur les nœuds trouvés, qu'elle lit déjà) et le nombre de nœuds (`limit`).
import { isRecord } from "../schemas/tables"
import { recentQuerySchema, searchQuerySchema, type SearchMatch, type SearchResults } from "../schemas/search"
import { recentDocuments } from "../server/context/blocks/recent"
import { invalidInput } from "../server/errors"
import { find } from "../server/find"
import { absentWords } from "../server/find-absent-words"
import { inSubtree, readableSubtree, type Subtree } from "../server/nodes/subtree"
import type { ResourceRoutes, Route } from "./handler"

/** Le premier extrait d'un nœud trouvé, là où la requête est (titre, résumé ou bloc). */
function extrait(places: unknown): string | null {
  const premier = Array.isArray(places) ? places[0] : undefined
  return isRecord(premier) && typeof premier.snippet === "string" && premier.snippet !== "" ? premier.snippet : null
}

/** Les nœuds d'une liste de `find` (`matches`, en détail ; `others`, les suivants, sans extrait), lus champ par champ. */
function correspondances(lus: unknown): SearchMatch[] {
  return (Array.isArray(lus) ? lus : []).flatMap((match) =>
    isRecord(match) && typeof match.id === "string" && typeof match.path === "string" && typeof match.kind === "string" && typeof match.title === "string"
      ? [{ id: match.id, path: match.path, kind: match.kind, title: match.title, snippet: extrait(match.places) }]
      : [],
  )
}

/**
 * Les nœuds rendus et ce qui reste : les nœuds en détail de `find`, puis ses suivants, ceux du sous-arbre, `limit` au
 * plus. `more` : sans sous-arbre, les nœuds trouvés au-delà de ceux rendus (`more_nodes` compte ceux qui suivent les
 * nœuds en détail) ; avec un sous-arbre, ceux du sous-arbre parmi les nœuds lus, au-delà de ceux rendus.
 * `trouves` : ceux du sous-arbre, avant `limit`.
 */
function resultats(data: Record<string, unknown> | undefined, subtree: Subtree, limit: number): SearchResults & { trouves: SearchMatch[] } {
  const detail = correspondances(data?.matches)
  const trouves = [...detail, ...correspondances(data?.others)].filter((match) => inSubtree(subtree, match.path))
  const matches = trouves.slice(0, limit)
  const total = subtree === null ? detail.length + (typeof data?.more_nodes === "number" ? data.more_nodes : 0) : trouves.length
  return { trouves, matches, more: Math.max(0, total - matches.length) }
}

const searchRoute: Route = {
  params: 0,
  async handle({ db, identity, request }) {
    const parsed = searchQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!parsed.success) throw invalidInput(parsed.error)
    const { q, kind, root, limit } = parsed.data
    // Une racine que la personne ne lit pas est refusée avant toute recherche, comme un chemin inconnu (H68).
    const subtree = await readableSubtree(db, identity, root)
    const output = await find(db, identity, { query: q, type: kind }, { functions: [], activeConnectors: new Set<string>() })
    const { trouves, ...data } = resultats(output.data, subtree, limit)
    // Avec une racine, un mot se juge sur les seuls nœuds de son sous-arbre, que `find` ne connaît pas.
    const absent = subtree === null ? output.data?.absent_words : await absentWords(db, identity, { text: q, prefix: true }, trouves.map((match) => match.id))
    return { status: 200, data: { ...data, ...(Array.isArray(absent) && absent.length > 0 ? { absent } : {}) } }
  },
}

/**
 * `GET /api/platform/search/recent` (E11-S15, AC-b4) : ce que la liste de « @ » montre avant toute frappe, les contenus
 * récents de la personne, lus par le service du bloc « Recent content » de `context` (`recentDocuments`, qui ne garde que
 * ce qu'elle lit), à la forme d'un nœud trouvé, sans extrait. `exclude` : la page qu'on édite, qui ne se cite pas
 * elle-même (19 récents au plus alors).
 */
const recentRoute: Route = {
  params: 1,
  fixed: { 0: "recent" },
  async handle({ db, identity, request }) {
    const parsed = recentQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!parsed.success) throw invalidInput(parsed.error)
    const documents = await recentDocuments(db, identity)
    const matches: SearchMatch[] = documents.flatMap(({ id, path, kind, title }) => (path === parsed.data.exclude ? [] : [{ id, path, kind, title, snippet: null }]))
    return { status: 200, data: { matches } }
  },
}

export const searchRoutes: ResourceRoutes = { GET: [searchRoute, recentRoute] }
