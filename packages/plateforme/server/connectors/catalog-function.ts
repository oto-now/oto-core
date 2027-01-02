// Une fonction d'un connecteur décrit telle que le moteur la court et que le catalogue de `call` la sert
// (`connecteurs-et-comptes.md` § Moteur des connecteurs décrits) : son tiers (délai, table d'erreurs), l'identité lue à
// une adresse, préparée comme une lecture ; au catalogue, origine `connecteur`, ses refus, son exécution par le moteur
// sous l'accès du compte de l'appel (§ Plusieurs accès), inscrite au grand livre sur la clé de l'hôte (`ledger.ts`). Tirée de `declaration.ts`, qui la prépare ; sans elle, chaque
// fonction redirait le compte et l'accès de l'appel.
import type { JsonSchemaArguments } from "../catalog/arguments"
import { declaredConnector } from "../catalog/connector-source"
import type { CatalogFunction, FunctionContext, FunctionSummary } from "../catalog/define"
import { servedName } from "../catalog/registry"
import { PlatformError } from "../errors"
import { accountAccess, type AccessView } from "./accesses"
import { backgroundTraits, servedDescription } from "./background-declaration"
import { spendsOnCall } from "./cost"
import type { ConnectorDefinition, ConnectorFunctionDefinition, ConnectorView } from "./definition"
import { describedSummary, runDescribed, type DescribedCall, type PreparedFunction } from "./engine"
import { notComparedLine, readBeforeConfirm, readSource, type CountedRead, type PreparedRead } from "./confirm-read"
import { errorTable } from "./error-table"
import type { ForwardRead } from "./forward-read"
import { keylessCall } from "./keyless"
import { ledgeredRun } from "./ledger"
import { callerTransitFiles } from "./multipart"
import { accountLevelOf, declaredLevels, servedAt } from "./levels"
import type { UserConsentAuth } from "./oauth-user"
import type { AddressSpec } from "./settings"
import { holderReadsLine, limitedSend, refuseSend } from "./send-limits"

/** Le tiers d'une fonction : le délai de la fonction s'il en déclare un, sinon celui du connecteur ; sa table d'erreurs ; si elle écrit. */
export function functionApi(definition: ConnectorView, fn: ConnectorFunctionDefinition): PreparedFunction["api"] {
  const writes = fn.class === "read" ? {} : { writes: true as const }
  return { label: definition.label, timeoutMs: fn.timeoutMs ?? definition.timeoutMs, errors: errorTable(definition, fn), rateLimit: definition.rateLimit, ...writes }
}

/**
 * L'identité lue à une adresse complète, préparée comme une lecture sans argument : un `GET` sur l'adresse, avec le
 * jeton d'accès, par le même moteur qu'une fonction (client HTTP, redirection refusée, délai et table
 * d'erreurs du connecteur, renouvellement sur un 401), et les paramètres fixes de l'identité (`query`). Elle n'entre pas
 * au catalogue : l'agent ne l'appelle jamais.
 */
export function identityAddress(definition: ConnectorView, auth: UserConsentAuth, address: AddressSpec, query?: { readonly [param: string]: string }): PreparedFunction {
  const fn: ConnectorFunctionDefinition = {
    name: `${definition.name}.identity`,
    connector: definition.name,
    class: "read",
    act: false,
    description: "Who consented, read at the identity address.",
    schema: { type: "object", additionalProperties: false, properties: {} },
    examples: [{ title: "Who consented", input: {} }],
    refusals: [],
    request: { method: "GET", path: "", pathParams: [], query: {}, body: {}, headers: {}, ...(query === undefined ? {} : { constants: { query } }) },
  }
  return { connector: definition, fn, api: functionApi(definition, fn), address, auth, cursorArgument: null }
}

/**
 * Les refus que `read` sert : ceux de la fonction, le compte (selon que ses accès se connectent par consentement, par
 * clé, ou les deux), puis la table du connecteur. `name` : le connecteur que nomme le refus du compte, comme le refus
 * d'un appel et le lien de connexion (la clé d'un connecteur privé) ; à défaut, le sien.
 */
export function refusalLines(definition: ConnectorDefinition, accesses: readonly AccessView[], fn: ConnectorFunctionDefinition, name: string = definition.name): string[] {
  // Sans clé (`auth: none`) : aucun compte, aucun refus de compte.
  const keyless = accesses.every((access) => access.view.auth.kind === "none")
  const consents = accesses.filter((access) => access.view.auth.kind === "oauth2_user").length
  const account =
    consents === accesses.length
      ? `No ${name} account connected for you, or one to connect again: each person connects their own, the refusal says how.`
      : consents === 0
        ? `No ${name} account you can use, or one without its secret: the refusal says whom to ask.`
        : `No ${name} account you can use, or one to connect again or without its secret: connect your own, or ask for one; the refusal says how.`
  return [
    ...fn.refusals.map((refusal) => `${refusal.code}: ${refusal.message}${typeof refusal.when === "number" ? ` (HTTP ${refusal.when})` : ""}`),
    ...(keyless ? [] : [account]),
    ...definition.errors.map((error) => `${error.code}: ${error.message}`),
  ]
}

