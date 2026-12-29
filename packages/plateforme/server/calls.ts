// `call` (E03-S04, ADR-002, ADR-003) : la seule porte vers les fonctions du catalogue. Dans l'ordre de
// la maquette : la fonction (nom normalisé, N6), son activation (H81), ses arguments (schéma strict),
// l'équipe porteuse (H84) et le compte (H83) d'E04-S01, le secret d'un compte réel d'un connecteur réel (H85 :
// refus d'un compte simulé ou sans secret), le récapitulatif d'une fonction sensible sans `confirm` (H86, N1), puis
// l'exécution, le secret déchiffré pour elle seule, et son compte-rendu (N4) ; une fonction longue est mise en file à la
// place (`jobs/queue.ts`), et l'exécutant de l'hôte la court plus tard par ici. Le service ne lit aucune table et ne
// décide aucun droit lui-même : les services qu'il orchestre décident avant leur requête, et il sert leurs refus tels
// quels (H123). Sans lui, `<p>_call` répond `unavailable_in_v1` et aucune fonction ne court.
//
// Repris de la maquette (`mcp-test/src/proto/services/call.ts` l. 27-56) : l'ordre, les textes « Unknown
// function … », « Invalid arguments for … Read the contract with … », « Nothing was sent. Show this … »,
// l'équipe rendue par la fonction qui prime. Retiré : « la première équipe qui a le droit » (→ E04-S01,
// H84) et `teams.connectors`. Repris d'Oto (`oto_mcp\middleware\error_envelope.py` l. 24-66) : un code
// stable, le même sur toutes les faces (H04) ; retiré : `retryable`, `hint` et l'enveloppe `data.oto`,
// comme le `confirm=<N>` et l'envoi d'essai d'`oto_mcp\capabilities\outreach.py` (H86).
import type { ReadNodeInput } from "../schemas"
import { ERP_VIEW_PREFIX } from "../schemas/views"
import { argumentNames, checkArguments } from "./catalog/arguments"
import type { CatalogFunction, FunctionContext, FunctionSummary } from "./catalog/define"
import { decide, runOnce, type Agreement, type Decision, type UseState } from "./confirm-use"
import { allValues, personalValues } from "./catalog/personal"
import { orgAssistantFunctions } from "./catalog/org-catalog"
import { admittedAs, fieldsReason, withFunction, type Refusal } from "./journal-refusal"
import { ACT_SUFFIX, actName, findFunction, isActive, isGesture, looksLikeFunction, NATIVE_CONNECTOR, runsByRead } from "./catalog/registry"
import { liveCredential } from "./connectors/account-secret"
import { connectRefusal } from "./connectors/connect-link"
import type { AccountCredential } from "./connectors/auth"
import { isKeylessConnector } from "./connectors/keyless"
import { connectorBarrier, paidByHostKey } from "./connectors/adoption"
import { isSimulatedConnector, modeLabel } from "./connectors/modes"
import { resolveAccount, runningTeam, type ResolvedAccount, type RunningTeam } from "./connectors/resolution"
import type { PlatformDb } from "./db"
import { connectorScopeFor } from "./private-connectors/served"
import { issuesText, PlatformError } from "./errors"
import type { Identity } from "./identity"
import type { Dictionary } from "./pseudonym/dictionary"
import { pseudonymizedText } from "./pseudonym/gate"
import { resolvedCallArguments } from "./pseudonym/inputs"
import { withEntityTokens } from "./pseudonym/outputs"
import { enqueueJob, JOB_READ, queuedText } from "./jobs/queue"
import { RETRY_AFTER_S } from "./jobs/trigger"
import type { ToolOutput } from "./tool-output"

/**
 * L'entrée de `call` sans `ctx` (H22). Tenue ici, `server/` n'important pas `mcp/` (architecture § 3) :
 * la ligne `call` de la porte y passe l'entrée validée par le schéma d'E03-S01, et un test de types
 * (`mcp-call.test.ts`, N10) refuse tout écart entre les deux, champ ajouté au schéma compris.
 */
export type CallInput = {
  function: string
  arguments?: Record<string, unknown>
  /** `true`, ou le `confirm_token` du récapitulatif (`confirm-token.ts`). */
  confirm?: boolean | string
  team?: string
  account?: string
}

