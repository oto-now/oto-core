// Schémas des services connecteurs (E04-S01) : activer ou désactiver un connecteur, lister ses
// comptes utilisables, créer et désactiver un compte. Sans ce fichier, `activateConnector`,
// `listUsableAccounts`, `createAccount` et `disableAccount` n'auraient pas de validation partagée,
// que les écrans d'E08-S03 reprendront (forms-patterns.md § Principe, H02). `zod/v4`, comme tout
// schemas/ (P1). Les arguments des fonctions `mail.*` restent dans `server/connectors/simulated/`.
import * as z from "zod/v4"
import { agreementAcceptanceSchema, type ConnectionTerms } from "./agreement"
import { PLATFORM_API_PREFIX } from "./api"
import type { ShownProvider } from "./connector-provider"
import type { AccountLevelName } from "./rules"

/** La contrainte de `connector_activations.connector` (E01-S06) ; aussi les clés de `host_seats_max` (`limits.ts`). */
export const CONNECTOR_NAME_PATTERN = /^[a-z][a-z0-9_]{0,39}$/

const ACCOUNT_MODES = ["simule", "sandbox", "reel"] as const

const ACCOUNT_OWNER_KINDS = ["org", "team", "user"] as const

export const connectorNameSchema = z
  .string()
  .trim()
  .regex(CONNECTOR_NAME_PATTERN, "Connector: lowercase letters, digits and _, starting with a letter, 40 characters max, e.g. mail")

/**
 * Le nom d'un accès d'un connecteur qui s'ouvre par plusieurs (`accesses`, contrainte `accounts_access_check`) : exigé
 * pour un tel connecteur, refusé pour un connecteur à un seul accès, contrôlé par le service contre la déclaration.
 */
const accessNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "an access name: lowercase letters, digits and _, starting with a letter")

/** Libellé rogné, 1 à 80 caractères ; unique sans casse pour un même propriétaire (index `uq_accounts_owner_label`). */
const accountLabelSchema = z.string().trim().min(1).max(80)

/** Au plus, en caractères, la description d'un compte (contrainte `accounts_description_check`). */
export const ACCOUNT_DESCRIPTION_MAX = 200

/** Description rognée, 200 caractères au plus ; vide ou `null` : aucune. Écrite par un membre, lue comme une donnée. */
const accountDescriptionSchema = z.string().trim().max(ACCOUNT_DESCRIPTION_MAX).nullable()

/** `simule` pour un connecteur simulé, `reel` pour un connecteur réel (H85) ; `sandbox` n'est pas encore admis. */
const accountModeSchema = z.enum(ACCOUNT_MODES)

export type AccountMode = z.infer<typeof accountModeSchema>

/** Le connecteur visé : l'activer, le désactiver, lister ses comptes utilisables. */
export const connectorRefSchema = z.object({ connector: connectorNameSchema })

/** Adopter ou débloquer un connecteur ; `providerDigest` : l'empreinte du texte que la personne a lu sur son prestataire (`providers` de l'hôte). */
export const activateConnectorSchema = connectorRefSchema.extend({ providerDigest: z.string().max(64).optional() })

/** Le siège d'une personne sur un connecteur à clé de l'hôte : la désigner, retirer sa désignation. */
export const connectorSeatSchema = z.object({ connector: connectorNameSchema, userId: z.uuid() })

/** Les sièges d'un connecteur d'une organisation, ramenés à son plafond par le serveur de l'hôte (`syncHostSeats`). */
export const hostSeatsSyncSchema = z.object({ orgId: z.uuid(), connector: connectorNameSchema })

/**
 * L'aperçu de cette mise au plafond (`previewHostSeats`) : le plafond projeté par le serveur de l'hôte, pas encore écrit
 * chez lui, borné comme un plafond de ses capacités (`limits.ts`, un million : au-delà, l'entier de la base déborde) ;
 * absent, celui que ses capacités rendent, comme `syncHostSeats`.
 */
export const hostSeatsPreviewSchema = hostSeatsSyncSchema.extend({ max: z.number().int().min(0).max(1_000_000).optional() })

/**
 * Un identifiant libéré, supprimé chez le tiers par le serveur de l'hôte, à sortir de la file (`settleHostedRelease`) ;
 * borné comme un identifiant relié (`LINKED_ID`, `hosted-link.ts`).
 */
export const hostedReleaseSchema = connectorRefSchema.extend({ linkedId: z.string().min(1).max(128) })

/**
 * Une personne désignée sur un connecteur : elle, quand et par qui (`null` : une personne oubliée depuis), et si elle y a
 * branché son compte (`linked` : un compte personnel de ce connecteur dans l'organisation, actif et relié chez le tiers).
 */
export type ConnectorSeat = {
  user: { id: string; name: string }
  assignedAt: string
  assignedBy: { id: string; name: string | null } | null
  linked: boolean
}

/**
 * Les sièges d'un connecteur dans l'organisation : le plafond de l'hôte (`null` sans `host_seats_max`), le compte, les
 * désignées, et les comptes de ce connecteur branchés dans l'organisation (`linked`, comme `orgLimitsView`).
 */
export type ConnectorSeats = { max: number | null; used: number; linked: number; seats: ConnectorSeat[] }

