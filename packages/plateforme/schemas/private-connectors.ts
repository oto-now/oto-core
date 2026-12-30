// Les échanges de l'écran qui crée un connecteur privé (« Connecteur personnalisé »,
// `docs/conception/connecteurs-prives.md` § Création à l'écran) : la source d'un document OpenAPI, le brouillon que la
// personne relit, et ce que chaque porte rend. Sans ce module, l'écran et la porte tiendraient chacun leur forme. Un
// brouillon garde sa forme libre là où la validation du service nomme mieux un problème qu'un schéma : elle les rend tous.
import * as z from "zod/v4"

/** Au plus, en octets, un document OpenAPI, lu à une adresse ou donné par la personne. */
export const OPENAPI_DOCUMENT_BYTES_MAX = 5 * 1024 * 1024

const namespaceSchema = z.string().trim().min(1).max(63)
/** La version dont part une écriture ; `null` : un connecteur neuf. */
const baseSchema = z.number().int().min(1).nullable()

/** D'où vient le document : son adresse, ou son texte. `namespace` : le connecteur dont c'est une nouvelle version. */
export const privateConnectorSourceSchema = z.union([
  z.strictObject({ url: z.string().trim().min(1).max(2000), namespace: namespaceSchema.optional() }),
  z.strictObject({ text: z.string().min(1).max(OPENAPI_DOCUMENT_BYTES_MAX), namespace: namespaceSchema.optional() }),
])
export type PrivateConnectorSource = z.infer<typeof privateConnectorSourceSchema>

/** Ce que la personne a relu : le service en fait une définition entière, puis la juge comme toute autre. */
export const privateConnectorDraftSchema = z.strictObject({
  namespace: namespaceSchema,
  label: z.string().max(500),
  base_url: z.string().trim().max(2000),
  api_version: z.string().max(500),
  /** Les conditions du service : leur adresse, ou pourquoi il n'y en a pas ; absentes : celles de la version servie, s'il y en a. */
  terms: z.union([z.strictObject({ url: z.string().trim().max(2000) }), z.strictObject({ none: z.enum(["open_data", "no_terms", "not_found"]) })]).optional(),
  auth: z.record(z.string(), z.unknown()),
  /** Comment une liste s'écrit dans l'adresse d'un appel ; absent : aucune fonction n'en envoie. */
  query_arrays: z.enum(["repeat", "brackets", "comma"]).optional(),
  functions: z.array(z.record(z.string(), z.unknown())).max(500),
})
export type PrivateConnectorDraft = z.infer<typeof privateConnectorDraftSchema>

/** Le contrôle à blanc et l'enregistrement reçoivent la même chose : rien d'un contrôle passé ne sert à enregistrer. */
export const privateConnectorWriteSchema = z.strictObject({ draft: privateConnectorDraftSchema, base: baseSchema })
export type PrivateConnectorWrite = z.infer<typeof privateConnectorWriteSchema>

/** Le retour à une version passée ; `base` : la version servie que la personne a sous les yeux. */
export const privateConnectorRestoreSchema = z.strictObject({ version: z.number().int().min(1), base: z.number().int().min(1) })
export type PrivateConnectorRestore = z.infer<typeof privateConnectorRestoreSchema>

/** Un problème d'une définition : son code, sa place (`functions.0.examples`), son message technique. */
export type ConnectorProblem = { code: string; path: string; message: string; rule?: string }

/** Une fonction proposée par un document, ou déjà servie. */
export type ProposedFunction = {
  /** La fonction au format des connecteurs, telle que le brouillon la renvoie. */
  definition: Record<string, unknown>
  /** `new` : hors du connecteur servi ; `served` : la même ; `changed` : le document en change l'appel ; `absent` : servie, pas retrouvée dans le document. */
  state: "new" | "served" | "changed" | "absent"
  /** Cochée d'office : une lecture sans problème, ou une fonction déjà servie. */
  checked: boolean
  /** Ce que la fonction servie attend, quand le document le change : de quoi dire les paramètres ajoutés, retirés, réécrits. */
  servedInput?: Record<string, unknown>
  /** Son exemple a été composé d'après son schéma, faute d'exemple dans le document. */
  exampleComposed: boolean
  /** Ses problèmes, leur place comptée depuis la fonction. */
  problems: ConnectorProblem[]
}

