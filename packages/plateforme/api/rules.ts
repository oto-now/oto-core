// Ressource `rules` de l'API du paquet (E05-S03, AC17) : poser ou remplacer une règle sur un nœud,
// la retirer. Adaptateur mince : la validation, les droits et l'écriture sont dans `server/rules.ts`.
// `GET rules?path=|id=` (1.4.12) : le panneau d'un nœud, ses règles et le niveau des membres de son équipe, que lit
// « Les personnes de … » pour le dossier d'une équipe ; lecture sans journal (D138). `&subjects` y ajoute les équipes et les
// membres qu'on peut ajouter, que lit « Droits de Tout le monde… » du rail sur la racine. Le nœud par son chemin ou par son
// identifiant stable, exactement l'un des deux : par l'identifiant, son chemin courant (`findNodeById`, qui refuse un
// identifiant inconnu ou illisible comme un chemin inconnu, H68) ; un chemin mal formé reste refusé comme inconnu (AC16).
import { pathOrIdIssue, setNodeRuleSchema } from "../schemas"
import { PlatformError } from "../server/errors"
import { findNodeById } from "../server/nodes/lookup"
import { listNodeRules, removeRule, setNodeRule } from "../server/rules"
import type { ResourceRoutes } from "./handler"
import { idOrNull } from "./ids"

export const rulesRoutes: ResourceRoutes = {
  GET: {
    params: 0,
    async handle({ db, identity, request }) {
      const params = new URL(request.url).searchParams
      const [path, id] = [params.get("path") ?? undefined, params.get("id") ?? undefined]
      const issue = pathOrIdIssue({ path, id })
      if (issue !== null) throw new PlatformError("invalid_arguments", issue)
      const target = id !== undefined ? (await findNodeById(db, identity, id)).node.path : (path ?? "")
      return { status: 200, data: await listNodeRules(db, identity, target, { people: true, subjects: params.has("subjects") }) }
    },
  },
  POST: {
    params: 0,
    target: ({ body }) => {
      const parsed = setNodeRuleSchema.safeParse(body)
      return parsed.success ? parsed.data.path : null
    },
    async handle({ db, identity, body }) {
      const { data, target, teamId } = await setNodeRule(db, identity, body)
      return { status: data.created ? 201 : 200, data: { rule: data }, journal: { target, teamId } }
    },
  },
  DELETE: {
    params: 1,
    target: ({ params }) => idOrNull(params[0]),
    async handle({ db, identity, params }) {
      const { data, target, teamId } = await removeRule(db, identity, params[0])
      return { status: 200, data: { rule: data }, journal: { target, teamId } }
    },
  },
}