/**
 * Ce que l'appel a établi pour sa ligne de journal, rempli à mesure (AC16, N7) : la porte le garde
 * quand l'appel échoue ensuite. Vide tant que le refus précède le choix de l'équipe ; `outcome` : la
 * marque posée sur le compte par l'échec (`account_marked`), ou sa pose qui a échoué (`account_mark_failed`) ;
 * `lentBy` : la personne qui a partagé le compte personnel servi ; `personal` : les valeurs des arguments marqués
 * « donnée personnelle », que la ligne retire, posées dès la fonction connue.
 */
export type CallTrace = Pick<ToolOutput, "teamId" | "accountId" | "outcome" | "lentBy" | "personal" | "confirmed"> & {
  /** Tant que l'entrée n'est pas admise : ce que la ligne d'un refus garde (`journal-refusal.ts`) ; posé par la porte, dit admis ici. */
  refusal?: Refusal
}

/** L'équipe sous laquelle l'appel court (F8), telle que ses données la rendent. */
export type CallTeam = { slug: string; name: string }

/**
 * À qui est le compte servi (`droits-d-acces.md` § Partage d'un compte de connecteur, l'équivalent du `lent_by` d'oto 1) :
 * l'organisation, une équipe (« team Ventes »), ou une personne, l'appelant (`yours`) ou celle qui le lui a partagé.
 */
export type CallAccountOwner = { kind: "org" | "team"; description: string } | { kind: "user"; userId: string; name: string; yours: boolean }

/** Le compte d'une fonction de connecteur, son mode (F5) et à qui il est, tels que les données de l'appel le rendent. */
export type CallAccount = { id: string; label: string; mode: ResolvedAccount["mode"]; owner: CallAccountOwner }

/**
 * Données en champs d'un `call` (F7) : la fonction, l'équipe, le compte d'une fonction de connecteur, puis le résultat
 * de l'exécution, le récapitulatif d'une fonction sensible appelée sans `confirm` (H86), où rien n'a couru, ou le
 * travail d'une fonction longue mis en file (`fonctions-longues.md`), à relever par `job.read`. `confirm_token` : le jeton
 * qui confirme ce récapitulatif sur la porte MCP, quand l'hôte a posé la clé de son coffre ; `already_confirmed` : un appel
 * identique confirmé dans l'heure, et ce qu'il est devenu.
 */
export type CallData = { function: string; team: CallTeam | null; account?: CallAccount } & (
  | { status: "needs_confirmation"; summary: Record<string, unknown>; already_confirmed?: { state: UseState; at: string }; confirm_token?: string }
  | { status: "queued"; job: string; retry_after_s: number }
  | { status?: never; result: Record<string, unknown> }
)

/** Ce que rend `runCall` : une sortie d'outil aux données d'un `call` et à ses suites proposées. */
export type CallOutput = ToolOutput & { data: CallData; nextActions: string[] }

