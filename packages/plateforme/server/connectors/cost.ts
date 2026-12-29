// Ce que coûte un appel d'une fonction décrite, en fonctions pures (`connecteurs-et-comptes.md` § Moteur des connecteurs
// décrits, Coût) : le pire cas avant l'appel (`costOf`), la quantité à régler après (`settledQuantity`) et la relève
// d'un travail asynchrone (`collectionOf`), selon `cost` et `async` de la définition, tels que les décrit le format
// (`connectors : docs/conception/format-de-description.md` § Coût d'un appel, § Travail asynchrone). Un coût à
// plusieurs unités (`cost.units`) se lit par `costsOf` et `settledQuantities`, une valeur par unité, qui lisent aussi un
// coût à une unité (une liste d'une) ; `costOf` et `settledQuantity` le refusent, jamais compté gratuit ni à une seule
// unité. Les unités facturées des fonctions d'un connecteur déclaré : `connectorCostUnits`. Le grand livre de la clé de
// l'hôte (`ledger.ts`) réserve par `costsOf` et règle par `servedQuantities` ; rien n'est relevé par le paquet. Aucune
// lecture de base, aucun appel.
import { declaredConnector } from "../catalog/connector-source"
import { isJsonObject } from "../json"
import type { ConnectorCostSettle, ConnectorCostUnitWorst, ConnectorCostWeights, ConnectorFunctionCost, ConnectorFunctionDefinition } from "./definition"
import { pageCount, valueAt } from "./engine"

/** Un coût qui ne se calcule pas : des arguments que le schéma n'a pas validés, une soumission sans identifiant de travail. */
export class ConnectorCostError extends Error {
  override name = "ConnectorCostError"
}

/** Une quantité, dans l'unité que nomme le coût de la fonction. */
export type ConnectorCostQuantity = { readonly quantity: number; readonly unit: string }

/**
 * La quantité à régler et d'où elle vient : `response`, lue au chemin `settle` ; `requests`, les requêtes envoyées
 * (une réponse par page), pour `request` et `page` sans `settle` ; `worst_case`, le pire cas, pour `item` sans
 * `settle` ; `unreadable`, le pire cas faute de valeur lisible au chemin `settle` (pour un travail asynchrone, « pas
 * encore » avant son échéance). `exceeded` : une quantité lue au-dessus du pire cas, réglée telle quelle (l'éditeur l'a
 * facturée) et à signaler, la description sous-estimant (une offre sur mesure plus chère que le barème publié).
 */
export type ConnectorSettlement = ConnectorCostQuantity & { readonly from: "response" | "requests" | "worst_case" | "unreadable"; readonly exceeded: boolean }

/**
 * La relève d'un travail soumis : la fonction qualifiée à appeler, ses arguments, le délai de relève (`null` : non
 * déclaré) et `noDeadline`, l'éditeur ne fixant aucune échéance (le plafond est alors celui du service qui réserve).
 */
export type ConnectorCollection = {
  readonly function: string
  readonly args: Readonly<Record<string, string | number>>
  readonly withinMs: number | null
  readonly noDeadline: boolean
}

/** L'unité d'un coût : déclarée, sinon des requêtes (`request`) ou des pages (`page`). */
function unitOf(cost: ConnectorFunctionCost): string {
  if (cost.unit !== undefined) return cost.unit
  return cost.per === "page" ? "pages" : "requests"
}

function listLength(fn: ConnectorFunctionDefinition, args: Record<string, unknown>, name: string): number {
  const value = args[name]
  if (!Array.isArray(value) || value.length === 0) {
    throw new ConnectorCostError(`${fn.name}: cost argument ${name} is not a non-empty list: validate the arguments against the schema first.`)
  }
  return value.length
}

/**
 * La somme, sur les éléments de `items`, des poids des valeurs que chacun liste dans `weights.field` ;
 * `ConnectorCostError` sur un élément sans liste de valeurs, ou une valeur sans poids : jamais comptée pour rien.
 */
