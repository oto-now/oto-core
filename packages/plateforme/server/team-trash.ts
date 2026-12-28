// Les pages d'une équipe à la corbeille, quand l'équipe est supprimée (1.4.13) : celles dont elle est propriétaire
// et celles rangées sous son dossier, avec leurs sous-pages (une sous-page entre à la corbeille avec sa page). Elles ne
// bloquent pas la suppression : elles sont effacées dans sa transaction, avant l'équipe, en une instruction (la clé
// du parent est contrôlée à la fin de l'instruction ; blocs, versions, liens, alias, règles et liens publics partent
// en cascade), les lignes `files` de ces pages rendues pour que leurs objets partent après le `commit`, comme à la
// purge de la corbeille (`nodes/trash.ts`). Une page Privée partie avec un dossier de l'équipe n'est pas à elle : elle
// passe dans l'espace personnel de sa propriétaire, toujours à la corbeille et à la même date, et y garde ses 30 jours.
// Sans lui, une équipe dont les pages dorment à la corbeille ne se supprimait pas, et rien ne disait pourquoi.
import type { Identity } from "./identity"
import type { Tx } from "./sql"

type TeamRef = { id: string; folder: string }

/**
 * Le nombre de pages à la corbeille que la suppression de l'équipe efface, sous-pages comprises : ce que la confirmation
 * annonce. Les pages Privées de personnes n'en sont pas (`erase_team_trash` les garde).
 */
export async function trashedNodesCount(sql: Tx, identity: Identity, team: TeamRef): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    with roots as (
      select path from platform.nodes
       where org_id = ${identity.org.id} and deleted_at is not null
         and (owner_team_id = ${team.id} or starts_with(path, ${`${team.folder}/`}))
    )
    select count(*)::int as count from platform.nodes n
     where n.org_id = ${identity.org.id} and n.deleted_at is not null and n.owner_kind <> 'user'
       and exists (select 1 from roots r where n.path = r.path or starts_with(n.path, r.path || '/'))`
  return row?.count ?? 0
}

/**
 * Efface les pages de l'équipe à la corbeille, sous-pages comprises, et rend les identifiants de leurs fichiers ; une
 * page Privée passe à la corbeille de sa propriétaire, sans que rien le dise à l'administrateur. Par la fonction
 * `security definer` `erase_team_trash` (`20261021140000`, `20261225084500`), comme la purge de la corbeille : ce qu'elle efface ne
 * dépend pas de ce que l'appelant lit (la base cache un fichier à qui ne lit pas son nœud). Elle exige l'administrateur,
 * comme `deleteTeam`, et lit le dossier de l'équipe dans l'organisation.
 */
export async function eraseTrashedNodes(sql: Tx, identity: Identity, team: TeamRef): Promise<string[]> {
  const [erased] = await sql<{ files: string[] }[]>`
    select platform.erase_team_trash(${identity.org.id}, ${team.id})::text[] as files`
  return erased.files
}