export type CallDeps = {
  db: PlatformDb
  identity: Identity
  /** Code `ctx` validé par la garde de la porte (H27) : dernière procédure (H84) et provenance (N9). */
  ctxCode: string | null
  /** Client MCP du même `ctx` (`ctx.host`), pour la provenance d'une écriture (E11-S01, AC-d2) ; facultatif. */
  ctxHost?: string | null
  /** Origine de l'adresse appelée (`https://acme.oto.cx`) : lien du tableau de bord d'un refus (AC8). */
  origin: string
  /** Jeton vérifié de la requête, passé au contexte des seules fonctions de l'ERP, qui s'exécutent sous lui (E08-S05, NH4, NH19). */
  accessToken?: string
  /** Connecteurs actifs de l'organisation, lus une fois pour la requête (`McpDeps`, E04-S01 N27). */
  activeConnectors: () => Promise<ReadonlySet<string>>
  /**
   * Le catalogue (défaut : `orgAssistantFunctions()`, ce que l'assistant voit dans l'organisation, API de son hôte comprise ; `callFunction` passe `catalogFunctions()`,
   * fonctions réservées au serveur comprises). Les tests passent leurs fonctions : sans elles, la matrice des classes ne
   * se teste pas, faute de fonction de lecture ou native en V1 avant E07.
   */
  functions?: readonly CatalogFunction[]
  trace?: CallTrace
  /**
   * Appelée juste avant un geste (`isGesture`), une fois ses contrôles passés et son accord donné : la porte écrit sa ligne
   * « commencé » (`journal-started.ts`), et lève quand elle ne s'écrit pas : rien ne part. L'exécutant des travaux n'en
   * passe pas : la file garde déjà l'envoi (`beforeSend`) et son issue.
   */
  begin?: () => Promise<void>
  /**
   * Le dictionnaire de l'organisation quand le MCP résout des jetons : les jetons des arguments se résolvent par lui. Il
   * vient aussi d'une organisation éteinte (`enabled`) dont l'assistant renvoie un jeton reçu plus tôt.
   */
  dictionary?: Dictionary | null
  /** Vrai quand la porte MCP pseudonymise ce qui part : les champs déclarés (`output.entityFields`) deviennent des jetons. */
  gated?: boolean
  /**
   * L'exécution d'un travail en tâche de fond par l'exécutant (`jobs/runner.ts`) : la fonction longue court au lieu
   * d'être mise en file ; `beforeSend` marque le travail envoyé juste avant l'appel au tiers (il lève quand le bail est
   * perdu : rien ne part), `answered` reçoit les réponses JSON d'un appel réussi.
   */
  job?: { beforeSend(): Promise<void>; answered(answers: readonly unknown[]): void }
  /**
   * Vrai sur la porte MCP : une fonction sensible n'y court que sur le `confirm_token` de son récapitulatif quand l'hôte a
   * posé la clé de son coffre, une fois par jeton (`confirm-use.ts`). Faux pour le serveur de l'hôte (`callFunction`) et l'exécutant des
   * travaux, appelants de confiance qui gardent `confirm: true`.
   */
  confirmByToken?: boolean
}

const NOTHING_SENT = "Nothing was sent. Show this to the user and ask for explicit approval, then call again with confirm: true."

/** La consigne d'un récapitulatif qui porte son jeton : le même appel, `confirm` posé au jeton. */
function nothingSentUntil(token: string): string {
  return `Nothing was sent. Show this to the user and ask for explicit approval, then call again with the same arguments and confirm: "${token}".`
}

/**
 * Refus d'une fonction dont le connecteur est bloqué par un administrateur (AC2 ; ouvert par défaut, un connecteur
 * déclaré n'est jamais refusé ici) : l'adresse de la connexion (`connectRefusal`, `connector_off`), qui le rouvre puis
 * connecte, à ouvrir par l'appelant s'il administre l'organisation, sinon à transmettre aux administrateurs nommés.
 */
async function notEnabled(deps: Pick<CallDeps, "db" | "identity" | "origin">, fn: CatalogFunction): Promise<PlatformError> {
  const said = `Function ${fn.name} is not enabled at ${deps.identity.org.name}: an administrator blocked the ${fn.connector} connector.`
  return connectRefusal(deps, { reason: "connector_off", connector: fn.connector, said })
}

/**
 * Refus d'une fonction d'un connecteur payé par la clé de l'hôte que nul administrateur n'a encore adopté : l'adresse de
 * la connexion (`connectRefusal`, `connector_off`), qui l'adopte, à transmettre aux administrateurs nommés.
 */
async function notAdopted(deps: Pick<CallDeps, "db" | "identity" | "origin">, fn: CatalogFunction): Promise<PlatformError> {
  const said = `Function ${fn.name} is not enabled at ${deps.identity.org.name}: the ${fn.connector} connector runs on this application's key and an administrator adopts it first.`
  return connectRefusal(deps, { reason: "connector_off", connector: fn.connector, said })
}

/**
 * Arguments validés par le schéma strict de la fonction (AC3), Zod ou JSON Schema d'un connecteur décrit : chaque
 * problème par son chemin, 20 au plus.
 */
function checkedArguments(fn: CatalogFunction, args: Record<string, unknown>, prefix: string, trace: CallTrace): Record<string, unknown> {
  const checked = checkArguments(fn.schema, args)
  if (checked.success) return checked.data
  if (trace.refusal) trace.refusal = { ...trace.refusal, reason: fieldsReason(checked.issues, argumentNames(fn.schema)) }
  throw new PlatformError(
    "invalid_arguments",
    `Invalid arguments for ${fn.name}: ${issuesText(checked.issues)}. Read the contract with ${prefix}_read {"path": "${fn.name}"}.`,
  )
}