function weighted(fn: ConnectorFunctionDefinition, args: Record<string, unknown>, items: string, weights: ConnectorCostWeights): number {
  const elements = args[items]
  if (!Array.isArray(elements) || elements.length === 0) {
    throw new ConnectorCostError(`${fn.name}: cost argument ${items} is not a non-empty list: validate the arguments against the schema first.`)
  }
  let total = 0
  for (const element of elements) {
    const listed: unknown = isJsonObject(element) ? element[weights.field] : undefined
    if (!Array.isArray(listed) || listed.length === 0) {
      throw new ConnectorCostError(`${fn.name}: each element of ${items} lists its ${weights.field}: validate the arguments against the schema first.`)
    }
    for (const value of listed) {
      const weight = typeof value === "string" && Object.hasOwn(weights.values, value) ? weights.values[value] : undefined
      if (weight === undefined) throw new ConnectorCostError(`${fn.name}: ${weights.field} value ${JSON.stringify(value)} has no weight: validate the arguments against the schema first.`)
      total += weight
    }
  }
  return total
}

/** Ce que coûte une requête d'un coût `request` ou `page` : `quantity`, une sans elle. */
const perRequest = (cost: Extract<ConnectorFunctionCost, { per: "request" | "page" }>): number => cost.quantity ?? 1

/**
 * Vrai quand le coût d'une fonction dit une unité que le fournisseur facture (`unit`, ou `units`, la forme à plusieurs
 * unités de la fabrique) : chaque appel dépense sur le compte qui la sert (`spends` au catalogue ; le niveau exigé n'en
 * dépend pas, `droits-d-acces.md` § Niveaux et calcul). Un coût sans unité (`per: request` ou `page` seul) ne fait que
 * compter les appels : il ne dépense pas.
 */
export function spendsOnCall(fn: ConnectorFunctionDefinition): boolean {
  const cost = fn.cost
  return cost !== undefined && (cost.unit !== undefined || cost.units !== undefined)
}

/**
 * Vrai pour un coût qui ne fait que compter l'appel, ou sans coût : `{ per: "request" }` et rien d'autre. Une unité, des
 * pages, des éléments ou une quantité relue disent ce que le service facture.
 */
export function countsCallOnly(fn: ConnectorFunctionDefinition): boolean {
  return fn.cost === undefined || (fn.cost.per === "request" && Object.keys(fn.cost).length === 1)
}

/**
 * Le pire cas d'un appel, sur ses arguments validés : `request` et `page`, les requêtes qu'il peut envoyer (une, ou les
 * pages d'une lecture avec `all_pages`), fois `quantity` ; `item`, la taille de `items` fois celle de `times` (une sans `times`), ou la
 * somme des poids des valeurs que liste chaque élément (`weights`). `null` pour une fonction sans coût ;
 * `ConnectorCostError` si une liste comptée manque ou est vide, ou si une valeur n'a pas de poids, et sur un coût à
 * plusieurs unités (`costsOf`).
 */
export function costOf(fn: ConnectorFunctionDefinition, args: Record<string, unknown>): ConnectorCostQuantity | null {
  const cost = fn.cost
  if (cost === undefined) return null
  if (cost.units !== undefined) {
    throw new ConnectorCostError(`${fn.name}: its cost is in several units (cost.units: ${cost.units.map((entry) => entry.unit).join(", ")}): read it with costsOf and settledQuantities.`)
  }
  if (cost.per !== "item") return { quantity: pageCount(fn, args) * perRequest(cost), unit: unitOf(cost) }
  if (cost.weights !== undefined) return { quantity: weighted(fn, args, cost.items, cost.weights), unit: unitOf(cost) }
  const times = cost.times === undefined ? 1 : listLength(fn, args, cost.times)
  return { quantity: listLength(fn, args, cost.items) * times, unit: unitOf(cost) }
}

/**
 * La valeur lue dans l'unité du coût : telle quelle sans `scale` ; avec, la valeur fois `scale` arrondie à six
 * décimales (le bruit d'un double : `0.0006 × 1e6` se lit 600, pas 600.0000000000001), puis à l'entier supérieur.
 */
export function scaled(value: number, scale: number | undefined): number {
  if (scale === undefined) return value
  return Math.ceil(Number((value * scale).toFixed(6)))
}

/**
 * La quantité à régler après un appel réussi, sur ses arguments et `answers`, les réponses JSON du tiers telles qu'il
 * les a envoyées : celles de l'appel, une par page ; pour un travail asynchrone qui se règle, celles de sa relève reçues
 * jusqu'ici. Avec `settle`, la première valeur lisible au chemin (un nombre JSON fini, positif ou nul, fois `scale`
 * quand il est déclaré : `scaled`), sinon le pire
 * cas (`unreadable`) ; sans `settle`, les requêtes envoyées fois `quantity` (`request`, `page`) ou le pire cas (`item`).
 * `exceeded`, une valeur lue au-dessus du pire cas. `null` pour une fonction sans coût ; `ConnectorCostError` sur un coût
 * à plusieurs unités (`settledQuantities`).
 */
