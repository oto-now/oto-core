// Le coût d'un appel et le travail asynchrone dans la déclaration d'un connecteur décrit (`connecteurs-et-comptes.md`
// § Moteur des connecteurs décrits) : `cost` (pire cas et quantité relue) et `async` (soumission et relève), contrôlés
// comme les règles 12 et 13 de la fabrique du dépôt `connectors`. Tenu à part de `declaration.ts`, qui l'appelle sur
// chaque fonction préparée ; la règle 5 (aucun coût sur une sonde à solde) reste dans `probe-declaration.ts`. Aussi
// les clés d'une fonction : une clé que le paquet n'exécute pas est refusée, jamais ignorée, sans quoi la fonction partirait
// autrement que décrite.
import { isJsonObject } from "../json"
import type { ConnectorDefinition, ConnectorFunctionDefinition } from "./definition"
import { DOTTED_PATH } from "./probe-declaration"

const COST_KEYS = ["per", "quantity", "items", "times", "weights", "unit", "settle", "units"]
const COST_UNIT_KEYS = ["unit", "worst", "settle"]
const ASYNC_KEYS = ["collect", "jobId", "withinMs", "noDeadline"]
const REQUEST_KEYS = ["method", "path", "pathParams", "pathSlashes", "query", "querySettings", "body", "bodyList", "headers", "files", "multipart", "message", "inlineFiles", "constants", "encode"]
const FUNCTION_KEYS = ["name", "connector", "class", "act", "scopes", "description", "schema", "examples", "refusals", "checks", "expect", "request", "pagination", "output", "timeoutMs", "async", "background", "cost", "freeRead", "send", "sends", "confirm", "requires"]
/**
 * Ce qu'une fonction peut exiger de ce paquet (`requires`), et qu'aucune clé de fonction ne dit : une clé emboîtée dans
 * `confirm`, une marque du connecteur. Une valeur n'entre ici qu'avec le code qui la tient.
 */
const HONOURED = ["confirm.reads", "accountsNeverShared"]
/** Le délai de relève : des secondes entières dans la description (`within_s`), d'une seconde à un jour. */
const COLLECT_MIN_MS = 1_000
const COLLECT_MAX_MS = 86_400_000

const onlyKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => isJsonObject(value) && Object.keys(value).every((key) => keys.includes(key))

/** Un argument que le coût compte : une liste (`type: array`) requise, d'au moins un élément ; `null` : bon. */
function countedListProblem(fn: ConnectorFunctionDefinition, key: "items" | "times", name: unknown): string | null {
  const properties = isJsonObject(fn.schema.properties) ? fn.schema.properties : {}
  const required = Array.isArray(fn.schema.required) ? fn.schema.required : []
  const property = typeof name === "string" && Object.hasOwn(properties, name) ? properties[name] : undefined
  const listed = isJsonObject(property) && property.type === "array" && Number.isInteger(property.minItems) && Number(property.minItems) >= 1
  if (listed && required.includes(name)) return null
  return `${fn.name}: cost.${key} ${JSON.stringify(name)} must be a required list argument (type array, minItems 1 or more), so that the worst case is never zero nor guessed.`
}

/**
 * Le poids d'une valeur (`weights`), comme la règle 12 de la fabrique : une table de valeurs à poids entiers d'un ou plus ;
 * `field`, un champ de chaque élément de `items`, requis, une liste d'au moins une valeur sans doublon, dont les valeurs
 * admises (`items.enum`) sont exactement les clés de la table : une valeur sans poids est refusée par le schéma, avant
 * l'appel, jamais comptée pour rien. `null` : bon.
 */
function weightsProblem(fn: ConnectorFunctionDefinition, items: string, weights: unknown): string | null {
  const values = isJsonObject(weights) ? weights.values : undefined
  if (!onlyKeys(weights, ["field", "values"]) || typeof weights.field !== "string" || !isJsonObject(values) || Object.keys(values).length === 0
    || !Object.entries(values).every(([value, weight]) => value !== "" && Number.isInteger(weight) && Number(weight) >= 1)) {
    return `${fn.name}: cost.weights must be {field, values: {value: an integer weight of 1 or more}}, with at least one value.`
  }
  const properties = isJsonObject(fn.schema.properties) ? fn.schema.properties : {}
  const list = properties[items]
  const element = isJsonObject(list) && isJsonObject(list.items) ? list.items : {}
  const field = isJsonObject(element.properties) ? element.properties[weights.field] : undefined
  const required = Array.isArray(element.required) ? element.required : []
  const listed = isJsonObject(field) && field.type === "array" && Number.isInteger(field.minItems) && Number(field.minItems) >= 1 && field.uniqueItems === true
  if (!listed || !required.includes(weights.field)) {
    return `${fn.name}: cost.weights.field ${JSON.stringify(weights.field)} must be a required list of each element of ${items} (type array, minItems 1 or more, uniqueItems true), so that each element counts at least one weight, each value once.`
  }
  const allowed = isJsonObject(field.items) ? field.items.enum : undefined
  const keys = Object.keys(values).sort()
  const same = Array.isArray(allowed) && allowed.every((value) => typeof value === "string") && JSON.stringify([...new Set(allowed)].sort()) === JSON.stringify(keys)
  return same ? null : `${fn.name}: cost.weights.field ${weights.field}: its allowed values (items.enum) must be exactly the weighted values (${keys.join(", ")}), so that a value without a weight is refused before the call.`
}