/**
 * Équipe de la ligne de journal (fiche D38, option A) : une équipe de la personne, sinon aucune ; le
 * responsable d'une équipe dont elle n'est pas membre ne lit pas les arguments de ses appels.
 */
function journalTeam(identity: Identity, teamId: string | null | undefined): string | null {
  return teamId && identity.teams.some((team) => team.id === teamId) ? teamId : null
}

/**
 * Suites proposées (H87, N3) : `next` rendu par l'exécution, sinon celui de la fonction, sans fonction
 * sensible (`mcp-patterns.md § 3`), inactive ni absente du catalogue (aucune impasse, § 4).
 */
function nextActions(names: readonly string[], functions: readonly CatalogFunction[], active: ReadonlySet<string>): string[] {
  return names.filter((name) => {
    const next = findFunction(functions, name)
    return next !== null && next.class !== "sensitive" && isActive(next, active)
  })
}

/** À qui est le compte servi, pour les données de l'appel ; un compte personnel porte toujours son nom (`resolveAccount`). */
function accountOwner(identity: Identity, account: ResolvedAccount): CallAccountOwner {
  const { owner } = account
  if (owner.kind !== "user") return { kind: owner.kind, description: owner.description }
  // `resolveAccount` nomme toujours la personne d'un compte personnel servi : sans nom, le câblage est fautif.
  if (!owner.userId || account.ownerName === undefined) {
    console.error(`[platform] call: personal account ${account.id} served without its owner`)
    throw new PlatformError("internal", "Internal error.")
  }
  return { kind: "user", userId: owner.userId, name: account.ownerName, yours: owner.userId === identity.user.id }
}

/** La personne qui a partagé le compte personnel servi, s'il n'est pas à l'appelant. */
function lender(owner: CallAccountOwner): Extract<CallAccountOwner, { kind: "user" }> | null {
  return owner.kind === "user" && !owner.yours ? owner : null
}

/** Données en champs (F7) : la fonction, l'équipe de l'appel, et le compte d'une fonction de connecteur et son propriétaire (AC4, AC13). */
function callData(identity: Identity, fn: CatalogFunction, team: RunningTeam | null, account: ResolvedAccount | undefined): Pick<CallData, "function" | "team" | "account"> {
  return {
    function: fn.name,
    team: team ? { slug: team.slug, name: team.name } : null,
    ...(account ? { account: { id: account.id, label: account.label, mode: account.mode, owner: accountOwner(identity, account) } } : {}),
  }
}

/**
 * Dernières lignes du compte-rendu d'une fonction de connecteur (N4) : l'équipe de l'appel (F8), le compte et son mode
 * (F5) ; puis, quand le compte est celui d'une autre personne, à qui il est.
 */
function accountLines(team: RunningTeam | null, account: CallAccount): string[] {
  const lent = lender(account.owner)
  return [
    `${team ? `Team ${team.name}` : "No team"} · account « ${account.label} » (${modeLabel(account.mode)}).`,
    ...(lent ? [lentLine(account.label, lent.name)] : []),
  ]
}

/** « Account « Mail Claire » belongs to Claire Morel, who shared it with you. » */
function lentLine(label: string, name: string): string {
  return `Account « ${label} » belongs to ${name}, who shared it with you.`
}

/**
 * Le récapitulatif d'une fonction sensible, sans rien exécuter. Une fonction sensible sans `summarize` ne court jamais
 * sans accord : câblage fautif.
 */
async function summaryOf(fn: CatalogFunction, context: FunctionContext, args: Record<string, unknown>): Promise<FunctionSummary> {
  if (!fn.summarize) {
    console.error(`[platform] call: sensitive function ${fn.name} has no summarize`)
    throw new PlatformError("internal", "Internal error.")
  }
  // Arguments validés par `fn.schema` : le type commun du catalogue les efface en `never`.
  return fn.summarize(context, args as never)
}