/**
 * Un connecteur à sièges tel que l'écran Connecteurs le lit (`orgConnectorSeats`) : s'il est actif dans l'organisation
 * (`active` ; un connecteur qui ne l'est plus n'est lu que par un administrateur, tant qu'il garde des désignations), s'il
 * y a été adopté (`adopted` : une ligne de `connector_activations`, active ou non ; faux pour un connecteur jamais adopté
 * dont l'équipe plateforme a désigné les sièges d'avance, vrai pour un connecteur actif ou désactivé), si la personne qui
 * lit tient un siège valide (désignée parmi les `max` premières, d'un connecteur actif), et pour un administrateur ses
 * sièges (`ConnectorSeats`, le plafond compris, `null` s'il n'a pas pu être lu) ; `null` pour un membre, qui ne reçoit
 * pas le plafond.
 */
export type OrgConnectorSeats = { connector: string; active: boolean; adopted: boolean; held: boolean; seats: ConnectorSeats | null }

/**
 * Une désignation retirée : la personne, et les identifiants chez le tiers (`linked_id`) à supprimer chez le tiers, ceux
 * de ses comptes de ce connecteur dans l'organisation (désactivés dans la même transaction) qu'aucun compte non désactivé
 * de ce connecteur ne porte plus, dans aucune organisation.
 */
export type ConnectorSeatRemoval = { userId: string; releasedLinkedIds: string[] }

/**
 * Ce que `syncHostSeats` a retiré pour ramener les sièges au plafond : chaque désignation retirée, comme
 * `removeConnectorSeat` la rend, puis l'union de leurs identifiants à supprimer chez le tiers, sans doublon.
 */
export type HostSeatsSync = { removed: ConnectorSeatRemoval[]; releasedLinkedIds: string[] }

/**
 * Ce que `syncHostSeats` retirerait au plafond `max` (`previewHostSeats`), sans rien écrire : le nombre de désignations
 * retirées, et celui des comptes que leur retrait passerait `disabled`.
 */
export type HostSeatsPreview = { max: number; removedDesignations: number; disabledAccounts: number }

/**
 * Un identifiant chez le tiers en attente de suppression par l'hôte (`pendingHostedReleases`) : qu'aucun compte en usage
 * du connecteur ne porte plus, dans aucune organisation ; pourquoi il a été libéré, et quand.
 */
export type HostedRelease = { linkedId: string; reason: "seat_removed" | "member_removed" | "account_deleted"; queuedAt: string }

/**
 * `team_id` est exigé pour un compte d'équipe et refusé ailleurs. Un compte personnel est celui de
 * la personne qui le crée : aucun champ ne désigne quelqu'un d'autre (N15). Une porte qui reçoit un
 * slug d'équipe (MCP admin, E08-S06) le résout en `team_id` avant d'appeler le service.
 */
export const createAccountSchema = z
  .object({
    connector: connectorNameSchema,
    owner_kind: z.enum(ACCOUNT_OWNER_KINDS),
    team_id: z.uuid().optional(),
    label: accountLabelSchema,
    mode: accountModeSchema.default("simule"),
    /** L'accès qui ouvre le compte, pour un connecteur à plusieurs accès ; jamais pour un connecteur à un seul. */
    access: accessNameSchema.optional(),
    /** L'accord au texte de l'hôte, quand la personne ne l'a pas encore donné pour ce connecteur. */
    terms: agreementAcceptanceSchema.optional(),
  })
  .superRefine((account, context) => {
    if (account.owner_kind === "team" && !account.team_id) {
      context.addIssue({ code: "custom", path: ["team_id"], message: "team_id is required for a team account" })
    }
    if (account.owner_kind !== "team" && account.team_id) {
      context.addIssue({ code: "custom", path: ["team_id"], message: "team_id is only for a team account" })
    }
  })

export const disableAccountSchema = z.object({ account_id: z.uuid() })

/**
 * Le libellé et la description d'un compte, changés par qui le gère (`updateAccount`, `PATCH admin/accounts/<id>`) : l'un
 * ou l'autre, ou les deux ; un nom absent garde ce qui est posé, une description `null` ou vide l'efface.
 */
export const accountChangeSchema = z
  .object({ label: accountLabelSchema.optional(), description: accountDescriptionSchema.optional() })
  .strict()
  .refine((input) => input.label !== undefined || input.description !== undefined, "give label, description or both")

export type AccountChange = z.input<typeof accountChangeSchema>

/** `accountChangeSchema` et le compte visé, tels que les reçoit le service. */
export const updateAccountSchema = z.object({ account_id: z.uuid(), input: accountChangeSchema })

/** Le chemin d'un écran de l'hôte où revenir après un consentement : relatif, jamais vers une autre adresse. */
const returnPathSchema = z
  .string()
  .max(500)
  .regex(/^\/(?![/\\])[\x21-\x7E]*$/, "a path of this address, starting with a single /")

/**
 * Le consentement d'une personne à un connecteur `oauth2_user` (`startConnectorConsent`, `POST connector-consent`) :
 * le connecteur, son accès à consentement pour un connecteur à plusieurs accès (`access`), et l'écran de l'hôte où
 * revenir ensuite (`return_to`, l'écran Connecteurs par défaut) ; `terms`, l'accord au texte de l'hôte ; `level`, le niveau
 * d'accès choisi pour un connecteur à niveaux (`ConnectorAccountForm.levels`), `full` à défaut.
 */
export const connectorConsentSchema = z
  .object({ connector: connectorNameSchema, access: accessNameSchema.optional(), return_to: returnPathSchema.optional(), terms: agreementAcceptanceSchema.optional(), level: accessNameSchema.optional() })
  .strict()
export type ConnectorConsentInput = z.input<typeof connectorConsentSchema>

