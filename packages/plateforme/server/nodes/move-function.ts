// `node.move` (E11-S18, AC-5 ; P12 amendée par HN-E11S18-5) : le déplacement de l'écran (« Déplacer… », E03-S07)
// derrière `call`, par `moveNode`, sans rien de plus : la gestion du nœud et l'écriture sous la destination exigées, les
// sous-pages qui suivent, l'ancien chemin gardé en alias par la base, chaque refus de l'AC9 d'E03-S07. Sans elle, un
// assistant qui veut ranger ou renommer une page la recrée puis met l'ancienne à la corbeille : son historique, ses
// liens entrants et ses anciens chemins se perdent. Le nœud se désigne aussi par son identifiant stable (`id`), résolu en
// son chemin courant par `findNodeById` : un hôte qui garde ses pages par identifiant les range ou les publie ainsi.
// `space: "destination"` (décidé par JB le 17/12/2026) : le contenu prend l'espace de son nouveau parent, aux règles du
// transfert ; sans lui, il garde le sien, et la réponse dit quand un contenu Privé reste privé sous un dossier partagé.
import { moveNodeArgsSchema, NODE_ID_EXAMPLE } from "../../schemas"
import { defineFunction } from "../catalog/define"
import { findNodeById } from "./lookup"
import { moveNode } from "./move"

export const nodeMove = defineFunction({
  name: "node.move",
  connector: "node",
  class: "write",
  origin: "paquet",
  description:
    `Moves or renames a page, procedure, table or folder to a new path, with every page under it, as Move does on the screen: use it to reorganize the tree, put a page in a folder, rename a path or choose the path a new title gave. The old paths still lead to it (links, bookmarks). Never recreate a page and trash the old one: move it. Needs the manage level on the node and the write level under the new parent. The node is given by its path, or by its stable id (as read, find and write return it) instead. A content keeps its space unless you pass space: "destination" (it then joins the team or everyone of its new folder): say who will see it and ask first. In French: déplacer ou renommer une page ou un dossier, ranger dans un dossier, réorganiser.`,
  schema: moveNodeArgsSchema,
  examples: [
    { path: "ventes/relance_devis", new_path: "ventes/procedures/relance_devis" },
    { id: NODE_ID_EXAMPLE, new_path: "ventes/procedures/relance_devis" },
    { path: "private/lea/offre_salon", new_path: "ventes/offre_salon", space: "destination" },
  ],
  refusals: [
    "Unknown path: not a node you can read.",
    "Both path and id, or neither; an unknown id, or one of a content in the trash (the refusal says so).",
    "The root, a personal space, a Contexte or the folder of a team: they stay in place; move the pages inside instead.",
    "A new path under the node itself, or whose parent does not exist (the refusal names the closest existing page).",
    "A parent reached by an old path: the refusal gives the path to use.",
    "Moving is reserved to those who manage the node, and needs the write level under the new parent: the refusal says whom to ask.",
    "A node kept in another person's private space leaves it only by that person, and moves inside it only if you manage both its folder and the new one (forbidden); placed outside that space, it moves by the rights of its folder.",
    'space "destination": the private space of another person, a space you do not write in, or a content under it of the same space you do not manage.',
    "A new path already taken: the node goes to the first free path after it, e.g. ventes/relance_devis_2.",
    "The node changed meanwhile: read it again, then retry.",
  ],
  run: async (context, args) => {
    const path = args.id === undefined ? args.path : (await findNodeById(context.db, context.identity, args.id)).node.path
    const moved = await moveNode(context.db, context.identity, { path, new_path: args.new_path, space: args.space }, { describeAccess: true })
    // Qui gagne, perd ou change d'accès (décidé par Alexis le 14/12/2026), en champ quand le déplacement le change.
    const access = moved.access && moved.access.gained.length + moved.access.lost.length + moved.access.changed.length > 0 ? { access: moved.access } : {}
    // L'espace d'arrivée, et le passage fait avec les descendants qui ont suivi (décidé par JB le 17/12/2026).
    const space = moved.space.changed ? { space: moved.space.space, space_changed: true, followed: moved.space.followed } : { space: moved.space.space }
    return { text: moved.text, data: { path: moved.target, moves: moved.moves, ...space, ...access }, teamId: moved.teamId }
  },
})