/** Le texte montré avant l'accord : le récapitulatif, l'équipe, puis à qui est le compte d'une autre personne. */
function shownText(summary: FunctionSummary, team: RunningTeam | null, account: CallAccount | undefined): string {
  // Le compte d'une autre personne se dit avant l'accord : l'utilisateur sait au nom de qui il agirait.
  const lent = account ? lender(account.owner) : null
  return [summary.text, ...(team ? [`Team: ${team.name}`] : []), ...(account && lent ? [lentLine(account.label, lent.name)] : [])].join("\n")
}

/**
 * Récapitulatif d'une fonction sensible appelée sans accord (H86, N1) : un résultat, pas une erreur,
 * et rien d'exécuté ; `token`, le jeton qui le confirme, dit dans sa consigne ; `earlier`, l'appel identique déjà confirmé.
 */
function confirmationRequest({ text, summary, token, earlier }: Extract<Decision, { confirmed: false }>) {
  return {
    text: [text, "", token ? nothingSentUntil(token) : NOTHING_SENT].join("\n"),
    summary: summary.data ?? {},
    ...(earlier ? { already_confirmed: earlier } : {}),
    ...(token ? { confirm_token: token } : {}),
  }
}

/**
 * Le refus d'une fonction inconnue. Appelée sous son nom simple, une fonction de connecteur qui engage ou détruit est
 * nommée sous son nom servi, `<connecteur>_act.<fonction>` ; elle ne court jamais sous l'autre.
 */
function unknownFunction(functions: readonly CatalogFunction[], name: string, prefix: string): PlatformError {
  const served = actName(name.trim().toLowerCase())
  const engaging = served === null ? null : findFunction(functions, served)
  if (engaging) {
    return new PlatformError("not_found", `Unknown function ${name}: it engages or destroys, so it is served as ${engaging.name}. Call ${engaging.name}.`)
  }
  return new PlatformError("not_found", `Unknown function ${name}. Use ${prefix}_find with type function.`)
}

const MARK_OUTCOMES = { marked: "account_marked", lifted: "account_mark_lifted", mark_failed: "account_mark_failed", lift_failed: "account_mark_lift_failed" } as const

/** Ce que l'appel a fait de la marque de son compte, pour sa ligne de journal (`args._outcome`) ; vide : rien. */
function markOutcome(credential: AccountCredential | undefined): Record<string, number> {
  const effect = credential?.mark?.effect
  return effect ? { [MARK_OUTCOMES[effect]]: 1 } : {}
}

/** Un refus qui a marqué le compte le dit à la ligne de l'échec. */
const rethrowMarked = (trace: CallTrace, credential: AccountCredential | undefined) => (error: unknown): never => {
  const marked = markOutcome(credential)
  if (Object.keys(marked).length > 0) trace.outcome = marked
  throw error
}

/** Le texte tel que l'assistant le lit, sous le dictionnaire de la requête. */
const pseudonymizerOf = (dictionary: Dictionary) => (text: string): string => pseudonymizedText(dictionary, text)

/**
 * `call` : fonction, activation, arguments, équipe, compte, puis récapitulatif (sensible sans
 * `confirm`) ou exécution. Chaque refus est levé tel que le service qui le décide l'a écrit ; `trace`
 * garde l'équipe et le compte établis avant lui. `confirm` ne sert qu'aux fonctions sensibles (N2).
 */