export function settledQuantity(fn: ConnectorFunctionDefinition, args: Record<string, unknown>, answers: readonly unknown[]): ConnectorSettlement | null {
  const worst = costOf(fn, args)
  const cost = fn.cost
  if (worst === null || cost === undefined) return null
  if (cost.settle !== undefined) return settledBy(cost.settle, worst, answers)
  if (cost.per === "item") return { ...worst, from: "worst_case", exceeded: false }
  if (answers.length === 0) throw new ConnectorCostError(`${fn.name}: a settled call has at least one response.`)
  return { quantity: answers.length * perRequest(cost), unit: worst.unit, from: "requests", exceeded: false }
}

/** La première valeur lisible au chemin de `settle` dans `answers`, fois son `scale` (`response`) ; sinon le pire cas (`unreadable`). */
function settledBy(settle: ConnectorCostSettle, worst: ConnectorCostQuantity, answers: readonly unknown[]): ConnectorSettlement {
  const found = answers.map((answer) => valueAt(answer, settle.path)).find((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0)
  if (found === undefined) return { ...worst, from: "unreadable", exceeded: false }
  const read = scaled(found, settle.scale)
  // Une valeur finie que `scale` porte au-delà des nombres (`Infinity`) n'est pas plus lisible qu'une valeur absente.
  if (!Number.isFinite(read)) return { ...worst, from: "unreadable", exceeded: false }
  return { quantity: read, unit: worst.unit, from: "response", exceeded: read > worst.quantity }
}

/**
 * Le pire cas d'une unité : sa borne fixe, ou la valeur de son argument, `default` quand l'appel ne le donne pas ;
 * `ConnectorCostError` sur un argument qui n'est pas un entier d'un ou plus (le schéma l'aurait refusé).
 */
function unitWorst(fn: ConnectorFunctionDefinition, worst: ConnectorCostUnitWorst, args: Record<string, unknown>): number {
  if (typeof worst === "number") return worst
  const value = args[worst.argument]
  if (value === undefined || value === null) return worst.default
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ConnectorCostError(`${fn.name}: cost argument ${worst.argument} is not an integer of 1 or more: validate the arguments against the schema first.`)
  }
  return value
}

/**
 * Le pire cas d'un appel, une valeur par unité, dans l'ordre de `cost.units` : la borne de chaque unité, ou la valeur de
 * son argument (son défaut quand l'appel ne le donne pas). Un coût à une unité : `[costOf(fn, args)]`. `null` pour une
 * fonction sans coût ; `ConnectorCostError` comme `costOf`, ou sur un argument de pire cas qui n'est pas un entier d'un
 * ou plus.
 */
export function costsOf(fn: ConnectorFunctionDefinition, args: Record<string, unknown>): ConnectorCostQuantity[] | null {
  const cost = fn.cost
  if (cost === undefined) return null
  if (cost.units === undefined) {
    const one = costOf(fn, args)
    return one === null ? null : [one]
  }
  return cost.units.map((entry) => ({ quantity: unitWorst(fn, entry.worst, args), unit: entry.unit }))
}

/**
 * La quantité à régler après un appel réussi, une valeur par unité, dans l'ordre de `cost.units` : avec son `settle`, la
 * valeur lue comme la lit `settledQuantity` (`response`, au-dessus du pire cas : `exceeded`), sinon son pire cas
 * (`unreadable`) ; sans `settle`, son pire cas (`worst_case`). Une unité illisible ne rend pas les autres illisibles. Un
 * coût à une unité : `[settledQuantity(fn, args, answers)]`. `null` pour une fonction sans coût ; `ConnectorCostError`
 * comme `costsOf`, ou sans réponse.
 */
export function settledQuantities(fn: ConnectorFunctionDefinition, args: Record<string, unknown>, answers: readonly unknown[]): ConnectorSettlement[] | null {
  const cost = fn.cost
  if (cost === undefined) return null
  if (cost.units === undefined) {
    const one = settledQuantity(fn, args, answers)
    return one === null ? null : [one]
  }
  if (answers.length === 0) throw new ConnectorCostError(`${fn.name}: a settled call has at least one response.`)
  return cost.units.map((entry) => {
    const bound = { quantity: unitWorst(fn, entry.worst, args), unit: entry.unit }
    return entry.settle === undefined ? { ...bound, from: "worst_case", exceeded: false } : settledBy(entry.settle, bound, answers)
  })
}

