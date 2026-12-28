// Le dossier d'une équipe : le nœud que désigne `teams.root_node_id` (`noeuds-et-arbre.md`), jamais l'adresse déduite de son
// slug. Son chemin se lit sur ce nœud ; un contenu est dans une équipe quand son chemin est sous celui de ce dossier.
import type { Tx } from "./sql"

/** Le chemin du dossier d'une équipe de l'organisation ; `null` pour une équipe inconnue. */
export async function teamFolderPath(sql: Tx, orgId: string, teamId: string): Promise<string | null> {
  const [folder] = await sql<{ path: string }[]>`
    select f.path from platform.teams t join platform.nodes f on f.id = t.root_node_id
     where t.org_id = ${orgId} and t.id = ${teamId}`
  return folder?.path ?? null
}

/** Le chemin du Contexte d'une équipe, sous son dossier (`is_context_path`). */
export function teamContextPath(team: { folder: string }): string {
  return `${team.folder}/contexte`
}

/** Le dossier d'équipe le plus proche qui contient `path`, ou qu'il est ; `null` hors de tous. */
export function closestFolder(folders: Iterable<string>, path: string): string | null {
  let closest: string | null = null
  for (const folder of folders) {
    if ((path === folder || path.startsWith(`${folder}/`)) && folder.length > (closest?.length ?? -1)) closest = folder
  }
  return closest
}