export async function runCall(deps: CallDeps, input: CallInput): Promise<CallOutput> {
  const { db, identity } = deps
  const prefix = identity.org.prefix
  const functions = deps.functions ?? (await orgAssistantFunctions(db, identity, [input.function]))
  const fn = findFunction(functions, input.function.trim().toLowerCase())
  const trace: CallTrace = deps.trace ?? {}
  // Avant que ses arguments soient admis, une valeur peut être à une autre place que la sienne (nom simple d'une fonction
  // qui engage, argument mal nommé) : un refus n'en garde aucune au journal, seulement les noms que la fonction déclare.
  trace.personal = allValues(input.arguments ?? {})
  if (!fn) {
    if (trace.refusal) trace.refusal = { ...trace.refusal, reason: "Unknown function." }
    throw unknownFunction(functions, input.function, prefix)
  }
  if (trace.refusal) trace.refusal = withFunction(trace.refusal, { name: fn.name, declared: argumentNames(fn.schema) }, input.arguments)
  const active = await deps.activeConnectors()
  if (!isActive(fn, active)) throw await notEnabled(deps, fn)
  // Payé par la clé de l'hôte : visible, mais appelable seulement une fois adopté par un administrateur.
  if (fn.origin === "connecteur" && paidByHostKey(fn.connector) && (await connectorBarrier(db, identity, fn.connector))) throw await notAdopted(deps, fn)
  // Les jetons de l'assistant (pseudonymisation) : résolus avant le contrôle du schéma, qui attend un identifiant.
  const received = deps.dictionary ? await resolvedCallArguments({ db, identity, dictionary: deps.dictionary }, fn, input.arguments ?? {}) : (input.arguments ?? {})
  const args = checkedArguments(fn, received, prefix, trace)
  // Les arguments admis, chaque valeur est à sa place : seules les places marquées restent hors du journal.
  const personal = personalValues(fn, input.arguments ?? {})
  trace.personal = personal.length > 0 ? personal : undefined
  trace.refusal = admittedAs(trace.refusal, "function")
  const tablePath = fn.connector === NATIVE_CONNECTOR && typeof args.table === "string" ? args.table : undefined
  const team = await runningTeam(db, identity, { fn, team: input.team, tablePath, ctxCode: deps.ctxCode })
  trace.teamId = journalTeam(identity, team?.id)
  // Un connecteur sans clé (`auth: none`, open data) s'appelle sans compte : aucun n'est résolu. Celui d'un connecteur
  // privé se lit dans la vue de l'organisation.
  const keyless = fn.origin === "connecteur" && isKeylessConnector(fn.connector, await connectorScopeFor(db, identity, fn.connector))
  const account =
    fn.origin === "connecteur" && !keyless
      ? await resolveAccount(db, identity, { fn, team, account: input.account, origin: deps.origin })
      : undefined
  trace.accountId = account?.id ?? null
  const data = callData(identity, fn, team, account)
  trace.lentBy = data.account ? (lender(data.account.owner)?.userId ?? null) : null
  // Un connecteur réel ne court que sur un compte réel qui a son secret, ses champs et ses réglages (H85), refusé avant
  // la fonction ; un connecteur simulé (`mail`) garde lui-même ses comptes simulés.
  const openCredential = account && !isSimulatedConnector(fn.connector) ? await liveCredential({ db, identity, origin: deps.origin }, account, { connector: fn.connector, origin: fn.privateConnector?.origin ?? null }, "call") : undefined
  const context: FunctionContext = {
    db,
    identity,
    account,
    ctx: deps.ctxCode,
    host: deps.ctxHost ?? null,
    origin: deps.origin,
    accessToken: fn.origin === "erp" ? deps.accessToken : undefined,
    ...(deps.dictionary ? { pseudonymized: pseudonymizerOf(deps.dictionary) } : {}),
    ...(deps.job ? { answered: deps.job.answered } : {}),
  }
  const journal = { target: fn.name, teamId: trace.teamId, accountId: trace.accountId, lentBy: trace.lentBy, personal: trace.personal }
  let agreement: Agreement | null = null
  if (fn.class === "sensitive") {
    const binding = { userId: identity.user.id, orgId: identity.org.id, function: fn.name, teamId: team?.id ?? null, accountId: account?.id ?? null, args }
    const decided = await decide({ db, byToken: deps.confirmByToken === true, reads: fn.readsBeforeConfirm === true }, input.confirm, binding, async () => {
      // Le secret du compte, pour les seules lectures que la fonction fait chez le service avant l'accord.
      const reader = fn.readsBeforeConfirm ? await openCredential?.() : undefined
      const summary = await summaryOf(fn, { ...context, credential: reader }, args).catch(rethrowMarked(trace, reader))
      return { summary, text: shownText(summary, team, data.account), served: data }
    })
    // Ce que la ligne de journal garde en `confirm` : l'accord, jamais le jeton envoyé.
    trace.confirmed = decided.confirmed
    if (!decided.confirmed) {
      // Le récapitulatif répond déjà : rien à confirmer, donc aucun jeton.
      if (decided.summary.settled) return { text: decided.summary.text, data: { ...data, result: decided.summary.data ?? {} }, nextActions: [], ...journal, confirmed: false }
      const { text, ...asked } = confirmationRequest(decided)
      return { text, data: { ...data, status: "needs_confirmation", ...asked }, nextActions: [], ...journal, confirmed: false, whole: true, ...(decided.summary.source ? { source: decided.summary.source } : {}) }
    }
    agreement = decided.agreement
  }
  // Une fonction longue confirmée par un jeton : le jeton pris, l'appel se met en file comme celui d'un appelant de
  // confiance, sur l'équipe et le compte du récapitulatif. Inscrit avant la prise, comme plus bas : sans sa ligne, rien n'est pris.
  if (agreement && fn.background && !deps.job) {
    const trusted: CallInput = { ...input, confirm: true, ...(team ? { team: team.slug } : {}), ...(account ? { account: account.id } : {}) }
    if (isGesture(fn)) await deps.begin?.()
    return runOnce({ db, origin: fn.origin }, agreement, "queued", () => runCall({ ...deps, functions, confirmByToken: false, begin: undefined }, trusted))
  }
  // Une fonction longue se met en file, après les mêmes contrôles ; seul l'exécutant la court (`deps.job`).
  if (fn.background && !deps.job) {
    const request = { function: fn.name, background: fn.background, args, teamSlug: team?.slug ?? null, journalTeamId: trace.teamId ?? null }
    if (isGesture(fn)) await deps.begin?.()
    const queued = await enqueueJob(db, identity, { ...request, accountId: account?.id ?? null, ctx: deps.ctxCode, origin: deps.origin })
    const text = queuedText(fn.name, queued)
    return {
      text: data.account ? [text, ...accountLines(team, data.account)].join("\n") : text,
      data: { ...data, status: "queued", job: queued.job, retry_after_s: RETRY_AFTER_S },
      nextActions: nextActions([JOB_READ], functions, active),
      ...journal,
      ...(trace.confirmed ? { confirmed: true } : {}),
      job: queued.job,
    }
  }
  // Le secret ne va qu'à `run`, déchiffré au dernier moment : jamais au récapitulatif, ni au journal, ni au texte.
  const credential = openCredential ? await openCredential() : undefined
  if (isGesture(fn)) await deps.begin?.()
  // Un travail en tâche de fond : marqué envoyé juste avant l'appel ; un bail perdu lève, et rien ne part.
  await deps.job?.beforeSend()
  // Arguments validés par `fn.schema` : le type commun du catalogue les efface en `never`.
  const ran = await runOnce({ db, origin: fn.origin }, agreement, "done", () => fn.run({ ...context, credential }, args as never)).catch(rethrowMarked(trace, credential))
  // Pour l'assistant seulement (le dictionnaire ne vient que du MCP) : les champs déclarés deviennent des jetons.
  const entityFields = fn.output?.entityFields
  const output = deps.gated && deps.dictionary && entityFields ? { ...ran, ...withEntityTokens(deps.dictionary, ran, entityFields) } : ran
  const outcome = { ...output.outcome, ...markOutcome(credential) }
  return {
    text: data.account ? [output.text, ...accountLines(team, data.account)].join("\n") : output.text,
    data: { ...data, result: output.data ?? {} },
    nextActions: nextActions(output.next ?? fn.next ?? [], functions, active),
    ...journal,
    ...(trace.confirmed ? { confirmed: true } : {}),
    // L'équipe rendue par la fonction prime (N8) : un tableau suivi par un ancien chemin (E07-S02).
    teamId: output.teamId === undefined ? journal.teamId : journalTeam(identity, output.teamId),
    // Ce que la fonction a fait, pour sa ligne de journal (E11-S02, AC-h2), et la marque du compte levée.
    ...(Object.keys(outcome).length > 0 ? { outcome } : {}),
    // La vue du widget, dont les données sont déjà en `result` : celle que rend la fonction, sinon la vue de l'ERP
    // qu'elle déclare (story widgets-dans-la-conversation).
    ...(output.view ? { view: output.view } : fn.view ? { view: `${ERP_VIEW_PREFIX}${fn.view}` as const } : {}),
  }
}