/** Le problème d'une quantité relue (`settle`, nommée `where`) : un chemin pointé, et son `scale` un entier de deux ou plus ; `null` : bonne. */
function settleProblem(fn: ConnectorFunctionDefinition, where: string, settle: unknown): string | null {
  if (!(onlyKeys(settle, ["path", "scale"]) && typeof settle.path === "string" && DOTTED_PATH.test(settle.path))) return `${fn.name}: ${where} must be {path, scale?}, a dotted path.`
  if (settle.scale !== undefined && !(Number.isInteger(settle.scale) && Number(settle.scale) >= 2)) return `${fn.name}: ${where}.scale must be an integer of 2 or more.`
  return null
}

/**
 * Le pire cas d'une unité (`worst`), comme la règle 12 de la fabrique et son schéma : un entier d'un ou plus, ou
 * `{argument, default}`, `default` un entier d'un ou plus, `argument` un entier de l'entrée borné d'un `minimum` d'un ou
 * plus et d'un `maximum`, de sorte que le pire cas soit toujours un entier d'au moins un, jamais sans borne. `null` : bon.
 */
function unitWorstProblem(fn: ConnectorFunctionDefinition, unit: string, worst: unknown): string | null {
  if (Number.isInteger(worst) && Number(worst) >= 1) return null
  if (!onlyKeys(worst, ["argument", "default"]) || typeof worst.argument !== "string" || !(Number.isInteger(worst.default) && Number(worst.default) >= 1)) {
    return `${fn.name}: cost.units ${unit}: worst must be an integer of 1 or more, or {argument, default: an integer of 1 or more}.`
  }
  const properties = isJsonObject(fn.schema.properties) ? fn.schema.properties : {}
  const argument = Object.hasOwn(properties, worst.argument) ? properties[worst.argument] : undefined
  const bounded = isJsonObject(argument) && argument.type === "integer" && Number.isInteger(argument.minimum) && Number(argument.minimum) >= 1 && Number.isInteger(argument.maximum)
  if (bounded) return null
  return `${fn.name}: cost.units ${unit}: worst.argument ${JSON.stringify(worst.argument)} must be an integer argument bounded by a minimum of 1 or more and a maximum (type integer, minimum, maximum), so that the worst case is never zero nor unbounded.`
}

/**
 * Le problème d'un coût à plusieurs unités (`units`), comme la règle 12 de la fabrique et son schéma : sur `per: request`
 * seulement, à la place de `quantity`, `unit` et `settle` ; une liste d'au moins une unité, chacune `{unit, worst,
 * settle?}`, nommée une fois, son pire cas `unitWorstProblem`, sa quantité relue `settleProblem` ; ni pagination ni
 * travail asynchrone. Une fonction longue (`background`) est refusée aussi, au-delà de la fabrique : son travail ne garde
 * qu'un pire cas, dans une seule unité (`jobs/queue.ts`). `null` : bon.
 */
function unitsProblem(fn: ConnectorFunctionDefinition, cost: Record<string, unknown>): string | null {
  if (cost.per !== "request") return `${fn.name}: cost.units goes with per request only: one request, settled on its one response.`
  if (cost.quantity !== undefined || cost.unit !== undefined || cost.settle !== undefined) return `${fn.name}: cost.units replaces cost.quantity, cost.unit and cost.settle: each unit declares its own.`
  if (cost.items !== undefined || cost.times !== undefined || cost.weights !== undefined) return `${fn.name}: cost.items, cost.times and cost.weights go with per item only.`
  const units = cost.units
  if (!Array.isArray(units) || units.length === 0) return `${fn.name}: cost.units must list at least one unit.`
  const seen = new Set<string>()
  for (const entry of units as unknown[]) {
    if (!onlyKeys(entry, COST_UNIT_KEYS) || typeof entry.unit !== "string" || entry.unit === "") return `${fn.name}: each of cost.units must be {unit: non-empty, worst, settle?}.`
    if (seen.has(entry.unit)) return `${fn.name}: cost.units names ${entry.unit} more than once.`
    seen.add(entry.unit)
    const problem = unitWorstProblem(fn, entry.unit, entry.worst) ?? (entry.settle === undefined ? null : settleProblem(fn, `cost.units ${entry.unit}: settle`, entry.settle))
    if (problem) return problem
  }
  for (const key of ["pagination", "async", "background"] as const) {
    if (fn[key] !== undefined) return `${fn.name}: a cost in several units (cost.units) is read in the one response of one request: not on a function with ${key}.`
  }
  return null
}