/**
 * La quantité de ce que le tiers a servi d'un appel, réussi ou interrompu, une valeur par unité, dans l'ordre de `cost.units` : `served`, les réponses des pages
 * lues avant l'échec ; `failed`, d'où vient la quantité de la page en échec quand elle compte (le tiers l'a servie, ou
 * l'issue de son envoi est inconnue), `null` quand elle ne compte pas (rien n'est parti, ou le tiers l'a refusée). Sans
 * page en échec qui compte, `settledQuantities` sur les pages lues ; avec, un coût par requête ou par page sans `settle`
 * compte les pages lues et celle en échec, tout autre coût (lu dans une réponse, par élément, à plusieurs unités) ne se
 * découpe pas par page et se règle au pire cas de l'appel ; l'origine de la quantité est celle de la page en échec.
 * `null` quand rien ne compte (aucune page lue, la page en échec ne compte pas) ou pour une fonction sans coût.
 */
export function servedQuantities<From extends string>(
  fn: ConnectorFunctionDefinition,
  args: Record<string, unknown>,
  served: readonly unknown[],
  failed: From | null,
): (ConnectorCostQuantity & { readonly from: ConnectorSettlement["from"] | From })[] | null {
  const cost = fn.cost
  if (cost === undefined) return null
  if (failed === null) return served.length === 0 ? null : settledQuantities(fn, args, served)
  if (cost.units === undefined && cost.per !== "item" && cost.settle === undefined) {
    return [{ quantity: (served.length + 1) * perRequest(cost), unit: unitOf(cost), from: failed }]
  }
  return (costsOf(fn, args) ?? []).map((worst) => ({ ...worst, from: failed }))
}

/** Les unités qu'un coût facture : celles de `units`, ou la seule `unit` ; aucune pour un coût qui ne compte que les appels. */
function billedUnits(cost: ConnectorFunctionCost): string[] {
  if (cost.units !== undefined) return cost.units.map((entry) => entry.unit)
  return cost.unit === undefined ? [] : [cost.unit]
}

/**
 * Les unités facturées de chaque fonction d'un connecteur déclaré (`registerConnectors`), par nom déclaré de la fonction
 * (`<connecteur>.<fonction>`) : celles de `cost.units`, dans leur ordre, ou la seule `cost.unit`. Une fonction sans
 * `cost`, ou dont le coût ne nomme aucune unité (`per: request` ou `page` seul, qui ne fait que compter les appels), est
 * absente. L'hôte y lit les unités à mettre à son barème : chacune a un prix avant qu'il ouvre la clé de l'hôte.
 * `ConnectorCostError` pour un nom qu'aucun connecteur déclaré ne porte.
 */
export function connectorCostUnits(name: string): Record<string, string[]> {
  const connector = declaredConnector(name)
  if (!connector) throw new ConnectorCostError(`${name}: no connector of this name is declared (registerConnectors).`)
  const units: Record<string, string[]> = {}
  for (const fn of connector.definition.functions) {
    const billed = fn.cost === undefined ? [] : billedUnits(fn.cost)
    if (billed.length > 0) units[fn.name] = billed
  }
  return units
}

/**
 * La relève d'un travail que la fonction a soumis, lue dans `answer`, la réponse de la soumission : la fonction de relève
 * (nom qualifié), son argument `jobId.to` portant l'identifiant lu à `jobId.from` (un texte non vide ou un nombre fini),
 * le délai de relève et l'absence d'échéance. `null` pour une fonction qui n'est pas asynchrone ; `ConnectorCostError`
 * sans identifiant.
 */
export function collectionOf(fn: ConnectorFunctionDefinition, answer: unknown): ConnectorCollection | null {
  const job = fn.async
  if (job === undefined) return null
  const id = valueAt(answer, job.jobId.from)
  if (!((typeof id === "string" && id !== "") || (typeof id === "number" && Number.isFinite(id)))) {
    throw new ConnectorCostError(`${fn.name}: the submission answered without its job id at ${job.jobId.from}.`)
  }
  return { function: job.collect, args: { [job.jobId.to]: id }, withinMs: job.withinMs ?? null, noDeadline: job.noDeadline === true }
}