/** Ce que `read` ajoute à sa lecture pour exécuter une fonction de pure lecture (`outils-mcp.md` § Lire et engager). */
export type ReadRunFields = Pick<CallInput, "arguments" | "team" | "account">

/** Vrai quand une entrée de `read` demande d'exécuter sa fonction : `arguments`, `team` ou `account` donné. */
export function asksToRun(input: ReadRunFields): boolean {
  return input.arguments !== undefined || input.team !== undefined || input.account !== undefined
}

/** Les champs de lecture d'un nœud qu'une exécution par `read` n'admet pas. */
const NODE_READ_FIELDS = ["id", "file", "section", "outline", "since_revision", "draft", "cursor", "refs"] as const

/** L'entrée de `call` d'une exécution par `read` : un nom de fonction en `path`, `arguments` donné, aucun champ de lecture d'un nœud. */
function readCallInput(input: ReadNodeInput & ReadRunFields, prefix: string): CallInput {
  const path = input.path
  if (path === undefined || !looksLikeFunction(path)) {
    throw new PlatformError("invalid_arguments", `arguments, team and account run a function: give its name as path, e.g. table.rows. To read a page, leave them out.`)
  }
  const extra = NODE_READ_FIELDS.filter((field) => input[field] !== undefined)
  if (extra.length > 0) throw new PlatformError("invalid_arguments", `To run ${path}, give only path, arguments, team and account, not ${extra.join(", ")}.`)
  if (input.arguments === undefined) {
    throw new PlatformError("invalid_arguments", `team and account go with arguments: ${prefix}_read {"path": "${path}", "arguments": {}} runs ${path} without any.`)
  }
  return { function: path, arguments: input.arguments, ...(input.team !== undefined ? { team: input.team } : {}), ...(input.account !== undefined ? { account: input.account } : {}) }
}