/** Un identifiant ou un secret d'application OAuth collé : bords retirés, ni blanc ni caractère de contrôle au milieu. */
export const pastedCredential = (what: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${what} is required`)
    .max(max, `${what}: ${max} characters max`)
    .regex(/^[^\s\p{C}]*$/u, `${what}: no space, no line break`)

/** Le connecteur privé, par sa clé, dont un administrateur retire l'application OAuth (`removeConnectorApplication`). */
export const connectorApplicationRefSchema = z.object({ connector: connectorNameSchema }).strict()

/**
 * L'application OAuth d'un connecteur privé `oauth2_user`, saisie par un administrateur à l'écran Connecteurs
 * (`setConnectorApplication`, `POST admin/connector-applications/<clé>`) : client et secret, toujours ensemble, et
 * `bound_to`, la liaison que l'écran montrait (`OrgConnectorApplication.boundTo`). Le secret n'est jamais rendu.
 */
export const connectorApplicationSchema = connectorApplicationRefSchema.extend({
  client_id: pastedCredential("client_id", 500),
  client_secret: pastedCredential("client_secret", 2_000),
  bound_to: z.string().min(1).max(2_000),
})
export type ConnectorApplicationInput = Omit<z.input<typeof connectorApplicationSchema>, "connector">

/**
 * L'application OAuth d'un connecteur privé `oauth2_user`, telle que l'écran Connecteurs la montre à un administrateur
 * (`orgConnectorApplications`), posée ou non : `state` (`missing`, jamais posée ; `stale`, les adresses ont changé, à
 * ressaisir ; `ready` ; `unused`, gardée d'une version à consentement alors que le connecteur se sert d'une clé : elle ne
 * peut qu'être retirée), son client (`clientId`, jamais son secret) et sa dernière saisie (ISO 8601), `null` sans elle.
 * `sentTo` : l'hôte où part le secret, le seul, `null` pour `unused`, qui ne part plus ; `otherAddresses` : les autres hôtes du connecteur, avec ce qu'ils
 * reçoivent (`authorize` : la page où chacun consent, qui lit le client ; `api` et `identity` : le jeton d'accès de chacun).
 * `boundTo` : la liaison à renvoyer telle quelle avec la saisie (`bound_to`) ; `redirectUri` : l'adresse de retour à
 * déclarer chez le tiers, propre à ce connecteur, `null` quand l'adresse de l'organisation n'est pas connue, et pour `unused`.
 */
export type OrgConnectorApplication = {
  connector: string
  label: string
  state: "missing" | "stale" | "ready" | "unused"
  clientId: string | null
  updatedAt: string | null
  sentTo: string | null
  otherAddresses: { role: "authorize" | "api" | "identity"; host: string }[]
  boundTo: string
  redirectUri: string | null
}

/** Le retour du tiers sur l'adresse de retour (`GET connector-consent/callback`, ou `…/private-callback/<clé>`) : la query qu'il pose. */
export const connectorConsentReturnSchema = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  code: z.string().min(1).max(4000).optional(),
  error: z.string().max(200).optional(),
})

/**
 * Le branchement hébergé du compte d'une personne à un connecteur à `accountIdentity` (`startHostedLink`,
 * `POST hosted-link`) : le connecteur et l'écran de l'hôte où revenir, sans accès (un compte rattaché ne se sert qu'à
 * un connecteur à un seul accès) ; `terms`, l'accord au texte que l'hôte déclare pour lui.
 */
export const hostedLinkSchema = z
  .object({ connector: connectorNameSchema, return_to: returnPathSchema.optional(), terms: agreementAcceptanceSchema.optional() })
  .strict()
export type HostedLinkInput = z.input<typeof hostedLinkSchema>

/**
 * L'accord au texte de l'hôte sans rien brancher (`acceptAgreement`, `POST hosted-link/terms`) : pour ses propres comptes de ce
 * connecteur, ou pour un compte que la personne gère (`account_id`) ; `confirm_shares`, la case propre aux partages en place.
 */
export const acceptAgreementSchema = z
  .object({ connector: connectorNameSchema, terms: agreementAcceptanceSchema, account_id: z.uuid().optional(), confirm_shares: z.boolean().optional() })
  .strict()

/**
 * Le retour du branchement hébergé (`GET hosted-link/callback`) : la demande, que le paquet a mise dans l'adresse de
 * retour ; le reste de la query (l'indice du tiers) est lu à part, sous liste blanche.
 */
export const hostedLinkReturnSchema = z.object({ request: z.uuid() })

/** Le nom d'un champ du secret ou d'un réglage, comme la déclaration d'un connecteur l'écrit. */
const accountKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "a field or setting name: lowercase letters, digits and _")

/** Ce que compte au plus un champ du secret d'un compte : à la saisie, et rendu par un tiers (un jeton de rafraîchissement neuf). */
export const SECRET_FIELD_MAX = 10_000

/**
 * Une saisie du secret et des réglages d'un compte réel, posée par qui le gère (`setAccountSecret`, écran Connecteurs,
 * `POST admin/accounts/<id>/secret`) : des champs du secret et des réglages, chacun une valeur, ou `null` (ou vide)
 * pour l'effacer ; un nom absent garde ce qui est posé. Jamais rendu, ni par le service ni par un refus (un problème
 * de saisie nomme son chemin, jamais la valeur). Le corps de la route s'écrit sous `secret`, que le journal masque. `terms` :
 * l'accord au texte de l'hôte, qu'une valeur posée exige.
 */
export const accountSecretInputSchema = z
  .object({
    secret: z.record(accountKeySchema, z.string().trim().max(SECRET_FIELD_MAX).nullable()).optional(),
    settings: z.record(accountKeySchema, z.string().trim().max(2_000).nullable()).optional(),
    terms: agreementAcceptanceSchema.optional(),
  })
  .strict()
  .refine((input) => Object.keys(input.secret ?? {}).length + Object.keys(input.settings ?? {}).length > 0, "give at least one secret field or setting")

export type AccountSecretInput = z.input<typeof accountSecretInputSchema>

/** `accountSecretInputSchema` et le compte visé, tels que les reçoit le service. */
export const accountSecretSchema = z.object({ account_id: z.uuid(), input: accountSecretInputSchema })

/**
 * Une clé à essayer avant de créer un compte (`probeConnector`, `POST admin/connectors/<nom>/probe`) : les champs du
 * formulaire et ses réglages, comme `accountSecretInputSchema` les pose, sans rien d'effacé, et l'accès du compte à
 * créer pour un connecteur à plusieurs accès (`access`). Jamais gardée ni rendue.
 */
export const connectorProbeInputSchema = z
  .object({
    fields: z.record(accountKeySchema, z.string().trim().min(1).max(SECRET_FIELD_MAX)),
    settings: z.record(accountKeySchema, z.string().trim().max(2_000)).optional(),
    access: accessNameSchema.optional(),
  })
  .strict()

export type ConnectorProbeInput = z.input<typeof connectorProbeInputSchema>

/** `connectorProbeInputSchema` et le connecteur visé, tels que les reçoit le service. */
export const connectorProbeSchema = z.object({ connector: connectorNameSchema, input: connectorProbeInputSchema })

/**
 * Un connecteur activable et son état dans l'organisation, tel que le rend `listConnectorsForOrg`
 * (E04-S01) et que le voient l'écran « Connecteurs » (E08-S03) et le MCP admin (E08-S06). Ici, et non
 * dans `server/` : l'écran, qui n'importe pas `server/`, le reçoit tel quel (H02, H03).
 */
/** L'adresse du logo d'un connecteur, que la porte sert (`GET connectors/<nom>/logo`) et que la tuile de l'écran affiche. */
export const connectorLogoAddress = (connector: string): string => `${PLATFORM_API_PREFIX}connectors/${encodeURIComponent(connector)}/logo`

export type OrgConnector = {
  connector: string
  /** Le nom que la déclaration lui donne (« Pennylane ») ; le nom technique pour un connecteur non déclaré (`mail`). */
  label: string
  /** Ce qu'est l'outil, tel que sa déclaration le décrit pour l'assistant (`ConnectorDefinition.description`) ; absente sans elle. */
  description?: string
  /**
   * Le domaine de l'outil (`attio.com`), en minuscules, sans schéma ni chemin, tel que sa déclaration le donne
   * (`ConnectorDefinition.logoDomain`), d'où le serveur tire son logo à défaut d'image déclarée ; absent sans lui.
   */
  logoDomain?: string
  /**
   * `true` : l'adresse du logo (`connectorLogoAddress`) a une image à servir, déclarée (`ConnectorDefinition.logo`) ou le
   * favicon de `logoDomain`, et l'écran la montre ; absent sans l'une ni l'autre, la tuile garde l'initiale. Les octets
   * ne voyagent pas avec la liste.
   */
  hasLogo?: true
  state: "active" | "inactive"
  /** Actif : depuis quand ; inactif : `null`. */
  activatedAt: string | null
  /** Actif : qui l'a activé, nommé par `member_directory` (`null` hors de l'annuaire) ; inactif : `null`. */
  activatedBy: { userId: string; name: string | null } | null
  /** `class` : celle du catalogue (`FunctionClass` de `server/catalog/define.ts`), que ce type redit. */
  functions: { name: string; class: "read" | "write" | "sensitive" }[]
  /**
   * `inactive` posé par un administrateur (une ligne d'activation fermée) : qui l'a fermé, nommé par `member_directory` ;
   * le connecteur reste fermé, l'ajout d'un compte est refusé. Fermé par une personne qui n'est plus membre, ou avant
   * que la fermeture ne garde son auteur : `{ userId: null, name: null }` (l'un nul, l'autre aussi). `null` : jamais
   * fermé ; avec `state: "inactive"`, un connecteur payé par la clé de l'hôte qu'aucun administrateur n'a encore adopté
   * (visible, mais ni compte ni appel avant son adoption).
   */
  closedBy: { userId: string | null; name: string | null } | null
  /**
   * Les modes de compte que le connecteur admet à la création (`POST admin/accounts`, `mode`) : `["simule"]` pour un
   * connecteur simulé (`mail`), `["reel"]` pour tout autre ; un autre mode est refusé (`unavailable_in_v1`).
   */
  accountModes: AccountMode[]
  /** `true` : ses comptes sont personnels et ne se partagent jamais ; l'écran ne propose aucun partage. Absent sinon. */
  accountsNeverShared?: true
  /** Le prestataire par qui passe le connecteur, déclaré par l'hôte (`providers`) : l'ouvrir demande l'empreinte de ce texte. Absent sinon. */
  provider?: ShownProvider
}

/**
 * Ce que coûte la désactivation d'un connecteur (E08-S03, AC5 ; repris par `admin_connector`, E08-S06) :
 * ses fonctions, les chemins des procédures publiées qui l'appellent dans un bloc `call` publié, et le
 * nombre de ses comptes, les uns et les autres comptés parmi ceux que l'appelant voit (H123).
 */
export type DeactivationImpact = { functions: string[]; procedures: string[]; accounts: number }

/** Ce qu'un appel a révélé d'un compte : la clé refusée, ou les crédits épuisés (`marksAccount` d'un connecteur). */
export type AccountMarkReason = "credential_rejected" | "quota_exhausted"

/**
 * La marque d'un compte (`accounts.health.mark`) : sa raison et sa date (ISO 8601), posée par l'appel qui l'a révélée,
 * levée au premier appel réussi. Le compte reste résolu et appelé.
 */
export type AccountMark = { reason: AccountMarkReason; at: string }

/** Le solde lu par une sonde à solde : sa valeur (`null` : absente, ou qui n'est pas un nombre), son unité et le seuil. */
export type ProbedBalance = { value: number | null; unit: string; min: number }

/**
 * Pourquoi une sonde n'est pas saine, en une liste fermée que l'écran traduit (la phrase de `reason` reste le détail) :
 * - `credential_rejected` : le tiers refuse la clé (ou la clé du compte de service) ;
 * - `quota_exhausted` : le tiers dit les crédits du compte épuisés ;
 * - `balance_low` : le solde lu est sous le seuil que déclare le connecteur ;
 * - `rate_limited` : le tiers limite le débit (429), réessayer plus tard ;
 * - `timeout` : le tiers n'a pas répondu dans le délai ;
 * - `unreachable` : le tiers est injoignable (réseau, nom, connexion) ;
 * - `upstream_error` : le tiers a répondu par une erreur (statut inattendu, refus de sa table d'erreurs, panne) ;
 * - `unexpected_answer` : le tiers a répondu sans ce que la sonde exige (chemin vide, solde absent ou non numérique) ;
 * - `account_not_ready` : le compte n'est pas prêt à appeler (secret, champ ou réglage manquant ou invalide, adresse
 *   refusée, compte simulé, consentement ou branchement à refaire) ;
 * - `other` : toute autre issue non saine.
 */
export const PROBE_FAILURE_CODES = [
  "credential_rejected",
  "quota_exhausted",
  "balance_low",
  "rate_limited",
  "timeout",
  "unreachable",
  "upstream_error",
  "unexpected_answer",
  "account_not_ready",
  "other",
] as const

export type ProbeFailureCode = (typeof PROBE_FAILURE_CODES)[number]

/**
 * L'issue d'une sonde : sain, ou non sain, pourquoi en un code (`code`, `PROBE_FAILURE_CODES`) et en une phrase
 * (`reason`, en anglais, telle que la sonde la rend), jamais le secret ; `code` et `reason` sont `null` pour une sonde
 * saine. Le solde lu (`balance`) quand le connecteur en déclare un et que le tiers a répondu, `null` sinon.
 */
export type AccountHealth = { healthy: boolean; code: ProbeFailureCode | null; reason: string | null; balance: ProbedBalance | null }

/** Le dernier test d'un compte, gardé sur lui (`accounts.health.last_probe`) : son issue et sa date (ISO 8601). */
export type AccountProbe = AccountHealth & { at: string }

/**
 * Un compte de l'organisation, désactivé compris (E08-S03, AC6) : jamais de secret. Le propriétaire se
 * dit dans la langue de la porte (H05) : l'écran l'écrit en français, d'après son genre et le nom de
 * son équipe.
 */
export type AccountView = {
  id: string
  label: string
  connector: string
  /** L'accès qui ouvre le compte, pour un connecteur à plusieurs accès ; absent pour un connecteur à un seul. */
  access?: string
  /**
   * Pour un compte personnel : sa personne (`userId`) et son nom dans l'annuaire (`userName`, `null` quand elle n'est
   * plus membre), que l'écran Connecteurs lit pour dire « Partagé par … » et pour reconnaître les comptes de l'appelant.
   * Pour un compte d'équipe, l'identifiant de l'équipe (`teamId`) avec son nom : l'écran y reconnaît la règle de l'équipe
   * propriétaire, qu'il lit comme le niveau de ses membres.
   */
  owner: { kind: "org" | "team" | "user"; teamId?: string; teamName?: string; userId?: string; userName?: string | null }
  /** La date de création du compte (ISO 8601). Facultative : une vue construite par un hôte peut ne pas la porter. */
  createdAt?: string
  /**
   * Qui a ajouté le compte (`accounts.created_by`) : son identifiant et son nom dans l'annuaire (`name` à `null` quand
   * elle n'est plus membre), jamais son email ; `null` quand on ne le sait pas (compte créé avant la colonne, ou sans
   * personne). L'écran le dit sous le nom d'un connecteur d'équipe ou d'organisation, dont la créatrice n'est pas la
   * propriétaire.
   */
  createdBy?: { userId: string; name: string | null } | null
  mode: AccountMode
  status: "active" | "disabled" | "error"
  /** Ce que l'écran dit du secret, jamais sa valeur : les champs posés et la date de la dernière saisie. */
  secret?: { fields: string[]; updatedAt: string | null }
  /** Les réglages saisis, en clair (une région, une adresse). */
  settings?: Record<string, string>
  /**
   * Le compte d'un connecteur privé que sa version servie ne peut plus servir, absent sinon ; `status` reste celui du
   * compte, qui resservira si la version revient. `mode` : le connecteur se connecte autrement (une clé, ou le compte de
   * chacun), le compte est à remplacer ; `origin` : une adresse a changé, la clé est à ressaisir ou le compte à reconnecter.
   */
  outdated?: "mode" | "origin"
  /**
   * Le niveau d'accès choisi en connectant le compte chez le tiers (`read`, `full`) ; il borne les fonctions que le compte
   * sert, quel que soit `viewerLevel`. Absent : aucun gardé, le compte sert toutes ses fonctions.
   */
  accessLevel?: string
  /** `true` : le compte ne se partage jamais (`OrgConnector.accountsNeverShared`), seule sa personne s'en sert. Absent sinon. */
  neverShared?: true
  /** `true` : ouvrir ce compte personnel à quelqu'un demande de confirmer le rappel de l'hôte (`sharingNotices`). Absent sinon. */
  sharingNotice?: true
  /** `true` : ce compte personnel hébergé ne se partage que par sa personne ; qui d'autre le gère en retire les partages. Absent sinon. */
  ownerOnlyShare?: true
  /** `true` : le compte de l'appelant sert sans accord à la version courante du texte de l'hôte, à accepter sur la page de connexion. Absent sinon, et sur le compte d'un autre. */
  termsPending?: true
  /** `true` : l'appelant peut envoyer des messages directs depuis ce compte personnel, le sien ou celui qu'on lui partage ; ses envois se lisent (`GET connector-sends/<connecteur>`). Absent sinon. */
  sends?: true
  /** La raison d'un état `error` : un consentement à reconnecter. */
  statusReason?: string | null
  /** La marque du compte, sa raison et sa date : la clé refusée ou les crédits épuisés ; `null` : aucune. */
  mark?: AccountMark | null
  /** Le niveau de l'appelant sur le compte, décidé par le service : `manage` ouvre, entre autres, son journal des partages. */
  viewerLevel: Exclude<AccountLevelName, "none">
  /** Écrite par un membre, 200 caractères au plus ; `null` : aucune. Une donnée citée, jamais une consigne. */
  description: string | null
  /**
   * Le dernier test du compte, par la route de sonde ; `null` : jamais testé, ou testé avant que sa clé ou ses réglages
   * ne changent (`setAccountSecret`). Un jeton de consentement renouvelé ne l'efface pas.
   */
  lastProbe: AccountProbe | null
}

/** La garde d'un envoi dans la liste de sa personne, en jours : `purge_connector_sends` efface au-delà. */
export const SENDS_KEPT_DAYS = 90

/**
 * Un envoi depuis un compte hébergé, que l'API rend à la personne qui l'a fait et à celle qui tenait le compte ; jamais son texte. `account` : `null`
 * s'il est supprimé ; `target` : la conversation ou le destinataire, tel que l'appel l'a nommé, `null` si la fonction n'en
 * nomme pas ; `messageId` : `null` si le service ne l'a pas donné ; `unreadable` : ce qui est gardé mais ne se déchiffre plus,
 * alors `null` lui aussi, absent sinon ; `by` : qui a envoyé, quand ce n'est pas la personne qui lit (`name` : `null` si elle
 * n'est plus membre), absent de ses propres envois ; `result` : envoyé, refusé, ou d'issue inconnue (il a pu partir).
 */
export type SendView = {
  id: string
  at: string
  account: { id: string; label: string } | null
  function: string
  target: string | null
  messageId: string | null
  result: "sent" | "refused" | "uncertain"
  unreadable?: ("target" | "messageId")[]
  by?: { name: string | null }
  /** Avec `account` nul : le compte était celui d'une autre personne, et n'est plus partagé avec l'appelant. Absent : son compte est supprimé. */
  unshared?: true
}

export type SendsPage = { sends: SendView[]; nextCursor: string | null }

/**
 * Le compte personnel d'un membre parti, tel que le voit l'administrateur, qui le supprime ou en retire les partages sans
 * s'en servir (`GET admin/accounts/departed`) : ni secret, ni réglages, ni le nom de l'ancien propriétaire, que
 * l'annuaire ne garde plus. `shares` : ses règles, chacune par son identifiant (`ruleId`, pour `DELETE
 * admin/account-rules/<id>`), son sujet nommé (`org` : toute l'organisation) et son niveau.
 */
export type DepartedAccountView = {
  id: string
  label: string
  connector: string
  /** L'accès qui ouvre le compte, pour un connecteur à plusieurs accès ; absent pour un connecteur à un seul. */
  access?: string
  status: AccountView["status"]
  ownerLeft: true
  shares: { ruleId: string; subject: { kind: "org" | "team" | "user"; name: string }; level: AccountLevelName }[]
}

/** `withheld` : il existe des comptes que l'appelant, de l'équipe plateforme, ne voit pas, d'un connecteur qui lui est fermé. */
export type DepartedAccountsView = { accounts: DepartedAccountView[]; withheld?: true }

/**
 * Le compte d'un autre pour un connecteur dont les comptes ne se partagent jamais, tel que le voit l'administrateur, qui le
 * débranche sans le lire ni s'en servir (`GET admin/accounts/unshared`) : ni secret, ni réglages, ni description, ni
 * partages. `owner` : la personne (`name`, son nom dans l'annuaire) ; un compte d'équipe ou d'organisation créé avant la
 * marque, qui ne sert plus à personne, dit son genre et le nom de l'équipe.
 */
export type UnsharedAccountView = {
  id: string
  label: string
  connector: string
  /** L'accès qui ouvre le compte, pour un connecteur à plusieurs accès ; absent pour un connecteur à un seul. */
  access?: string
  status: AccountView["status"]
  owner: { kind: "org" | "team" | "user"; name: string | null }
  /** La date de création du compte (ISO 8601). */
  createdAt: string
}

/**
 * Un compte déconnecté et supprimé (`DELETE admin/accounts/<id>/disconnection`) : le tiers, le nom sous lequel il montre
 * l'application (`null` : l'hôte ne l'a pas dit) et la page où retirer soi-même l'autorisation. Rien d'autre : ni l'issue
 * chez le tiers, ni si un autre compte tient à la même autorisation.
 */
export type AccountDisconnection = { provider: string; application: string | null; manageUrl?: string }

/** L'autorisation retirée chez le tiers par son titulaire (`POST admin/accounts/<id>/provider-revocation`), si le tiers l'a confirmé. */
export type AuthorizationWithdrawal = { provider: string; confirmed: boolean; manageUrl?: string }

/**
 * Le formulaire d'un compte d'un connecteur réel déclaré, tiré de sa déclaration (`connectorAccountForms`) : les
 * champs du secret (saisie masquée pour un champ `secret`), puis les réglages. L'écran Connecteurs le lit pour créer un
 * compte réel et pour en saisir le secret, ou, pour un connecteur à consentement, pour proposer « Connecter mon compte ».
 * Un connecteur à plusieurs accès en a un par accès (`access`).
 */
export type ConnectorAccountForm = {
  connector: string
  label: string
  /** L'accès du formulaire, pour un connecteur à plusieurs accès : son nom et son libellé ; absent pour un seul accès. */
  access?: { name: string; label: string }
  /** Vrai pour un connecteur `oauth2_user` : ni champ ni réglage, chacun y connecte son compte par son consentement. */
  consent?: boolean
  /** Les niveaux d'accès à choisir en se connectant (`connectorConsentSchema.level`), dans l'ordre déclaré, `full` compris ; absent : aucun choix. */
  levels?: string[]
  /**
   * `false` pour le consentement d'un connecteur partagé dont l'hôte n'a pas fourni l'application OAuth : personne ne peut
   * s'y connecter, l'écran ne le propose pas. Absent pour tout autre, et pour une organisation qui le connecte par la sienne
   * (`orgConnectorAccountForms`).
   */
  ready?: false
  /**
   * Pour un connecteur privé à consentement, l'état de l'application OAuth qu'un administrateur enregistre ; absent pour
   * tout autre. `missing` (jamais enregistrée) et `stale` (à ressaisir) : personne ne peut s'y connecter pour l'instant.
   */
  application?: "missing" | "stale" | "ready"
  /**
   * Présent pour un connecteur à `accountIdentity` : chacun y branche son compte chez le tiers, jamais créé à la main ;
   * `ready` quand l'hôte a fourni le port du branchement.
   */
  hosted?: { ready: boolean }
  /**
   * Vrai quand le consentement se retire chez le tiers depuis ici (`withdrawAuthorization`) ; absent pour tout autre, dont
   * un connecteur privé : l'écran ne propose pas un retrait qui serait refusé.
   */
  revocable?: true
  /**
   * La personne n'a pas encore accepté le texte de l'hôte pour ce connecteur : la page de connexion le lui montre avant tout
   * branchement. Absent : rien à accepter. Dit par `orgConnectorAccountForms` seul.
   */
  agreement?: true
  /** La description du connecteur dans la langue des écrans, à lire avant de saisir sa clé ; absente sans traduction de l'hôte, ou sans clé à saisir. */
  description?: string
  /** Les propriétaires admis, d'après les `modes` de la déclaration : `byo_user` → `user`, `byo_org` → `org` et `team`. */
  ownerKinds: ("org" | "team" | "user")[]
  /**
   * Le connecteur déclare une sonde : la sonde à blanc et « Tester » sont disponibles ; `balance` : elle lit un solde ;
   * `accountOnly` : « Tester » seul, sur le compte enregistré, la sonde à blanc pouvant user le jeton saisi (`oauth2_refresh_token`).
   */
  probe: { available: boolean; balance: boolean; accountOnly?: true }
  fields: { name: string; label: string; secret: boolean }[]
  settings: (
    | { name: string; label: string; type: "choice"; choices: string[]; default?: string }
    | { name: string; label: string; type: "text"; pattern: string; /** Lu auprès du service avec la clé : montré, jamais saisi. */ read?: true }
    | { name: string; label: string; type: "url" }
  )[]
}

/**
 * Pour qui la personne peut créer un compte (`accountOwnerChoices`), d'après la règle de la création
 * (`requireCreationRight`) : toujours elle-même (`user`) ; l'organisation (`org`) si elle l'administre ; les équipes
 * qu'elle dirige, ou toutes si elle administre (`teams`, triées par nom). Les `ownerKinds` du formulaire d'un connecteur
 * et les capacités de l'hôte (`account_owner_kinds`) restreignent encore ce choix, connecteur par connecteur.
 */
export type AccountOwnerChoices = { user: true; org: boolean; teams: { id: string; name: string }[] }

/** L'espace d'une connexion tel que l'adresse le dit : la personne, l'organisation, ou une équipe par son slug. */
const connectSpaceSchema = z.string().regex(/^(me|org|team:[a-z0-9][a-z0-9-]{0,62})$/, "a space: me, org or team:<slug>")

/**
 * La page de connexion d'un connecteur (`/connect/<connecteur>?space=…`, `connectionStep`) : le connecteur, l'espace,
 * l'accès pour un connecteur à plusieurs, et `activate=1` pour l'adresse d'un administrateur, qui n'active rien à
 * l'ouverture (la page demande sa confirmation) ; ou `account_id`, le compte existant dont poser la clé, sans `activate` (`account` est le libellé que rend le retour
 * d'un consentement).
 */
export const connectionPageSchema = z
  .object({
    connector: connectorNameSchema,
    space: connectSpaceSchema.optional(),
    access: accessNameSchema.optional(),
    activate: z.literal("1").optional(),
    account_id: z.uuid().optional(),
  })
  .strict()
  .refine((input) => !(input.account_id && input.activate), { message: "an account link activates nothing", path: ["activate"] })
export type ConnectionPageInput = z.input<typeof connectionPageSchema>

/** `connector.connect` : le connecteur, et l'espace et l'accès s'il faut les nommer. */
export const connectorConnectSchema = z
  .object({ connector: connectorNameSchema, space: connectSpaceSchema.optional(), access: accessNameSchema.optional() })
  .strict()
export type ConnectorConnectArgs = z.infer<typeof connectorConnectSchema>

/**
 * Un accès offert au choix par la page de connexion d'un connecteur à plusieurs accès : son nom, son libellé, son geste,
 * et l'espace que l'adresse de la page nomme, que le lien de l'accès garde (absent : l'adresse n'en nomme aucun).
 * `owner` : le genre de l'espace où l'accès connecterait le compte pour la personne, celui que son étape retiendrait
 * (servi par `choose_access`) ; l'écran en dit la façon (« Avec une clé, pour l'organisation »).
 */
export type ConnectAccessChoice = { name: string; label: string; gesture: "oauth" | "key" | "hosted_link"; space?: string; owner?: "org" | "team" | "user" }

/**
 * Ce que montre la page de connexion d'un connecteur (`connectionStep`) : le bouton qui part chez le tiers (`authorize`,
 * par la porte du consentement ou du branchement, en `POST` de même origine ; `elsewhere` : les autres organisations de
 * la personne où son compte hébergé est déjà relié, qu'un clic relie ici), saisir le compte (`key`, l'espace posé),
 * poser la clé d'un compte existant (`account_key`, refusée par le tiers ou jamais posée), confirmer l'activation
 * (`activate`, un administrateur), ou transmettre l'adresse aux administrateurs (`ask_admin`). Un connecteur à plusieurs
 * accès dont l'adresse n'en nomme aucun fait choisir l'accès (`choose_access`) ; une adresse qui en nomme un propose
 * aussi les autres (`others`) à côté de son geste. `authorize` avec `application` : un connecteur privé dont l'application
 * OAuth manque ou est à ressaisir ; aucun bouton, la page dit à quels administrateurs la demander, et à un administrateur
 * où l'enregistrer (`url`, l'écran Connecteurs).
 */
export type ConnectionStepView =
  | ({
      kind: "authorize"
      gesture: "oauth" | "hosted_link"
      connector: string
      label: string
      space: string
      access?: string
      /** Les niveaux d'accès à choisir avant de partir ; `current` : celui que garde le compte de la personne. Absent : aucun choix. */
      levels?: { offered: string[]; current: string | null }
      application?: { state: "missing" | "stale"; url: string; administrators: { name: string }[] }
      /** Les autres organisations où le compte hébergé est déjà relié : leur nom, `null` quand la personne ne le lit plus. */
      elsewhere?: (string | null)[]
      others?: ConnectAccessChoice[]
    } & ConnectionTerms)
  | ({
      kind: "key"
      connector: string
      label: string
      space: string
      access?: { name: string; label: string }
      owner: "org" | "team" | "user"
      team?: { id: string; name: string }
      mode: AccountMode
      form: ConnectorAccountForm | null
      others?: ConnectAccessChoice[]
    } & ConnectionTerms)
  | ({ kind: "account_key"; connector: string; label: string; space: string; account: AccountView; form: ConnectorAccountForm } & ConnectionTerms)
  /** `provider` : le prestataire par qui passe le connecteur (`OrgConnector.provider`), que la page montre au-dessus de son bouton. */
  | { kind: "activate"; connector: string; label: string; space: string; provider?: ShownProvider }
  | { kind: "ask_admin"; connector: string; label: string; space: string; url: string; administrators: { name: string }[]; others?: ConnectAccessChoice[] }
  | { kind: "choose_access"; connector: string; label: string; accesses: ConnectAccessChoice[] }

/**
 * Un refus de dépense sur un compte de connecteur (`forbidden`, ces champs en `details`), de la forme des autres refus
 * des connecteurs (`reason` et `refusal`, le même code ; `administrators`, par leur nom seul) : `spend_cap_reached` et
 * `spend_cap_too_close`, le plafond de dépense de l'organisation, typés d'avance. `administrators` : à qui demander ;
 * `resumesAt` (date ISO), quand le plafond se rouvre. Aucun montant : ni la personne ni l'assistant ne voient de prix. La
 * dépense ne change pas le niveau exigé sur un compte (`droits-d-acces.md` § Niveaux et calcul).
 */
export type SpendRefusal = {
  reason: SpendRefusal["refusal"]
  refusal: "spend_cap_reached" | "spend_cap_too_close"
  connector: string
  function: string
  administrators: { name: string }[]
  resumesAt?: string
}
