// Ressource `nodes` de l'API du paquet (E03-S03, AC37, H03) : `POST` écrit le brouillon d'une page, ou
// la publie avec `publish: true`, pour l'éditeur de l'écran (E05-S02). Adaptateur mince : validation
// (`writeNodeBodySchema`), droits et écritures sont dans `server/nodes/write.ts`, le même service que
// l'outil `write` (parité, `mcp-patterns.md § 1`). Sans lui, l'éditeur n'a pas de porte d'écriture.
// `POST nodes/move` (E03-S07, AC14, P12) déplace un nœud par `moveNode` : aucun des six outils ne
// déplace, et sans elle le niveau gestion ne réorganise pas son arbre depuis l'écran (E05-S02).
// `GET nodes?path=` (E05-S09, AC-a4) rend la tête d'un nœud (titre, révision, brouillon ouvert) :
// « Renommer », dans le rail, écrit sur la révision et le tampon qu'il vient de lire, comme l'éditeur.
// Gestes du rail et du panneau « Partager » (E05-S10, partie e) : `GET nodes/links` (« Contenus liés »,
// AC-b6), `GET nodes/impact` (aperçu d'un déplacement, AC-b7), `POST nodes/position` (ordre des frères,
// AC-b9), `POST nodes/duplicate` (AC-b10), `POST nodes/access` (accès général, AC-b13) ; aucun outil MCP
// ne les porte (liste figée, ADR-002). `GET nodes/export?path=` (E10-S01, AC-a5) : le `.md` d'un nœud publié.
// `GET nodes/tree` (E11-S20, AC-1) : l'arbre visible, celui que le layout de l'hôte passe au rail, que le rail relit
// seul à la navigation client, où Next ne rejoue pas le layout ; chaque nœud y porte le niveau de la personne, et
// `?root=<chemin>` (un sous-arbre) et `?include=rules,file,links` (les parties à la demande) servent un hôte qui lit
// par l'API ; `?include=teams`, les équipes de l'organisation et de la personne, que le rail relit avec son arbre.
// `GET nodes/revision?path=` (retour RET-008) : la seule révision, que l'écran d'une page ouverte relit toutes
// les 30 secondes pour voir ce qu'un assistant y a écrit.
// `GET nodes/history`, `GET nodes/history/diff` et `POST nodes/restore` : l'historique des versions (`node-history.ts`).
// `GET nodes/view?path=|id=` : la page entière d'un nœud (`NodeView` de `loadNode`, que l'hôte de référence lit en
// processus), pour un hôte dont les écrans lisent par l'API. Sans elle, le corps d'une page ne se lit par aucune route.
// `GET nodes/describe?ids=` : la lecture en lot par identifiants (100 au plus), l'état de `node.describe` et, d'un nœud lu,
// ce qu'un écran en montre en carte (`describeNodesForScreen`).
// `GET nodes/rules/impact` et `PATCH nodes/rules` : le « pour qui » de plusieurs nœuds d'un seul tenant, son aperçu sans
// rien écrire et son écriture tout ou rien (`rule-sets-impact.ts`, `rule-sets.ts`), pour « Aligner » et « Annuler ».
// Les lectures d'un nœud (`nodes`, `view`, `links`, `export`, `revision`) le prennent par son chemin ou par son
// identifiant stable (`nodeAddress`) ; un identifiant inconnu ou illisible est refusé comme un chemin inconnu (H68).
// `GET nodes/cited-by?path=|id=&continue_from=` : la suite des pages qui citent un nœud comme source, tranche par tranche
// (`nodeCitedBy`), par la lecture de `citation.cited_by`.
// `POST nodes/favorite` : garder un contenu dans ses favoris, ou l'en retirer ; privé, sans ligne de journal.
// `GET nodes/space` et `POST nodes/space` : « Changer d'espace » (décidé par JB le 17/12/2026), son aperçu et le passage,
// aux règles du transfert (`space-change.ts`).
// `GET nodes/team` et `POST nodes/team` : « Transformer en équipe » (#445), l'aperçu de qui gagne ou perd l'accès et le
// geste, le service de `team.from_folder` (`team-from-folder.ts`).
import { generalAccessSchema, moveNodeSchema, nodePathBodySchema, nodeRulesBodySchema, nodeSpaceSchema, placeNodeSchema, teamFromFolderSchema, writeNodeBodySchema } from "../schemas"
import type { NodeHead } from "../schemas/search"
import { setGeneralAccess } from "../server/general-access"
import { setNodeFavorite } from "../server/node-favorites"
import { duplicateNode } from "../server/nodes/duplicate"
import { exportNode } from "../server/nodes/export"
import { nodeCitedBy } from "../server/nodes/cited-by"
import { moveImpact } from "../server/nodes/move-impact"
import { describeNodesForScreen } from "../server/nodes/node-descriptions"
import { moveNode } from "../server/nodes/move"
import { nodeLinks } from "../server/nodes/node-links"
import { placeNode } from "../server/nodes/order"
import { nodeRevision } from "../server/nodes/revision"
import { nodeAddress } from "../server/nodes/lookup"
import { loadNode } from "../server/nodes/read"
import { changeSpace, spaceChangeImpact } from "../server/nodes/space-change"
import { visibleTree } from "../server/nodes/tree"
import { writeNode } from "../server/nodes/write"
import { setNodesRules } from "../server/rule-sets"
import { nodeRulesImpact } from "../server/rule-sets-impact"
import { folderTeamImpact, teamFromFolder } from "../server/team-from-folder"
import type { ResourceRoutes } from "./handler"
import { historyReadRoutes, restoreRoute } from "./node-history"

