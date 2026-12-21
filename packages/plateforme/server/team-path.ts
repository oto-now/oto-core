// Le chemin d'une équipe neuve (E05-S03 AC11, P39) : son dossier `<slug>` et son Contexte `<slug>/contexte`, que le
// déclencheur `teams_tree_sync` crée à l'insertion de l'équipe, refusés avant toute écriture quand l'arbre les tient
// déjà (`path_taken`). Lu dans la transaction de `createTeam`, sous la session de l'appelant.
import { ACCESS_LEVELS, nodeLevel } from "./access"
import type { PlatformDb } from "./db"
import { PlatformError } from "./errors"
import type { Identity } from "./identity"
import type { Tx } from "./sql"

/** Le refus `path_taken` de la création d'une équipe : `message` dit ce qui tient le chemin. */
export function pathTaken(message: string): PlatformError {
  return new PlatformError("conflict", `${message}: choose another name for the team.`, { reason: "path_taken" })
}

/**
 * Le dossier et le Contexte d'une équipe neuve ne vont ni où est déjà un nœud, corbeille comprise, ni à l'ancien chemin
 * d'un nœud déplacé ou renommé depuis, que `nodes_aliases_sync` refuse (`node_aliases`) : une équipe ne reprend pas
 * l'ancien chemin d'un autre nœud. Les deux tables se lisent en entier dans l'organisation (`nodes_select_level`) ; la
 * page d'un ancien chemin se nomme par son chemin d'aujourd'hui seulement quand l'appelant la lit (H68).
 */
export async function checkTeamPath(db: PlatformDb, sql: Tx, identity: Identity, slug: string): Promise<void> {
  const org = identity.org.id
  const [live] = await sql<{ id: string }[]>`select id from platform.nodes where org_id = ${org} and path = ${slug}`
  if (live) throw pathTaken(`A page is already at ${slug}`)
  const [moved] = await sql<{ old_path: string; node_id: string; path: string }[]>`
    select a.old_path, a.node_id, n.path from platform.node_aliases a join platform.nodes n on n.id = a.node_id
     where a.org_id = ${org} and a.old_path in ${sql([slug, `${slug}/contexte`])}
     order by a.old_path limit 1`
  if (!moved) return
  const readable = (await nodeLevel(db, identity, moved.node_id)) >= ACCESS_LEVELS.read
  throw pathTaken(readable ? `${moved.old_path} is the former path of the page now at ${moved.path}` : `${moved.old_path} is the former path of a page`)
}