/** Ce qui retient une fonction hors de `read`, dit au refus. */
function engages(fn: CatalogFunction): string {
  if (fn.class === "sensitive") return "it sends, deletes or pays"
  if (fn.class === "write") return "it writes"
  if ((fn.name.split(".")[0] ?? "").endsWith(ACT_SUFFIX)) return "it engages or destroys"
  if (fn.origin === "paquet") return "it does more than read"
  return "it is not marked as a free read with no effect"
}

/**
 * Le refus d'une fonction hors de `read` : rien n'a couru, et la commande `call` à lancer, mêmes arguments, équipe et
 * compte. Les valeurs des arguments n'y sont pas redites : le refus va au journal, qui retire les données personnelles.
 */
function notPureRead(fn: CatalogFunction, input: CallInput, prefix: string): PlatformError {
  const fields = [`"function": "${fn.name}"`, `"arguments": <the same arguments>`]
  if (input.team !== undefined) fields.push(`"team": ${JSON.stringify(input.team)}`)
  if (input.account !== undefined) fields.push(`"account": ${JSON.stringify(input.account)}`)
  return new PlatformError(
    "invalid_arguments",
    `${prefix}_read runs only functions that read and cost nothing; ${fn.name} is not one (${engages(fn)}). Nothing was run. Run it with ${prefix}_call {${fields.join(", ")}}.`,
  )
}

/**
 * `read` avec `arguments` (`outils-mcp.md` § Lire et engager) : une fonction de pure lecture (`runsByRead`) court par
 * `runCall`, avec tous ses contrôles ; toute autre est refusée avant tout contrôle, sans rien lancer, avec la commande
 * `call` à lancer. Un nom inconnu reçoit le refus de `call`.
 */
export async function runRead(deps: CallDeps, input: ReadNodeInput & ReadRunFields): Promise<CallOutput> {
  const prefix = deps.identity.org.prefix
  const call = readCallInput(input, prefix)
  const functions = deps.functions ?? (await orgAssistantFunctions(deps.db, deps.identity))
  const fn = findFunction(functions, call.function.trim().toLowerCase())
  if (fn && !runsByRead(fn)) {
    if (deps.trace?.refusal) deps.trace.refusal = { ...withFunction(deps.trace.refusal, { name: fn.name, declared: argumentNames(fn.schema) }, call.arguments), reason: "Not a function that read runs." }
    throw notPureRead(fn, call, prefix)
  }
  return runCall({ ...deps, functions }, call)
}
