// L'ouverture d'un connecteur à une organisation et l'application OAuth qu'elle tient chez un tiers
// (`application-oauth-d-une-organisation.md`) : ce que l'équipe plateforme et un administrateur saisissent, et ce qu'ils en
// lisent. À part de `connectors.ts`, dont ce module reprend le nom d'un connecteur et la forme d'une clé collée.
import * as z from "zod/v4"
import { connectorNameSchema, pastedCredential } from "./connectors"

/** Le tiers d'une famille de connecteurs partagés, tel que l'hôte le nomme (`orgApplications` de `registerConnectors`). */
const providerSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "provider: lowercase letters, digits and _, e.g. google")

/** Le tiers dont un administrateur retire l'application OAuth de l'organisation (`removeOrgOauthApplication`). */
export const orgOauthApplicationRefSchema = z.object({ provider: providerSchema }).strict()

/**
 * L'application OAuth de l'organisation chez un tiers, saisie par un administrateur (`setOrgOauthApplication`) : client et
 * secret, toujours ensemble, et `bound_to`, les adresses que l'écran montrait (`OrgOauthApplication.boundTo`). `address` :
 * l'adresse de connexion de l'organisation chez un tiers où chacune a la sienne (`OrgOauthApplication.login`), contrôlée par
 * le service ; ressaisie avec le client et le secret, jamais seule.
 */
export const orgOauthApplicationSchema = orgOauthApplicationRefSchema.extend({
  client_id: pastedCredential("client_id", 500),
  client_secret: pastedCredential("client_secret", 2_000),
  bound_to: z.string().min(1).max(2_000),
  address: z.string().min(1).max(2_000).optional(),
})
export type OrgOauthApplicationInput = z.input<typeof orgOauthApplicationSchema>

/**
 * L'application OAuth de l'organisation chez un tiers, telle qu'un administrateur la lit (`orgOauthApplications`), posée ou
 * non : le tiers, les connecteurs ouverts qui s'y connectent par elle, son état (`missing`, `stale` : les adresses ont
 * changé, à ressaisir ; `ready`), son client, jamais son secret, sa dernière saisie (ISO 8601), les hôtes où part le secret,
 * `boundTo` à renvoyer avec la saisie, et l'adresse de retour à déclarer chez le tiers (`null` : adresse de l'organisation
 * inconnue). `login` : l'adresse de connexion à saisir avec le client, une seule pour toute l'organisation (son libellé, le motif
 * de son hôte, ou les régions entre lesquelles choisir, et sa valeur), et `organization`, l'identifiant de l'organisation du tiers
 * retenue au premier compte (`null` : aucune) ; `null` : les adresses du tiers sont fixes.
 */
export type OrgOauthApplication = {
  provider: string
  label: string
  connectors: string[]
  state: "missing" | "stale" | "ready"
  clientId: string | null
  updatedAt: string | null
  sentTo: string[]
  /** Les autres hôtes du tiers, qui ne reçoivent que le jeton d'accès de chaque compte ; vide : aucun autre. */
  accessTo: string[]
  boundTo: string
  login: { label: string; host: string | null; choices: string[] | null; address: string | null; organization: string | null } | null
  redirectUri: string | null
}

/**
 * Une ancienne autorisation de la personne que le tiers n'a pas confirmé avoir retirée (`unrevokedAuthorizations`) : le
 * connecteur, le tiers, quand le serveur y a renoncé (ISO 8601), et la page où la retirer elle-même (`null` : inconnue).
 */
export type UnrevokedAuthorization = { id: string; connector: string; provider: string; failedAt: string; manageUrl: string | null }

const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "domains: domain names, e.g. example.com")

/**
 * L'ouverture d'un connecteur à une organisation par l'équipe plateforme (`openConnector`) : l'application par laquelle on
 * s'y connecte (`host`, celle de cette application ; `org`, celle de l'organisation) et les domaines de ses personnes,
 * exigés avec `org` ; absents avec `host`, ceux déjà écrits restent.
 */
export const connectorOpeningSchema = z
  .object({ connector: connectorNameSchema, application: z.enum(["host", "org"]), domains: z.array(domainSchema).max(20).optional() })
  .strict()
  .refine((opening) => opening.application === "host" || (opening.domains ?? []).length > 0, { message: "domains: at least one domain is needed with the organisation's own application", path: ["domains"] })
