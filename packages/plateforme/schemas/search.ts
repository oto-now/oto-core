// Les lectures du rail (E05-S09, partie a) : la recherche de la palette (⌘K, AC-a7), dans les titres et
// le contenu par le service de `find`, et la tête d'un nœud que « Renommer » lit avant d'écrire
// (AC-a4). Un schéma pour l'écran, qui borne ce qu'il envoie, et pour l'API, qui le valide.
import * as z from "zod/v4"
import { nodePathSchema } from "./nodes"

/** Une recherche de la palette tient sur une ligne : 200 caractères au plus, comme un titre. */
export const SEARCH_QUERY_MAX = 200

/** Les genres que la recherche filtre (`kind`), ceux de `type` de `find` : `page` garde aussi les Contextes (N12). */
export const SEARCH_KINDS = ["page", "procedure", "table"] as const

/** Nœuds rendus par défaut : les trois que `find` sert en détail, avec leur extrait. */
export const SEARCH_LIMIT_DEFAULT = 3

/** Nœuds demandés au plus (`limit`), comme une page de l'accueil ; `find` en sert treize au plus, trois en détail puis dix. */
export const SEARCH_LIMIT_MAX = 20

/**
 * `GET /api/platform/search?q=` : les mots cherchés, espaces retirés. Pour un hôte dont les écrans lisent par l'API :
 * `kind`, un genre ; `root`, le sous-arbre d'un nœud (lui compris), filtré sur les nœuds trouvés ; `limit`, les nœuds
 * rendus, `SEARCH_LIMIT_MAX` au plus.
 */
export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(SEARCH_QUERY_MAX),
  kind: z.enum(SEARCH_KINDS).optional(),
  root: nodePathSchema.optional(),
  limit: z.coerce.number().int().min(1).max(SEARCH_LIMIT_MAX).default(SEARCH_LIMIT_DEFAULT),
})

/** `GET /api/platform/search/recent?exclude=` (E11-S15, AC-b4) : la page qu'on édite, que la liste de « @ » ne propose pas. */
export const recentQuerySchema = z.object({ exclude: nodePathSchema.optional() })

/** Un nœud trouvé, tel que l'écran le montre : son identifiant stable, son chemin, son genre, son titre, un extrait. */
export type SearchMatch = { id: string; path: string; kind: string; title: string; snippet: string | null }

/**
 * La réponse de `GET /api/platform/search` : les nœuds rendus, combien d'autres (`more`), et, seulement quand il y en a, les
 * mots cherchés qu'aucun nœud trouvé (rendu, ou coupé par `limit`) ne porte (`absent`).
 */
export type SearchResults = { matches: SearchMatch[]; more: number; absent?: string[] }

/** La tête d'un nœud : sa révision publiée, son titre, le brouillon ouvert (titre, tampon) quand on l'écrit. */
export type NodeHead = {
  path: string
  title: string
  revision: number
  draft: { title: string | null; stamp: string } | null
}

/** `GET /api/platform/nodes/revision?path=|id=` : la révision publiée d'un nœud, seule (retour RET-008). */
export type NodeRevision = { path: string; revision: number }
