// Le réglage de l'instance qui ouvre « un dossier devient une équipe sur place » (#445), éteint par défaut, à part de
// `team-from-folder.ts` : le catalogue le lit aussi. Un retour au paquet d'avant ce geste calculerait mal les droits
// d'une équipe née d'un dossier profond : l'hôte ne l'ouvre qu'une fois sa version déclarée stable.
import { isOrgAdmin } from "./access"
import { PlatformError } from "./errors"
import type { Identity } from "./identity"

export const TEAM_FROM_FOLDER_ENV = "PLATFORM_TEAM_FROM_FOLDER"

/** « 1 » seul l'ouvre ; absente, vide ou toute autre valeur : fermé. */
export function teamFromFolderOpen(env: Record<string, string | undefined> = process.env): boolean {
  return env[TEAM_FROM_FOLDER_ENV]?.trim() === "1"
}

/** Refuse l'aperçu comme le geste, quelle que soit la porte, tant que l'instance ne l'a pas ouvert. */
export function requireTeamFromFolderOpen(): void {
  if (!teamFromFolderOpen()) throw new PlatformError("forbidden", "Turning a folder into a team is not open on this instance yet. Create a team instead (team.create).", { reason: "not_open" })
}

/** L'écran propose le geste : ouvert sur l'instance, à qui administre l'organisation. */
export function offersTeamFromFolder(identity: Identity): boolean {
  return teamFromFolderOpen() && isOrgAdmin(identity)
}