/** Le compte de l'appel, résolu par `runCall` pour toute fonction d'origine `connecteur` : sans lui, câblage fautif. */
function describedCall(prepared: PreparedFunction, context: FunctionContext): DescribedCall {
  if (!context.account) {
    console.error(`[platform] call: ${prepared.fn.name} without a resolved account`)
    throw new PlatformError("internal", "Internal error.")
  }
  return { credential: context.credential, accountId: context.account.id, ...transit(prepared, context) }
}

/** Les fichiers en transit de l'appelant, quand la fonction en envoie ou en rend, et le relevé d'un travail en tâche de fond. */
function transit(prepared: PreparedFunction, context: FunctionContext): Pick<DescribedCall, "files" | "answered"> {
  const { request, output } = prepared.fn
  const files = request.files !== undefined || request.message?.attachments !== undefined || request.inlineFiles !== undefined || output?.file !== undefined
  return { ...(files ? { files: callerTransitFiles(context, prepared.fn.name) } : {}), ...(context.answered ? { answered: context.answered } : {}) }
}

/**
 * La fonction préparée pour l'accès du compte de l'appel (`null` : le seul d'un connecteur à un seul accès). Un compte
 * sans accès déclaré est refusé dès son ouverture (`liveCredential`, `accountAccess`) ; arrivé ici, câblage fautif.
 */
function preparedFor(byAccess: ReadonlyMap<string | null, PreparedFunction>, fn: ConnectorFunctionDefinition, context: FunctionContext): PreparedFunction {
  const account = context.account
  const prepared = account ? byAccess.get(account.access ?? null) : undefined
  if (prepared) return prepared
  const connector = declaredConnector(fn.connector)
  if (account && connector) accountAccess(connector, account)
  console.error(`[platform] call: ${fn.name} without a resolved account of a declared access`)
  throw new PlatformError("internal", "Internal error.")
}

/** Ce que le catalogue sert d'une fonction décrite : la fonction, préparée pour chaque accès, son schéma et ses refus. */
type ServedFunction = {
  connector: ConnectorDefinition
  fn: ConnectorFunctionDefinition
  byAccess: ReadonlyMap<string | null, PreparedFunction>
  schema: JsonSchemaArguments
  refusals: string[]
  /** Une fonction du même connecteur, telle que sa déclaration l'a préparée : ce que lit `confirm.reads`. */
  sibling: (name: string) => Pick<ServedFunction, "fn" | "byAccess" | "schema"> | undefined
}

/**
 * Court un appel de la fonction préparée, inscrit au grand livre quand il sort sur la clé de l'hôte : réservé, puis réglé.
 * Servi par l'hôte alors que le client avait son propre compte sous le niveau exigé, ou en erreur : la ligne le dit (`bypassMarked`).
 */
function counted({ connector: view, fn, api }: PreparedFunction, context: FunctionContext, { accountId }: DescribedCall): CountedRead {
  const clientKeyBypassed = context.account?.clientKeyBypassed === true
  return (args, run) => ledgeredRun({ identity: context.identity, accountId, view, fn, timeoutMs: api.timeoutMs, clientKeyBypassed }, args, run)
}

/**
 * L'appel d'une fonction qui transfère un message, avec ses deux lectures : du même connecteur, sur le même compte et le même
 * accès, chacune inscrite au grand livre comme un appel direct. Tel quel pour une autre fonction.
 */
function withForward({ fn, sibling }: ServedFunction, context: FunctionContext, call: DescribedCall): DescribedCall {
  const forward = fn.request.message?.forward
  if (!forward) return call
  const { credential, accountId, fetcher } = call
  const own: DescribedCall = { credential, accountId, ...(fetcher ? { fetcher } : {}) }
  const read = (name: string): ForwardRead => {
    const target = sibling(name)
    const prepared = target?.byAccess.get(context.account?.access ?? null)
    if (target && prepared) return { prepared, schema: target.schema, counted: counted(prepared, context, own) }
    console.error(`[platform] call: ${fn.name} reads ${name} first, which is not prepared for the access of the account`)
    throw new PlatformError("internal", "Internal error.")
  }
  return { ...call, forward: { message: read(forward.message.function), files: read(forward.files.function), call: own } }
}

