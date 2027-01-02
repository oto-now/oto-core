// Forme commune d'une fonction du catalogue derrière `call` (H80, H81). Fichier à part du registre :
// les sources de fonctions (`table.*` E07-S01, `mail` simulé E04-S01, ERP E08-S05) en ont besoin, et
// le registre les importe ; sans lui, l'import serait circulaire.
//
// Repris de la maquette (`mcp-test/src/proto/functions/define.ts` l. 8-45) : classe, contrat,
// exemples, refus, `strictObject`. Ajouté : l'origine (H80) et la suite proposée (`next`, H87).
import type * as z from "zod/v4"
import type { ViewKind } from "../../schemas/views"
import type { AccountCredential } from "../connectors/auth"
import type { ResolvedAccount } from "../connectors/resolution"
import type { PlatformDb } from "../db"
import type { Identity } from "../identity"
import type { EntityFields } from "../pseudonym/outputs"
import type { JsonSchemaArguments } from "./arguments"

/** read : lecture ; write : écriture ; sensitive : envoie, supprime ou paie → deux temps (H86). */
export type FunctionClass = "read" | "write" | "sensitive"

/**
 * paquet : native ; erp : inscrite par l'hôte ; connecteur : fonction d'un connecteur, qui s'active par organisation
 * et court sur un compte résolu (H81, H83).
 */
export type FunctionOrigin = "paquet" | "erp" | "connecteur"

export type FunctionContext = {
  /**
   * La porte d'un assistant quand l'hôte déclare des personnes : un texte pseudonymisé comme l'assistant le lit. Un
   * filtre de `table.*` qui porte un jeton compare les cellules ainsi (`filters.ts`).
   */
  pseudonymized?: (text: string) => string
  db: PlatformDb
  identity: Identity
  /** Jeton vérifié de l'appelant (E08-S05, NH4), posé pour une fonction de l'ERP seule (NH19) : elle construit sur lui son client de l'ERP. */
  accessToken?: string
  /** Compte résolu (H83) d'une fonction de connecteur ; absent pour une fonction native ou ERP (E04-S01). */
  account?: ResolvedAccount
  /**
   * Le compte résolu ouvert : ses champs déchiffrés, ses réglages et son jeton, par `runCall` pour un compte réel d'un
   * connecteur réel, et pour `run` seul, ou pour `summarize` d'une fonction qui lit avant l'accord (`readsBeforeConfirm`) : le connecteur les pose dans sa requête au tiers, jamais
   * dans un texte, un log ou une erreur.
   */
  credential?: AccountCredential
  /** Code `ctx` de l'appel (E03-S04, N9) : la provenance d'une écriture faite par un assistant (ADR-011 § 2). */
  ctx?: string | null
  /** Client MCP de la conversation (`ctx.host`, `nom@version`), rangé dans la provenance d'une écriture (E11-S01, AC-d2) ; absent sans lui. */
  host?: string | null
  /** Origine de l'adresse appelée (`https://acme.oto.cx`) : lien d'un écran cité par un refus (E07-S02, AC17). */
  origin?: string
  /**
   * L'exécution d'un travail en tâche de fond (`jobs/runner.ts`) : reçoit les réponses JSON d'un appel réussi d'une
   * fonction décrite, où se lit sa quantité réglée ; absent hors d'un travail.
   */
  answered?: (answers: readonly unknown[]) => void
}

/**
 * Une fonction longue d'un connecteur décrit (`fonctions-longues.md`) : `call` la met en file au lieu de l'exécuter et
 * rend aussitôt son travail, que relève `job.read` ; l'exécutant de l'hôte (`runJobs`) la court sous son auteur.
 */
export type CatalogBackground = {
  /** Le délai de l'appel lui-même, file non comprise : le bail d'un travail y ajoute 30 secondes. */
  timeoutMs: number
  /** Les arguments qui portent un fichier en transit de l'appelant (`request.files`), vérifiés dès la mise en file. */
  files: readonly string[]
  /** Le pire cas de l'appel sur ses arguments validés (`costOf`) ; `null` sans coût. */
  worst: (args: Record<string, unknown>) => { quantity: number; unit: string } | null
  /** La quantité réglée d'un appel réussi, sur ses réponses JSON (`settledQuantity`) ; `null` sans coût. */
  settled: (args: Record<string, unknown>, answers: readonly unknown[]) => { quantity: number; unit: string; from: string } | null
}

