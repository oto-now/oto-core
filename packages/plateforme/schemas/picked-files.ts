// Les fichiers qu'une personne choisit dans le sélecteur d'un tiers (`connecteurs-et-comptes.md` § Fichiers choisis par la
// personne) : les saisies de sa page et de `connector-files`, et ce qu'elles rendent. À part de `connectors.ts`, qui a
// atteint sa taille.
import * as z from "zod/v4"
import { connectorNameSchema } from "./connectors"

/** La page du choix des fichiers d'un connecteur (`filePickerStep`). */
export const filePickerStepSchema = z.object({ connector: connectorNameSchema }).strict()

/** Au plus, les fichiers d'un même contrôle : chacun est une requête au tiers. */
export const PICKED_FILES_MAX = 50

/** L'identifiant d'un fichier chez le tiers, tel que le navigateur le rend : jamais de quoi composer une adresse. */
const pickedFileIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, "a file id: letters, digits, _ and -, 200 characters max")

/** `GET connector-files` : le compte, et le curseur opaque de la page suivante. */
export const pickedFilesQuerySchema = z.object({ account: z.uuid(), cursor: z.string().min(1).max(4096).optional() }).strict()

/** `POST connector-files/check` : le compte et les fichiers que la personne vient de choisir. */
export const pickedFilesCheckSchema = z.object({ account: z.uuid(), ids: z.array(pickedFileIdSchema).min(1).max(PICKED_FILES_MAX) }).strict()

/**
 * Un compte de la personne sur la page du choix : `email`, l'adresse sous laquelle elle a consenti, une aide à préremplir
 * la connexion du sélecteur, `null` quand le libellé du compte a été changé ; `state` : `reconnect`, l'autorisation est à
 * refaire.
 */
export type FilePickerAccount = { id: string; label: string; email: string | null; state: "active" | "reconnect" | "disabled" }

/** Ce que montre la page du choix des fichiers ; `picker` est public : il va au navigateur. */
export type FilePickerStepView = {
  connector: string
  label: string
  accounts: FilePickerAccount[]
  picker: { clientId: string; apiKey: string; appId: string }
}

/** Un fichier ouvert à l'application ; `null` : le tiers ne l'a pas dit. */
export type PickedFile = { id: string; name: string; mimeType: string | null; modifiedAt: string | null }
export type PickedFilesPage = { files: PickedFile[]; next: string | null }
export type PickedFilesCheck = { accessible: string[] }