/**
 * Le problème du coût d'une fonction (`cost`), comme la règle 12 de la fabrique et son schéma : `per` `request`, `page`
 * ou `item` ; `quantity`, un entier de deux ou plus, sur `request` et `page` seulement ; `items` (exigé) et `times` ou
 * `weights` sur `item` seulement, `times` une liste distincte, les deux listes requises et non vides, `weights` exclusif
 * de `times` ; `unit` non vide, exigée par `item`, `settle` et `quantity` ; `settle` un chemin pointé, et son `scale` un
 * entier de deux ou plus ; ni `item` ni
 * `settle` sur une fonction paginée ; ou plusieurs unités (`units`, `unitsProblem`).
 */
export function costProblem(fn: ConnectorFunctionDefinition): string | null {
  const cost: unknown = fn.cost
  if (cost === undefined) return null
  if (!onlyKeys(cost, COST_KEYS) || !["request", "page", "item"].includes(String(cost.per))) {
    return `${fn.name}: cost must be {per: request, page or item, quantity?, items?, times? or weights?, unit?, settle?} or {per: request, units}.`
  }
  if (cost.units !== undefined) return unitsProblem(fn, cost)
  const quantity = cost.quantity
  if (quantity !== undefined && cost.per === "item") return `${fn.name}: cost.quantity goes with per request or page only: per item counts its items.`
  if (quantity !== undefined && !(Number.isInteger(quantity) && Number(quantity) >= 2)) return `${fn.name}: cost.quantity must be an integer of 2 or more (absent, a request costs one).`
  const settle = cost.settle
  const settled = settle === undefined ? null : settleProblem(fn, "cost.settle", settle)
  if (settled) return settled
  const needsUnit = cost.per === "item" || settle !== undefined || quantity !== undefined
  if (cost.unit !== undefined ? typeof cost.unit !== "string" || cost.unit === "" : needsUnit) return `${fn.name}: cost.unit must be non-empty, and is required per item, with settle or with quantity.`
  if (cost.per !== "item") {
    return cost.items === undefined && cost.times === undefined && cost.weights === undefined ? paginationProblem(fn, settle !== undefined) : `${fn.name}: cost.items, cost.times and cost.weights go with per item only.`
  }
  const counted = countedListProblem(fn, "items", cost.items)
  if (counted) return counted
  if (cost.weights !== undefined) {
    if (cost.times !== undefined) return `${fn.name}: cost.weights replaces cost.times: declare one of them.`
    return weightsProblem(fn, String(cost.items), cost.weights) ?? paginationProblem(fn, true)
  }
  if (cost.times === undefined) return paginationProblem(fn, true)
  if (cost.times === cost.items) return `${fn.name}: cost.times names the items argument ${String(cost.items)} again.`
  return countedListProblem(fn, "times", cost.times) ?? paginationProblem(fn, true)
}

function paginationProblem(fn: ConnectorFunctionDefinition, itemOrSettle: boolean): string | null {
  if (!itemOrSettle || fn.pagination === undefined) return null
  return `${fn.name}: a paginated function costs per request or per page, without settle: each page is a request, and one response does not tell the quantity of the call.`
}

/**
 * Le problème du travail asynchrone d'une fonction (`async`), comme la règle 13 de la fabrique et son schéma : `collect`
 * nomme une autre lecture du connecteur, non asynchrone, dont `jobId.to` est le seul argument requis ; `jobId.from` un
 * chemin pointé ; `withinMs` un entier d'une seconde à un jour, au-delà du délai de la soumission, exigé quand le coût
 * se règle, sauf `noDeadline: true` (l'éditeur ne fixe aucune échéance), exclusif de `withinMs` ; la relève n'est
 * alors ni paginée ni réglée de son côté.
 */