/**
 * Récapitulatif d'une fonction sensible, montré avant l'accord : texte et données en champs (H26). `settled` : il répond
 * déjà à l'appel (une définition refusée) et rien n'attend un accord ; `call` le rend comme un résultat, sans jeton. `source` : où
 * retrouver ce qu'il montre chez le service, dit quand l'organisation masque des noms. `notCompared` : les arguments dont le
 * numéro n'a pas pu être comparé à celui du service ; l'appel ne court alors que sur l'accord donné à ce récapitulatif (`confirm-use.ts`).
 */
export type FunctionSummary = { text: string; data?: Record<string, unknown>; settled?: true; source?: SummarySource; notCompared?: readonly string[] }

/** Où retrouver chez le service ce que montre un récapitulatif : `place` (« Mail, draft_id d-1 »), et l'objet du message, en clair. */
export type SummarySource = { place: string; subject?: string }

export type FunctionOutput = {
  text: string
  data?: Record<string, unknown>
  /** Fonctions proposées ensuite ; les sensibles en sont retirées à la mise en forme (H87). */
  next?: string[]
  teamId?: string | null
  /**
   * Ce que l'exécution a fait, en nombres, pour la ligne de journal de l'appel (`args._outcome`) : le fil de
   * l'accueil le relit (E11-S02, AC-h2, HN-E11S02-16) ; `table.delete_rows` seule le pose.
   */
  outcome?: Record<string, number>
  /** La vue du widget qui rend `data` (`table`, `record`) ; `runCall` la recopie au résultat de `call`. */
  view?: ViewKind
}

/** Un schéma d'arguments strict : une clé inconnue (« filters » pour « filter ») est refusée. */
export type StrictSchema = z.ZodObject<z.core.$ZodShape, z.core.$strict>

/**
 * Contrôle propre à la fonction (E03-S06, R13), rejoué à la publication d'une procédure sur les
 * arguments d'un bloc `call` que son schéma accepte hors espaces réservés : `args` tels qu'écrits, un
 * espace réservé compris ; `isPlaceholder(chemin)` dit si la valeur à ce chemin en est un (règle 4,
 * `isPlaceholderValue`), jamais contrôlée. Rend les problèmes, en anglais et sans emplacement ; `[]`
 * sans problème. Contexte : la base et l'identité de qui publie, ou d'un simple lecteur de la procédure
 * (contrôle de l'écran, `checkProcedure`, dès le niveau 1) : `checkArgs` décide lui-même, par
 * `access.ts`, de ce qu'il lit et de ce que ses problèmes en montrent (`security-patterns.md § Droits
 * dans le service`).
 */
type CheckArgs = (
  context: Pick<FunctionContext, "db" | "identity">,
  args: Readonly<Record<string, unknown>>,
  isPlaceholder: (path: readonly PropertyKey[]) => boolean,
) => Promise<string[]>