/** Une opération du document que l'écran ne propose pas ; `method` vaut `*` pour un chemin entier. */
export type SkippedOperation = { path: string; method: string; code: string }

/** Ce que l'écran propose d'après un document ; `base` : la version servie dont part une nouvelle version. */
export type PrivateConnectorProposal = {
  draft: Omit<PrivateConnectorDraft, "functions">
  /** L'application demande un accord avant de brancher un compte : les conditions du service sont à dire. */
  termsAsked: boolean
  base: number | null
  problems: ConnectorProblem[]
  functions: ProposedFunction[]
  skipped: SkippedOperation[]
  /** Toutes les opérations écartées ; `skipped` n'en montre que les premières. */
  skippedTotal: number
}

/** Comment on se connecte : sans rien, par une clé, ou chacun avec son compte. */
export type PrivateConnectionMode = "none" | "key" | "consent"
/** Une adresse qui reçoit quelque chose d'une connexion ; `role` nul : la clé. */
export type PrivateConnectorHost = { role: "token" | "authorize" | "api" | "identity" | null; host: string }

/** Ce qu'une définition acceptée changerait. */
export type PrivateConnectorChanges = {
  added: string[]
  removed: string[]
  changed: string[]
  /** Les champs du connecteur qui changent (`label`, `base_url`, `auth`). */
  connector: string[]
  /** Le nom de celles qui écrivent, parmi toutes. */
  writes: string[]
  /** Ses fonctions, et celles qui n'écrivent pas. */
  functions: number
  reads: number
  mode: PrivateConnectionMode
  hosts: PrivateConnectorHost[]
  /** Une adresse ou un mode de connexion change : les comptes à reconnecter. */
  origin: { from: PrivateConnectorHost[]; to: PrivateConnectorHost[]; accounts: number; modeChanged: boolean } | null
  /** L'adresse du jeton change sur le même hôte : rien n'est redemandé. */
  tokenAddress: { from: string; to: string } | null
  /** L'état de l'application OAuth une fois la version servie ; `null` sans consentement. */
  application: "missing" | "stale" | "ready" | null
}

/** Un contrôle à blanc : des problèmes, ou ce qui changerait. Rien n'est écrit. */
export type PrivateConnectorVerdict = { problems: ConnectorProblem[]; changes: PrivateConnectorChanges | null }

/** Un connecteur privé dans la liste de l'équipe plateforme. */
export type PrivateConnectorSummary = { key: string; namespace: string; label: string; version: number; savedAt: string; removedAt: string | null; functions: number }

/** Ce qu'a donné un enregistrement ou un retour, et ce qu'il faut pour s'y connecter ensuite. */
export type PrivateConnectorWritten =
  | { kind: "refused"; problems: ConnectorProblem[] }
  | {
      kind: "saved" | "unchanged"
      connector: PrivateConnectorSummary
      mode: PrivateConnectionMode
      /** Les hôtes qui recevront la clé, ou ce que reçoit chaque adresse d'un consentement. */
      hosts: PrivateConnectorHost[]
      /** L'adresse de retour à déclarer chez le tiers ; `null` sans consentement. */
      redirectUri: string | null
    }

/** La fiche d'un connecteur privé : ses fonctions servies et ses versions, de la plus récente à la plus ancienne. */
export type PrivateConnectorSheet = PrivateConnectorSummary & {
  baseUrl: string
  servedFunctions: { name: string; description: string; class: string; method: string; path: string }[]
  versions: { version: number; savedAt: string; restoredFrom: number | null; purgedAt: string | null }[]
}
