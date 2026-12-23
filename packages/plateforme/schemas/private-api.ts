// Les arguments des fonctions qui rédigent un connecteur privé (`connecteurs-prives.md` § Rédaction par l'assistant) :
// `private_api.read` et `private_api.save`. La définition arrive en objet, telle que `private_api.read` la montre : sa
// forme se juge par la validation du service, qui nomme tous ses problèmes à la fois, jamais par ce schéma.
import * as z from "zod/v4"

export const privateApiReadArgsSchema = z.strictObject({
  namespace: z.string().trim().min(1).max(40).optional().describe("Namespace of the private connector, e.g. custom_erp (default: the list of the private connectors)."),
  version: z.number().int().min(1).optional().describe("A past version (default: the one served)."),
  cursor: z.string().max(40).optional().describe("The next_cursor of the previous page, to read the following parts of a long definition."),
})

export type PrivateApiReadArgs = z.infer<typeof privateApiReadArgsSchema>

export const privateApiSaveArgsSchema = z.strictObject({
  definition: z
    .record(z.string(), z.unknown())
    .describe("The whole definition, {connector, functions}: it replaces the one served under connector.name, so keep every function that must stay."),
  base_version: z.number().int().min(1).optional().describe("The last version of the connector, that this definition starts from, as private_api.read shows it; omitted only to create a connector."),
})

export type PrivateApiSaveArgs = z.infer<typeof privateApiSaveArgsSchema>