export type CatalogFunction = {
  name: string
  connector: string
  class: FunctionClass
  origin: FunctionOrigin
  /** Anglais, première phrase = ce qu'elle fait. */
  description: string
  /** Zod strict (native, ERP) ou JSON Schema d'un connecteur décrit, validé et servi tel quel (`arguments.ts`). */
  schema: StrictSchema | JsonSchemaArguments
  examples: Record<string, unknown>[]
  refusals: string[]
  next?: string[]
  /** Une fonction de l'ERP : le nom de la vue de l'hôte qui rend `data` (`erp:<nom>`, story widgets-dans-la-conversation). */
  view?: string
  /**
   * Réservée au serveur de l'hôte (`pseudonymisation.md` § Les quatre primitives) : `callFunction` la court, l'assistant
   * ne la voit jamais (`assistantFunctions`) ; par le MCP, elle est inconnue.
   */
  serverOnly?: boolean
  /**
   * Réservée à l'équipe plateforme : `orgAssistantFunctions` et `visibleOrgFunctions` ne la servent qu'à elle
   * (`identity.isStaff`), et le catalogue sans personne (`assistantFunctions`) ne la cite jamais ; pour tout autre, elle
   * est inconnue. Le service décide le droit, ce champ ne règle que ce qui se voit.
   */
  staffOnly?: true
  /**
   * Une fonction de l'ERP : ses arguments d'entité (chemin pointé → sorte déclarée, `pseudonymisation.md` § Les jetons dans
   * les arguments) ; le jeton reçu de l'assistant y devient l'identifiant de l'entité.
   */
  entityArguments?: Readonly<Record<string, string>>
  /**
   * Une fonction de l'ERP : les champs de `data` qui nomment une entité déclarée (`pseudonymisation.md` § Les champs
   * déclarés) ; servis à l'assistant, ils deviennent le jeton de l'entité.
   */
  output?: { entityFields?: readonly EntityFields[] }
  /** Une fonction longue d'un connecteur décrit (`background: true`) : mise en file par `call`, jamais courue pendant l'appel. */
  background?: CatalogBackground
  /**
   * Une fonction d'un connecteur décrit marquée `free_read` par sa description (gratuite et sans effet, règle 28 de la
   * fabrique) : `read` peut l'exécuter (`runsByRead`). Sans elle, une fonction de connecteur ne court que par `call`.
   */
  freeRead?: true
  /**
   * Une fonction d'un connecteur décrit dont le coût dit une unité facturée (`spendsOnCall`) : chaque appel dépense sur le
   * compte qui la sert. Elle n'exige que le niveau de sa classe (`requiredAccountLevel`, `droits-d-acces.md` § Niveaux et
   * calcul) : le grand livre et le plafond bornent la dépense, pas le niveau. Jamais posée avec `freeRead`, que la
   * déclaration refuse avec un coût.
   */
  spends?: true
  /**
   * Si un compte sert la fonction au niveau d'accès qu'il garde (`accounts.access_level`, `null` : aucun), par l'accès qu'il
   * retient ; absent : tout compte la sert. Lu par la résolution d'un compte et par ce que la personne peut appeler.
   */
  servedAt?: (access: string | null, accessLevel: string | null) => boolean
  /**
   * Une fonction d'un connecteur privé (`private-connectors/served.ts`) : ce que le registre lirait de son connecteur
   * déclaré, que seule la vue de l'organisation connaît : sans clé (`auth: none`, aucun compte requis), sa description, et la liaison de la version qui
   * l'a déclarée (`origin`, `secretOrigin`) : à l'appel, un secret ne s'ouvre que pour elle (`liveCredential`).
   * Écarté, plus simple : passer la vue de l'organisation à `needsAccount` et à `connectorDescription`, qui la liraient
   * dans la vue au lieu de la fonction. Leurs appelants (`find`, `usable-accounts`, le classement) l'ont rarement sous la
   * main et la verraient entrer dans chaque signature, quand la fonction servie la porte déjà avec elle.
   */
  privateConnector?: { keyless: boolean; description: string | null; origin: string }
  run: (context: FunctionContext, args: never) => Promise<FunctionOutput>
  /** Fonctions sensibles : récapitulatif nominatif montré avant l'accord, sans rien exécuter. */
  summarize?: (context: FunctionContext, args: never) => Promise<FunctionSummary>
  /**
   * Une fonction décrite qui lit chez le service avant de demander l'accord (`confirm.reads`) : `summarize` reçoit alors le
   * secret du compte, et court aussi pour un appelant de confiance, à qui une condition non tenue refuse l'appel.
   */
  readsBeforeConfirm?: true
  checkArgs?: CheckArgs
}

/** Une fonction au schéma Zod (native, ERP), telle que la rend `defineFunction`. */
export type ZodCatalogFunction = CatalogFunction & { schema: StrictSchema }

/** Fonction typée par son schéma, effacée au type commun du catalogue. */
export function defineFunction<S extends StrictSchema>(fn: {
  name: string
  connector: string
  class: FunctionClass
  origin: FunctionOrigin
  description: string
  schema: S
  examples: z.input<S>[]
  refusals: string[]
  next?: string[]
  view?: string
  serverOnly?: boolean
  staffOnly?: true
  entityArguments?: Readonly<Record<string, string>>
  output?: { entityFields?: readonly EntityFields[] }
  run: (context: FunctionContext, args: z.output<S>) => Promise<FunctionOutput>
  summarize?: (context: FunctionContext, args: z.output<S>) => Promise<FunctionSummary>
  checkArgs?: CheckArgs
}): ZodCatalogFunction {
  // `run` et `summarize` reçoivent des arguments déjà validés par `schema` : leur type précis
  // s'efface ici au type commun du catalogue (`never`, jamais appelé sans validation).
  return fn as unknown as ZodCatalogFunction
}