/** Le récapitulatif d'une fonction décrite, suivi de ce que ses lectures (`confirm.reads`) trouvent chez le service ; en tête, tout numéro qu'elles n'ont pas pu comparer. */
async function summaryWithReads({ fn, byAccess, sibling }: ServedFunction, template: string, context: FunctionContext, args: Record<string, unknown>): Promise<FunctionSummary> {
  const summary = describedSummary(template, args)
  const reads = fn.confirm?.reads
  if (!reads) return summary
  const keyless = byAccess.get(null)?.auth.kind === "none"
  const access = keyless ? null : (context.account?.access ?? null)
  const prepared = reads.map((read): PreparedRead => {
    const target = sibling(read.function)
    const one = target?.byAccess.get(access)
    if (target && one) return { read, prepared: one, schema: target.schema }
    console.error(`[platform] call: ${fn.name} reads ${read.function} first, which is not prepared for the access of the account`)
    throw new PlatformError("internal", "Internal error.")
  })
  const call = keyless ? keylessCall(context.identity) : describedCall(prepared[0].prepared, context)
  const inscribed = keyless ? prepared : prepared.map((one) => ({ ...one, counted: counted(one.prepared, context, call) }))
  const { text, subject, notCompared } = await readBeforeConfirm(fn, inscribed, call, args)
  return {
    ...summary,
    text: [...notCompared.map((name) => notComparedLine(name, args)), `${summary.text}${text}`].join("\n"),
    source: { place: readSource(prepared, args), ...(subject === undefined ? {} : { subject }) },
    ...(notCompared.length > 0 ? { notCompared } : {}),
  }
}

/**
 * Si un compte d'un accès à consentement, au niveau qu'il garde, sert la fonction (`CatalogFunction.servedAt`) ; absent
 * quand aucun accès à consentement ne déclare de niveaux. Un niveau que la description ne déclare plus passe : l'ouverture
 * du compte dit alors de le reconnecter.
 */
function levelTrait({ fn, byAccess }: ServedFunction): Pick<CatalogFunction, "servedAt"> {
  const leveled = [...byAccess.values()].some(({ auth }) => auth.kind === "user_consent" && auth.accessLevels !== null)
  if (!leveled) return {}
  return {
    servedAt: (access, kept) => {
      const auth = byAccess.get(access)?.auth
      if (auth?.kind !== "user_consent") return true
      const declared = declaredLevels(auth)
      const found = accountLevelOf(declared, kept)
      return found === "undeclared" || servedAt(declared, found.level, fn.scopes)
    },
  }
}

/**
 * Une fonction décrite au contrat du catalogue : origine `connecteur`, exemples sans titre, exécution par le moteur,
 * préparée pour chaque accès du connecteur (`byAccess`), courue par celui du compte de l'appel.
 */
export function catalogFunction(served: ServedFunction): CatalogFunction {
  const { connector, fn, byAccess, schema, refusals } = served
  const summary = fn.confirm?.summary
  return {
    // Une fonction qui engage ou détruit est servie sous `<connecteur>_act.<fonction>` ; `connector` reste le connecteur.
    name: servedName(fn),
    connector: connector.name,
    class: fn.class,
    origin: "connecteur",
    // Une fonction longue : la phrase fixe du moteur, et ce qu'en lit `call` pour la mettre en file.
    description: servedDescription(fn),
    ...backgroundTraits(fn),
    // Une lecture libre (`free_read`) : `read` l'exécute (`runsByRead`) ; toute autre ne court que par `call`.
    ...(fn.freeRead === true ? { freeRead: true as const } : {}),
    // Un coût en unité facturée : chaque appel dépense sur le compte qui la sert ; le niveau exigé reste celui de la classe.
    ...(spendsOnCall(fn) ? { spends: true as const } : {}),
    ...levelTrait(served),
    schema,
    examples: fn.examples.map((example) => ({ ...example.input })),
    refusals,
    run: (context, args: Record<string, unknown>) => {
      // Sans clé : l'accès unique, sur un credential vide, sans compte (`runCall` n'en résout aucun).
      const keyless = byAccess.get(null)
      if (keyless?.auth.kind === "none") return limitedSend({ context, connector, fn, args }, () => runDescribed(keyless, { ...keylessCall(context.identity), ...transit(keyless, context) }, args))
      const prepared = preparedFor(byAccess, fn, context)
      const call = withForward(served, context, describedCall(prepared, context))
      // Un envoi depuis un compte hébergé prend sa place sous les plafonds avant tout, et l'inscrit.
      return limitedSend({ context, connector, fn, args }, (answered) =>
        counted(prepared, context, call)(args, (meter) => runDescribed(prepared, { ...call, ...(answered ? { answered } : {}), ...(meter ? { meter } : {}) }, args)),
      )
    },
    summarize:
      fn.class === "sensitive" && summary !== undefined
        ? async (context, args: Record<string, unknown>) => {
            // Un envoi que le compte ne peut pas faire se refuse avant toute lecture chez le tiers et avant de demander l'accord.
            await refuseSend({ context, connector, fn, args })
            const shown = await summaryWithReads(served, summary, context, args)
            const read = holderReadsLine({ context, connector, fn, args })
            return read === null ? shown : { ...shown, text: `${shown.text}\n${read}` }
          }
        : undefined,
    ...(fn.confirm?.reads ? { readsBeforeConfirm: true as const } : {}),
  }
}