/** Les paramètres de l'adresse d'un `GET`, que le service valide par son schéma. */
function queryOf(request: Request): Record<string, string> {
  return Object.fromEntries(new URL(request.url).searchParams)
}

/** La demande de `GET nodes/team` : `organisation_reads` écrit `true` ou `false` y redevient un booléen, toute autre valeur est refusée par le schéma. */
function folderTeamQuery(request: Request): unknown {
  const { organisation_reads: reads, ...query } = queryOf(request)
  return reads === undefined ? query : { ...query, organisation_reads: reads === "true" || (reads === "false" ? false : reads) }
}

/** La cible du journal d'un corps qui nomme un nœud par `path` : celle de la requête validée, sinon `null`. */
function pathTarget({ body }: { body: unknown }): string | null {
  const parsed = nodePathBodySchema.safeParse(body)
  return parsed.success ? parsed.data.path : null
}

export const nodesRoutes: ResourceRoutes = {
  GET: [
    {
      params: 0,
      // Le service de la page d'un nœud décide : un nœud invisible est inconnu, le brouillon ne se lit qu'au niveau écriture.
      async handle({ db, identity, request }) {
        const view = await loadNode(db, identity, nodeAddress(queryOf(request)))
        const head: NodeHead = {
          path: view.path,
          title: view.title,
          revision: view.revision,
          draft: view.draft ? { title: view.draft.title, stamp: view.draft.draftStamp } : null,
        }
        return { status: 200, data: head }
      },
    },
    {
      // La page entière, telle que `loadNode` la rend à l'écran de l'hôte de référence. Une lecture : aucune ligne de journal.
      params: 1,
      fixed: { 0: "view" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await loadNode(db, identity, nodeAddress(queryOf(request))) }
      },
    },
    {
      params: 1,
      fixed: { 0: "links" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await nodeLinks(db, identity, queryOf(request)) }
      },
    },
    {
      // La suite de « Cité comme source par » ; le service valide la demande. Une lecture : aucune ligne de journal.
      params: 1,
      fixed: { 0: "cited-by" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await nodeCitedBy(db, identity, queryOf(request)) }
      },
    },
    {
      params: 1,
      fixed: { 0: "impact" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await moveImpact(db, identity, queryOf(request)) }
      },
    },
    {
      // L'aperçu de « Changer d'espace » ; `?path=&space=` : le service les valide. Une lecture : aucune ligne de journal.
      params: 1,
      fixed: { 0: "space" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await spaceChangeImpact(db, identity, queryOf(request)) }
      },
    },
    {
      // L'aperçu de « Transformer en équipe » ; `?folder=&name=&organisation_reads=`. Une lecture : aucune ligne de journal.
      params: 1,
      fixed: { 0: "team" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await folderTeamImpact(db, identity, folderTeamQuery(request)) }
      },
    },
    {
      // E10-S01 (AC-a5) : « Télécharger en .md » ; le service exige la lecture avant de lire les blocs. Une lecture :
      // aucune ligne de journal (HN-E10S01-18).
      params: 1,
      fixed: { 0: "export" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await exportNode(db, identity, queryOf(request)) }
      },
    },
    {
      // La lecture en lot par identifiants ; `?ids=` : le service le valide. Une lecture : aucune ligne de journal.
      params: 1,
      fixed: { 0: "describe" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await describeNodesForScreen(db, identity, queryOf(request)) }
      },
    },
    {
      // E11-S20 (AC-1) : le service du layout (`visibleTree`), qui filtre par niveau et borne à 5 000 nœuds (`truncated`).
      // `?root=` et `?include=rules,file,links,teams` : le service les valide. Une lecture : aucune ligne de journal.
      params: 1,
      fixed: { 0: "tree" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await visibleTree(db, identity, queryOf(request)) }
      },
    },
    {
      // L'aperçu d'un « pour qui » en lot ; `?path=|id=`, `rules` (JSON) et `align` : le service les valide. Aucune ligne de journal.
      params: 2,
      fixed: { 0: "rules", 1: "impact" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await nodeRulesImpact(db, identity, queryOf(request)) }
      },
    },
    ...historyReadRoutes,
    {
      // Retour RET-008 : la révision seule, relue toutes les 30 secondes par une page ouverte. Une lecture : aucune ligne de journal.
      params: 1,
      fixed: { 0: "revision" },
      async handle({ db, identity, request }) {
        return { status: 200, data: await nodeRevision(db, identity, queryOf(request)) }
      },
    },
  ],
  POST: [
    {
      params: 0,
      target: ({ body }) => {
        const parsed = writeNodeBodySchema.safeParse(body)
        // Une écriture par `id` n'a pas de chemin avant le service : sa cible au journal est celle du résultat.
        return parsed.success ? (parsed.data.path ?? null) : null
      },
      async handle({ db, identity, body }) {
        const output = await writeNode(db, identity, body, { kind: "human" })
        // Les champs de `write` seuls (AC37) : le texte servi au modèle n'a pas de lecteur à l'écran.
        return { status: 200, data: output.data, journal: { target: output.target, teamId: output.teamId } }
      },
    },
    {
      params: 1,
      fixed: { 0: "move" },
      // Refus : le chemin demandé du nœud ; déplacement fait : son nouveau chemin, rendu par le service (H07).
      target: ({ body }) => {
        const parsed = moveNodeSchema.safeParse(body)
        return parsed.success ? parsed.data.path : null
      },
      async handle({ db, identity, body }) {
        // `path` : le chemin où le nœud est arrivé, le premier libre quand le demandé était pris (fiche D125) ; `space` : son
        // espace, et s'il a pris celui de sa destination (`space: "destination"`).
        const { moves, target, teamId, space } = await moveNode(db, identity, body)
        return { status: 200, data: { path: target, moves, space }, journal: { target, teamId } }
      },
    },
    {
      params: 1,
      fixed: { 0: "position" },
      target: ({ body }) => {
        const parsed = placeNodeSchema.safeParse(body)
        return parsed.success ? parsed.data.path : null
      },
      async handle({ db, identity, body }) {
        const { data, target, teamId } = await placeNode(db, identity, body)
        return { status: 200, data, journal: { target, teamId } }
      },
    },
    {
      params: 1,
      fixed: { 0: "space" },
      target: ({ body }) => {
        const parsed = nodeSpaceSchema.safeParse(body)
        return parsed.success ? parsed.data.path : null
      },
      async handle({ db, identity, body }) {
        const { path, changed, teamId } = await changeSpace(db, identity, body)
        return { status: 200, data: { path, changed }, journal: { target: path, teamId } }
      },
    },
    {
      params: 1,
      fixed: { 0: "team" },
      target: ({ body }) => {
        const parsed = teamFromFolderSchema.safeParse(body)
        return parsed.success ? parsed.data.folder : null
      },
      async handle({ db, identity, body }) {
        const { data, target, teamId } = await teamFromFolder(db, identity, body)
        return { status: 201, data: { team: data }, journal: { target, teamId } }
      },
    },
    {
      params: 1,
      fixed: { 0: "duplicate" },
      target: pathTarget,
      async handle({ db, identity, body }) {
        const { data, target, teamId } = await duplicateNode(db, identity, body)
        return { status: 201, data, journal: { target, teamId } }
      },
    },
    {
      params: 1,
      fixed: { 0: "access" },
      target: ({ body }) => {
        const parsed = generalAccessSchema.safeParse(body)
        return parsed.success ? parsed.data.path : null
      },
      async handle({ db, identity, body }) {
        const { data, target, teamId } = await setGeneralAccess(db, identity, body)
        return { status: 200, data, journal: { target, teamId } }
      },
    },
    {
      // Les favoris ne se voient que de la personne : le journal, lu par qui administre, ne les dit pas.
      params: 1,
      fixed: { 0: "favorite" },
      journaled: false,
      async handle({ db, identity, body }) {
        return { status: 200, data: await setNodeFavorite(db, identity, body) }
      },
    },
    restoreRoute,
  ],
  PATCH: {
    // Une ligne de journal pour le lot : la cible, le premier nœud ; les arguments, chaque nœud écrit et ses règles.
    params: 1,
    fixed: { 0: "rules" },
    target: ({ body }) => {
      const parsed = nodeRulesBodySchema.safeParse(body)
      return parsed.success ? (parsed.data.nodes[0].path ?? null) : null
    },
    async handle({ db, identity, body }) {
      const { data, target, teamId } = await setNodesRules(db, identity, body)
      return { status: 200, data, journal: { target, teamId, args: { nodes: data.nodes.map(({ id, path, rules }) => ({ id, path, rules })) } } }
    },
  },
}