export function asyncProblem(definition: ConnectorDefinition, fn: ConnectorFunctionDefinition): string | null {
  const job: unknown = fn.async
  if (job === undefined) return null
  const jobId = isJsonObject(job) ? job.jobId : undefined
  if (!onlyKeys(job, ASYNC_KEYS) || typeof job.collect !== "string" || !onlyKeys(jobId, ["from", "to"]) || typeof jobId.from !== "string" || !DOTTED_PATH.test(jobId.from) || typeof jobId.to !== "string") {
    return `${fn.name}: async must be {collect, jobId: {from: a dotted path, to}, withinMs? or noDeadline: true?}.`
  }
  const collect = definition.functions.find((candidate) => candidate.name === job.collect)
  if (!collect || collect === fn) return `${fn.name}: async.collect ${job.collect} is not another function of the connector.`
  if (collect.class !== "read" || collect.async !== undefined) return `${fn.name}: async.collect ${collect.name} must be a read function, not asynchronous itself.`
  const required = Array.isArray(collect.schema.required) ? collect.schema.required : []
  const properties = isJsonObject(collect.schema.properties) ? collect.schema.properties : {}
  if (required.length !== 1 || required[0] !== jobId.to || !Object.hasOwn(properties, jobId.to)) {
    return `${fn.name}: async.jobId.to ${jobId.to} must be the only required argument of ${collect.name}.`
  }
  const within = job.withinMs
  if (job.noDeadline !== undefined && (job.noDeadline !== true || within !== undefined)) {
    return `${fn.name}: async.noDeadline is true or absent, and excludes async.withinMs: the vendor sets no deadline, or one is declared.`
  }
  const timeout = fn.timeoutMs ?? definition.timeoutMs
  if (within !== undefined && !(Number.isInteger(within) && Number(within) >= COLLECT_MIN_MS && Number(within) <= COLLECT_MAX_MS && Number(within) > timeout)) {
    return `${fn.name}: async.withinMs must be an integer from ${COLLECT_MIN_MS} to ${COLLECT_MAX_MS}, beyond the timeout of the submission (${timeout}).`
  }
  if (fn.cost?.settle === undefined) return null
  if (within === undefined && job.noDeadline !== true) {
    return `${fn.name}: async.withinMs, or async.noDeadline when the vendor sets no deadline, is required when the cost is settled: its quantity is read when collected.`
  }
  if (collect.pagination !== undefined || collect.cost?.settle !== undefined) {
    return `${fn.name}: its quantity is read in the responses of ${collect.name}, which must be neither paginated nor settled on its own.`
  }
  return null
}

/**
 * La première clé d'une fonction, puis de sa requête, que le paquet n'exécute pas ; `null` : aucune. Une clé de requête
 * ignorée enverrait la requête sans elle (un message construit oublié, un brouillon parti vide). Puis une lecture libre
 * (`freeRead`) mal posée (`freeReadProblem`).
 */
export function functionKeysProblem(fn: ConnectorFunctionDefinition): string | null {
  const unknown = Object.keys(fn).find((key) => !FUNCTION_KEYS.includes(key))
  if (unknown !== undefined) return `${fn.name}: unknown key ${unknown}: this package does not execute it, so the function is refused, not run otherwise.`
  const request: unknown = fn.request
  const unknownInRequest = isJsonObject(request) ? Object.keys(request).find((key) => !REQUEST_KEYS.includes(key)) : undefined
  if (unknownInRequest !== undefined) return `${fn.name}: unknown request key ${unknownInRequest}: this package does not execute it, so the function is refused, not sent without it.`
  return requiresProblem(fn) ?? freeReadProblem(fn)
}

/** Une exigence que ce paquet ne tient pas refuse la fonction : elle partirait sans la garantie que sa description promet. */
function requiresProblem(fn: ConnectorFunctionDefinition): string | null {
  const requires: unknown = fn.requires
  if (requires === undefined) return null
  if (!Array.isArray(requires) || requires.length === 0) return `${fn.name}: requires lists what the host must honour, or is absent.`
  const unknown = requires.find((one) => !HONOURED.includes(one))
  return unknown === undefined ? null : `${fn.name}: requires ${JSON.stringify(unknown)}, which this package does not honour: the function is refused, not run without it.`
}

/**
 * Une lecture libre (`freeRead`) telle que la fabrique la garantit (règle 28) : `true`, une lecture servie hors de
 * `_act`, par `GET`, sans `cost`, `background` ni `async`. `read` l'exécute sans accord à chaque appel : une marque
 * posée sur autre chose refuse la fonction plutôt que de la laisser courir. `null` : aucune marque, ou bonne.
 */
function freeReadProblem(fn: ConnectorFunctionDefinition): string | null {
  const mark: unknown = fn.freeRead
  if (mark === undefined) return null
  const free = mark === true && fn.class === "read" && !fn.act && fn.request.method === "GET" && fn.cost === undefined && fn.background === undefined && fn.async === undefined
  return free ? null : `${fn.name}: freeRead is true only on a read served outside _act, sent by GET, without cost, background or async (rule 28): the function is refused.`
}
