// @vitest-environment node
// Coût d'un appel et travail asynchrone d'un connecteur décrit (format de connectors, « Coût d'un appel », « Travail
// asynchrone ») : `registerConnectors` accepte la forme de la fabrique, plusieurs unités (`cost.units`) comprises, et
// refuse nommément ce que refusent ses règles 5, 12 et 13. Le pire cas, la quantité à régler et la relève se prouvent par
// les cas communs (`connectors-cost-cases`) ; les unités facturées d'un connecteur déclaré, par `connectorCostUnits`.
// Rien n'est réservé ni réglé.
import { afterEach, describe, expect, it } from "vitest"
import { CatalogRegistrationError, registerFunctions } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions } from "../../packages/plateforme/server/catalog/registry"
import { ConnectorCostError, connectorCostUnits, costsOf, settledQuantities, spendsOnCall } from "../../packages/plateforme/server/connectors/cost"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition, ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import { billedConnector, describedConnector } from "../factories/described-connector"

afterEach(() => {
  registerConnectors([])
  registerFunctions([])
})

type Change = (fn: ConnectorFunctionDefinition) => ConnectorFunctionDefinition

/** Le connecteur au lot payant, des fonctions (par leur nom court) remplacées. */
function billed(changes: Record<string, Change>, base: ConnectorDefinition = billedConnector()): ConnectorDefinition {
  return { ...base, functions: base.functions.map((fn) => changes[fn.name.slice("crm.".length)]?.(fn) ?? fn) }
}

function refusalOf(definition: ConnectorDefinition): string {
  try {
    registerConnectors([definition])
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "(declared, no refusal)"
}

const loose = (value: object) => value as unknown as ConnectorFunctionDefinition["cost"]
const looseJob = (value: object) => value as unknown as ConnectorFunctionDefinition["async"]
const withSchema = (fn: ConnectorFunctionDefinition, change: (schema: Record<string, unknown>) => Record<string, unknown>): ConnectorFunctionDefinition => ({ ...fn, schema: change({ ...fn.schema }) })
const SETTLED = { per: "request", unit: "credits", settle: { path: "used" } } as const

/** Une valeur, un poids : le lot payant devenu une liste d'objets, chacun listant ses champs, réglé en crédits, sans échéance. */
const FIELD = { type: "array", minItems: 1, uniqueItems: true, items: { enum: ["email", "phone"] } }
const weighed: Change = (fn) => ({
  ...fn,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["contacts"],
    properties: { contacts: { type: "array", minItems: 1, items: { type: "object", additionalProperties: false, required: ["name", "fields"], properties: { name: { type: "string" }, fields: FIELD } } } },
  },
  examples: [{ title: "One contact, email and phone", input: { contacts: [{ name: "Ada", fields: ["email", "phone"] }] } }],
  request: { ...fn.request, body: { contacts: "contacts" } },
  cost: { per: "item", items: "contacts", weights: { field: "fields", values: { email: 1, phone: 10 } }, unit: "credits", settle: { path: "cost.credits" } },
  async: { collect: fn.async!.collect, jobId: fn.async!.jobId, noDeadline: true },
})
/** Plusieurs unités : la lecture d'un contact facturée en jetons d'entrée (borne fixe), de sortie (bornée par un argument) et par requête. */
const TOKENS_ARGUMENT = { type: "integer", minimum: 1, maximum: 8192 }
const UNITS = [
  { unit: "input_tokens", worst: 200_000, settle: { path: "usage.input_tokens" } },
  { unit: "output_tokens", worst: { argument: "max_output_tokens", default: 4096 }, settle: { path: "usage.output_tokens" } },
  { unit: "requests", worst: 1 },
]
const withTokens = (fn: ConnectorFunctionDefinition, argument: object = TOKENS_ARGUMENT): ConnectorFunctionDefinition =>
  withSchema(fn, (schema) => ({ ...schema, properties: { ...(schema.properties as object), max_output_tokens: argument } }))
const tokens: Change = (fn) => ({ ...withTokens(fn), cost: { per: "request", units: UNITS } })
/** La lecture à plusieurs unités, son coût remplacé. */
const retoken = (cost: object): Change => (fn) => ({ ...withTokens(fn), cost: loose(cost) })
const reunit = (units: object[]): Change => retoken({ per: "request", units })
const reweigh = (change: (fn: ConnectorFunctionDefinition) => ConnectorFunctionDefinition): Change => (fn) => change(weighed(fn))
const withField = (fn: ConnectorFunctionDefinition, field: object): ConnectorFunctionDefinition =>
  withSchema(fn, (schema) => {
    const contacts = (schema.properties as { contacts: { items: { properties: object } } }).contacts
    return { ...schema, properties: { contacts: { ...contacts, items: { ...contacts.items, properties: { ...contacts.items.properties, fields: field } } } } }
  })

describe("registerConnectors: cost and asynchronous job", () => {
  it("should accept a cost per item settled on collection, and the plain request and page costs as before", () => {
    registerConnectors([billedConnector()])
    expect(catalogFunctions().filter((fn) => fn.connector === "crm")).toHaveLength(8)
    registerConnectors([
      billed({
        get_company: (fn) => ({ ...fn, cost: { per: "request" } }),
        list_contacts: (fn) => ({ ...fn, cost: { per: "page", unit: "calls" } }),
        get_contact: (fn) => ({ ...fn, cost: SETTLED }),
        submit_enrichment: (fn) => ({ ...fn, cost: { per: "item", items: "contacts", unit: "contacts" }, async: { ...fn.async!, withinMs: undefined } }),
      }),
    ])
    expect(catalogFunctions().filter((fn) => fn.connector === "crm")).toHaveLength(8)
  })

  it("should mark as spending only a cost billed in a unit (unit, or units), never a mere count of calls", () => {
    registerConnectors([
      billed({
        get_company: (fn) => ({ ...fn, cost: { per: "request" } }),
        list_contacts: (fn) => ({ ...fn, cost: { per: "page" } }),
        get_contact: (fn) => ({ ...fn, cost: SETTLED }),
      }),
    ])
    const spends = (name: string) => catalogFunctions().find((fn) => fn.name === `crm.${name}`)?.spends ?? false
    // La forme à plusieurs unités (`cost.units`) : chaque unité est facturée.
    const units = { ...billedConnector().functions[0], cost: loose({ per: "request", units: [{ name: "input_tokens", worst: 1000 }] }) }
    expect([spends("get_company"), spends("list_contacts"), spends("get_contact"), spends("get_enrichment"), spendsOnCall(units)]).toEqual([false, false, true, false, true])
  })

  it("should accept a weighted cost settled on collection without deadline", () => {
    registerConnectors([billed({ submit_enrichment: weighed })])
    expect(catalogFunctions().filter((fn) => fn.connector === "crm")).toHaveLength(8)
  })

  it("should accept a cost in several units, each with its worst case, fixed or bounded by an argument, settled or not", () => {
    registerConnectors([billed({ get_contact: tokens })])
    expect(catalogFunctions().filter((fn) => fn.connector === "crm")).toHaveLength(8)
  })

  const REFUSALS: [string, () => ConnectorDefinition, string][] = [
    ["an unknown per", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ per: "call" }) }) }), "crm.get_contact: cost must be {per: request, page or item, quantity?, items?, times? or weights?, unit?, settle?} or {per: request, units}."],
    ["an unknown cost key", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ per: "request", amount: 2 }) }) }), "crm.get_contact: cost must be {per: request, page or item, quantity?, items?, times? or weights?, unit?, settle?} or {per: request, units}."],
    ["items on a request cost", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ per: "request", items: "contact_id" }) }) }), "crm.get_contact: cost.items, cost.times and cost.weights go with per item only."],
    ["an item cost without unit", () => billed({ submit_enrichment: (fn) => ({ ...fn, cost: loose({ per: "item", items: "contacts" }) }) }), "crm.submit_enrichment: cost.unit must be non-empty, and is required per item, with settle or with quantity."],
    ["a settled cost without unit", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ per: "request", settle: { path: "used" } }) }) }), "crm.get_contact: cost.unit must be non-empty, and is required per item, with settle or with quantity."],
    ["an empty unit", () => billed({ get_contact: (fn) => ({ ...fn, cost: { per: "request", unit: "" } }) }), "crm.get_contact: cost.unit must be non-empty, and is required per item, with settle or with quantity."],
    ["a settle path with an empty segment", () => billed({ get_contact: (fn) => ({ ...fn, cost: { ...SETTLED, settle: { path: "a..b" } } }) }), "crm.get_contact: cost.settle must be {path, scale?}, a dotted path."],
    ["a settle with an unknown key", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ ...SETTLED, settle: { path: "used", max: 3 } }) }) }), "crm.get_contact: cost.settle must be {path, scale?}, a dotted path."],
    ["a settle scale of one", () => billed({ get_contact: (fn) => ({ ...fn, cost: { ...SETTLED, settle: { path: "used", scale: 1 } } }) }), "crm.get_contact: cost.settle.scale must be an integer of 2 or more."],
    ["a settle scale that is not an integer", () => billed({ get_contact: (fn) => ({ ...fn, cost: { ...SETTLED, settle: { path: "used", scale: 1.5 } } }) }), "crm.get_contact: cost.settle.scale must be an integer of 2 or more."],
    ["a settle scale in text", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ ...SETTLED, settle: { path: "used", scale: "1000000" } }) }) }), "crm.get_contact: cost.settle.scale must be an integer of 2 or more."],
    ["items that are not an argument", () => billed({ submit_enrichment: (fn) => ({ ...fn, cost: { per: "item", items: "nope", unit: "u" } }) }), 'crm.submit_enrichment: cost.items "nope" must be a required list argument (type array, minItems 1 or more), so that the worst case is never zero nor guessed.'],
    ["items that are not required", () => billed({ submit_enrichment: (fn) => withSchema(fn, (schema) => ({ ...schema, required: ["fields"] })) }), 'crm.submit_enrichment: cost.items "contacts" must be a required list argument (type array, minItems 1 or more), so that the worst case is never zero nor guessed.'],
    [
      "times that may be empty",
      () => billed({ submit_enrichment: (fn) => withSchema(fn, (schema) => ({ ...schema, properties: { ...(schema.properties as object), fields: { type: "array", items: { type: "string" } } } })) }),
      'crm.submit_enrichment: cost.times "fields" must be a required list argument (type array, minItems 1 or more), so that the worst case is never zero nor guessed.',
    ],
    ["times that are the items", () => billed({ submit_enrichment: (fn) => ({ ...fn, cost: { per: "item", items: "contacts", times: "contacts", unit: "u" } }) }), "crm.submit_enrichment: cost.times names the items argument contacts again."],
    ["a settled paginated function", () => billed({ list_contacts: (fn) => ({ ...fn, cost: { per: "page", unit: "u", settle: { path: "used" } } }) }), "crm.list_contacts: a paginated function costs per request or per page, without settle: each page is a request, and one response does not tell the quantity of the call."],
    ["a job without its id", () => billed({ submit_enrichment: (fn) => ({ ...fn, async: looseJob({ collect: "crm.get_enrichment" }) }) }), "crm.submit_enrichment: async must be {collect, jobId: {from: a dotted path, to}, withinMs? or noDeadline: true?}."],
    ["a job id read at a malformed path", () => billed({ submit_enrichment: (fn) => ({ ...fn, async: { ...fn.async!, jobId: { from: "job id", to: "enrichment_id" } } }) }), "crm.submit_enrichment: async must be {collect, jobId: {from: a dotted path, to}, withinMs? or noDeadline: true?}."],
    ["a job collected by an unknown function", () => billed({ submit_enrichment: (fn) => ({ ...fn, async: { ...fn.async!, collect: "crm.nope" } }) }), "crm.submit_enrichment: async.collect crm.nope is not another function of the connector."],
    ["a job collected by itself", () => billed({ submit_enrichment: (fn) => ({ ...fn, async: { ...fn.async!, collect: "crm.submit_enrichment" } }) }), "crm.submit_enrichment: async.collect crm.submit_enrichment is not another function of the connector."],
    ["a job collected by a write", () => billed({ submit_enrichment: (fn) => ({ ...fn, async: { ...fn.async!, collect: "crm.rename_contact" } }) }), "crm.submit_enrichment: async.collect crm.rename_contact must be a read function, not asynchronous itself."],
    ["a job collected with another argument", () => billed({ submit_enrichment: (fn) => ({ ...fn, async: { ...fn.async!, jobId: { from: "job.id", to: "other" } } }) }), "crm.submit_enrichment: async.jobId.to other must be the only required argument of crm.get_enrichment."],
    ["a collection delay within the submission's timeout", () => billed({ submit_enrichment: (fn) => ({ ...fn, async: { ...fn.async!, withinMs: 5_000 } }) }), "crm.submit_enrichment: async.withinMs must be an integer from 1000 to 86400000, beyond the timeout of the submission (5000)."],
    ["a collection delay above a day", () => billed({ submit_enrichment: (fn) => ({ ...fn, async: { ...fn.async!, withinMs: 86_400_001 } }) }), "crm.submit_enrichment: async.withinMs must be an integer from 1000 to 86400000, beyond the timeout of the submission (5000)."],
    ["a settled job without collection delay", () => billed({ submit_enrichment: (fn) => ({ ...fn, async: { ...fn.async!, withinMs: undefined } }) }), "crm.submit_enrichment: async.withinMs, or async.noDeadline when the vendor sets no deadline, is required when the cost is settled: its quantity is read when collected."],
    ["weights on a request cost", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ per: "request", weights: { field: "fields", values: { email: 1, phone: 10 } } }) }) }), "crm.get_contact: cost.items, cost.times and cost.weights go with per item only."],
    ["weights with times", () => billed({ submit_enrichment: reweigh((fn) => ({ ...fn, cost: loose({ per: "item", items: "contacts", times: "contacts", weights: { field: "fields", values: { email: 1, phone: 10 } }, unit: "credits" }) })) }), "crm.submit_enrichment: cost.weights replaces cost.times: declare one of them."],
    ["a weight of zero", () => billed({ submit_enrichment: reweigh((fn) => ({ ...fn, cost: loose({ per: "item", items: "contacts", weights: { field: "fields", values: { email: 0, phone: 10 } }, unit: "credits" }) })) }), "crm.submit_enrichment: cost.weights must be {field, values: {value: an integer weight of 1 or more}}, with at least one value."],
    ["a weight that is not an integer", () => billed({ submit_enrichment: reweigh((fn) => ({ ...fn, cost: loose({ per: "item", items: "contacts", weights: { field: "fields", values: { email: 1.5, phone: 10 } }, unit: "credits" }) })) }), "crm.submit_enrichment: cost.weights must be {field, values: {value: an integer weight of 1 or more}}, with at least one value."],
    ["an empty weight table", () => billed({ submit_enrichment: reweigh((fn) => ({ ...fn, cost: loose({ per: "item", items: "contacts", weights: { field: "fields", values: {} }, unit: "credits" }) })) }), "crm.submit_enrichment: cost.weights must be {field, values: {value: an integer weight of 1 or more}}, with at least one value."],
    ["weights with an unknown key", () => billed({ submit_enrichment: reweigh((fn) => ({ ...fn, cost: loose({ per: "item", items: "contacts", weights: { field: "fields", values: { email: 1, phone: 10 }, default: 1 }, unit: "credits" }) })) }), "crm.submit_enrichment: cost.weights must be {field, values: {value: an integer weight of 1 or more}}, with at least one value."],
    ["a weighted cost without unit", () => billed({ submit_enrichment: reweigh((fn) => ({ ...fn, cost: loose({ per: "item", items: "contacts", weights: { field: "fields", values: { email: 1, phone: 10 } } }) })) }), "crm.submit_enrichment: cost.unit must be non-empty, and is required per item, with settle or with quantity."],
    ["a weighted field that may be empty", () => billed({ submit_enrichment: reweigh((fn) => withField(fn, { ...FIELD, minItems: 0 })) }), 'crm.submit_enrichment: cost.weights.field "fields" must be a required list of each element of contacts (type array, minItems 1 or more, uniqueItems true), so that each element counts at least one weight, each value once.'],
    ["a weighted field with duplicates", () => billed({ submit_enrichment: reweigh((fn) => withField(fn, { type: "array", minItems: 1, items: FIELD.items })) }), 'crm.submit_enrichment: cost.weights.field "fields" must be a required list of each element of contacts (type array, minItems 1 or more, uniqueItems true), so that each element counts at least one weight, each value once.'],
    ["an allowed value without a weight", () => billed({ submit_enrichment: reweigh((fn) => withField(fn, { ...FIELD, items: { enum: ["email", "phone", "address"] } })) }), "crm.submit_enrichment: cost.weights.field fields: its allowed values (items.enum) must be exactly the weighted values (email, phone), so that a value without a weight is refused before the call."],
    ["a weighted field without allowed values", () => billed({ submit_enrichment: reweigh((fn) => withField(fn, { ...FIELD, items: { type: "string" } })) }), "crm.submit_enrichment: cost.weights.field fields: its allowed values (items.enum) must be exactly the weighted values (email, phone), so that a value without a weight is refused before the call."],
    ["a no-deadline job with a delay", () => billed({ submit_enrichment: reweigh((fn) => ({ ...fn, async: { ...fn.async!, withinMs: 600_000 } })) }), "crm.submit_enrichment: async.noDeadline is true or absent, and excludes async.withinMs: the vendor sets no deadline, or one is declared."],
    ["a no-deadline job set to false", () => billed({ submit_enrichment: reweigh((fn) => ({ ...fn, async: looseJob({ ...fn.async!, noDeadline: false }) })) }), "crm.submit_enrichment: async.noDeadline is true or absent, and excludes async.withinMs: the vendor sets no deadline, or one is declared."],
    ["a quantity of one", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ per: "request", quantity: 1, unit: "credits" }) }) }), "crm.get_contact: cost.quantity must be an integer of 2 or more (absent, a request costs one)."],
    ["a quantity that is not an integer", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ per: "request", quantity: 2.5, unit: "credits" }) }) }), "crm.get_contact: cost.quantity must be an integer of 2 or more (absent, a request costs one)."],
    ["a quantity written as text", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ per: "request", quantity: "3", unit: "credits" }) }) }), "crm.get_contact: cost.quantity must be an integer of 2 or more (absent, a request costs one)."],
    ["a quantity without unit", () => billed({ get_contact: (fn) => ({ ...fn, cost: loose({ per: "request", quantity: 3 }) }) }), "crm.get_contact: cost.unit must be non-empty, and is required per item, with settle or with quantity."],
    ["a quantity per item", () => billed({ submit_enrichment: (fn) => ({ ...fn, cost: loose({ per: "item", items: "contacts", quantity: 3, unit: "credits" }) }) }), "crm.submit_enrichment: cost.quantity goes with per request or page only: per item counts its items."],
    ["several units per page", () => billed({ get_contact: retoken({ per: "page", units: UNITS }) }), "crm.get_contact: cost.units goes with per request only: one request, settled on its one response."],
    ["several units per item", () => billed({ submit_enrichment: (fn) => ({ ...fn, cost: loose({ per: "item", items: "contacts", units: [{ unit: "credits", worst: 1 }] }) }) }), "crm.submit_enrichment: cost.units goes with per request only: one request, settled on its one response."],
    ["several units with a unit", () => billed({ get_contact: retoken({ per: "request", unit: "credits", units: UNITS }) }), "crm.get_contact: cost.units replaces cost.quantity, cost.unit and cost.settle: each unit declares its own."],
    ["several units with a quantity", () => billed({ get_contact: retoken({ per: "request", quantity: 2, units: UNITS }) }), "crm.get_contact: cost.units replaces cost.quantity, cost.unit and cost.settle: each unit declares its own."],
    ["several units with a settle", () => billed({ get_contact: retoken({ per: "request", settle: { path: "used" }, units: UNITS }) }), "crm.get_contact: cost.units replaces cost.quantity, cost.unit and cost.settle: each unit declares its own."],
    ["several units with items", () => billed({ get_contact: retoken({ per: "request", items: "contact_id", units: UNITS }) }), "crm.get_contact: cost.items, cost.times and cost.weights go with per item only."],
    ["no unit in units", () => billed({ get_contact: reunit([]) }), "crm.get_contact: cost.units must list at least one unit."],
    ["units that are not a list", () => billed({ get_contact: retoken({ per: "request", units: { unit: "requests", worst: 1 } }) }), "crm.get_contact: cost.units must list at least one unit."],
    ["a unit without its name", () => billed({ get_contact: reunit([{ worst: 1 }]) }), "crm.get_contact: each of cost.units must be {unit: non-empty, worst, settle?}."],
    ["a unit with an empty name", () => billed({ get_contact: reunit([{ unit: "", worst: 1 }]) }), "crm.get_contact: each of cost.units must be {unit: non-empty, worst, settle?}."],
    ["a unit with an unknown key", () => billed({ get_contact: reunit([{ unit: "requests", worst: 1, price: 3 }]) }), "crm.get_contact: each of cost.units must be {unit: non-empty, worst, settle?}."],
    ["a unit named twice", () => billed({ get_contact: reunit([...UNITS, { unit: "input_tokens", worst: 10 }]) }), "crm.get_contact: cost.units names input_tokens more than once."],
    ["a unit without worst case", () => billed({ get_contact: reunit([{ unit: "requests" }]) }), "crm.get_contact: cost.units requests: worst must be an integer of 1 or more, or {argument, default: an integer of 1 or more}."],
    ["a worst case of zero", () => billed({ get_contact: reunit([{ unit: "requests", worst: 0 }]) }), "crm.get_contact: cost.units requests: worst must be an integer of 1 or more, or {argument, default: an integer of 1 or more}."],
    ["a worst case that is not an integer", () => billed({ get_contact: reunit([{ unit: "requests", worst: 1.5 }]) }), "crm.get_contact: cost.units requests: worst must be an integer of 1 or more, or {argument, default: an integer of 1 or more}."],
    ["a worst case in text", () => billed({ get_contact: reunit([{ unit: "requests", worst: "1" }]) }), "crm.get_contact: cost.units requests: worst must be an integer of 1 or more, or {argument, default: an integer of 1 or more}."],
    ["an argument worst case without default", () => billed({ get_contact: reunit([{ unit: "output_tokens", worst: { argument: "max_output_tokens" } }]) }), "crm.get_contact: cost.units output_tokens: worst must be an integer of 1 or more, or {argument, default: an integer of 1 or more}."],
    ["an argument worst case with a default of zero", () => billed({ get_contact: reunit([{ unit: "output_tokens", worst: { argument: "max_output_tokens", default: 0 } }]) }), "crm.get_contact: cost.units output_tokens: worst must be an integer of 1 or more, or {argument, default: an integer of 1 or more}."],
    ["an argument worst case with an unknown key", () => billed({ get_contact: reunit([{ unit: "output_tokens", worst: { argument: "max_output_tokens", default: 1, max: 9 } }]) }), "crm.get_contact: cost.units output_tokens: worst must be an integer of 1 or more, or {argument, default: an integer of 1 or more}."],
    ["a worst case argument absent from the input", () => billed({ get_contact: reunit([{ unit: "output_tokens", worst: { argument: "max_tokens", default: 1 } }]) }), 'crm.get_contact: cost.units output_tokens: worst.argument "max_tokens" must be an integer argument bounded by a minimum of 1 or more and a maximum (type integer, minimum, maximum), so that the worst case is never zero nor unbounded.'],
    ["a worst case argument that is not an integer", () => billed({ get_contact: (fn) => ({ ...withTokens(fn, { type: "number", minimum: 1, maximum: 8192 }), cost: { per: "request", units: UNITS } }) }), 'crm.get_contact: cost.units output_tokens: worst.argument "max_output_tokens" must be an integer argument bounded by a minimum of 1 or more and a maximum (type integer, minimum, maximum), so that the worst case is never zero nor unbounded.'],
    ["a worst case argument with a minimum of zero", () => billed({ get_contact: (fn) => ({ ...withTokens(fn, { type: "integer", minimum: 0, maximum: 8192 }), cost: { per: "request", units: UNITS } }) }), 'crm.get_contact: cost.units output_tokens: worst.argument "max_output_tokens" must be an integer argument bounded by a minimum of 1 or more and a maximum (type integer, minimum, maximum), so that the worst case is never zero nor unbounded.'],
    ["a worst case argument without maximum", () => billed({ get_contact: (fn) => ({ ...withTokens(fn, { type: "integer", minimum: 1 }), cost: { per: "request", units: UNITS } }) }), 'crm.get_contact: cost.units output_tokens: worst.argument "max_output_tokens" must be an integer argument bounded by a minimum of 1 or more and a maximum (type integer, minimum, maximum), so that the worst case is never zero nor unbounded.'],
    ["a unit settled at a malformed path", () => billed({ get_contact: reunit([{ unit: "input_tokens", worst: 10, settle: { path: "usage..input" } }]) }), "crm.get_contact: cost.units input_tokens: settle must be {path, scale?}, a dotted path."],
    ["a unit settle scale of one", () => billed({ get_contact: reunit([{ unit: "input_tokens", worst: 10, settle: { path: "usage.input_tokens", scale: 1 } }]) }), "crm.get_contact: cost.units input_tokens: settle.scale must be an integer of 2 or more."],
    ["several units on a paginated function", () => billed({ list_contacts: (fn) => ({ ...fn, cost: { per: "request", units: [{ unit: "requests", worst: 1 }] } }) }), "crm.list_contacts: a cost in several units (cost.units) is read in the one response of one request: not on a function with pagination."],
    ["several units on an asynchronous function", () => billed({ submit_enrichment: (fn) => ({ ...fn, cost: { per: "request", units: [{ unit: "credits", worst: 1 }] } }) }), "crm.submit_enrichment: a cost in several units (cost.units) is read in the one response of one request: not on a function with async."],
    ["several units on a long function", () => billed({ get_contact: (fn) => ({ ...tokens(fn), background: true, timeoutMs: 60_000 }) }), "crm.get_contact: a cost in several units (cost.units) is read in the one response of one request: not on a function with background."],
    ["a settled job whose collection settles too", () => billed({ get_enrichment: (fn) => ({ ...fn, cost: SETTLED }) }), "crm.submit_enrichment: its quantity is read in the responses of crm.get_enrichment, which must be neither paginated nor settled on its own."],
  ]

  it("should refuse each malformed cost or job by name, and declare nothing", () => {
    const verdicts = Object.fromEntries(
      REFUSALS.map(([name, definition]) => {
        registerConnectors([describedConnector("crm_before")])
        const message = refusalOf(definition())
        return [name, { message, kept: catalogFunctions().filter((fn) => fn.connector === "crm_before").length }]
      }),
    )
    expect(verdicts).toEqual(Object.fromEntries(REFUSALS.map(([name, , message]) => [name, { message, kept: 6 }])))
  })
})

describe("costsOf and settledQuantities: a cost in several units", () => {
  const fn = billed({ get_contact: tokens }).functions.find((one) => one.name === "crm.get_contact")!

  it("should take the worst case of a unit from its argument when the call gives it, its default otherwise", () => {
    expect(costsOf(fn, { contact_id: "c-1", max_output_tokens: 300 })).toEqual([
      { quantity: 200_000, unit: "input_tokens" },
      { quantity: 300, unit: "output_tokens" },
      { quantity: 1, unit: "requests" },
    ])
    expect(costsOf(fn, { contact_id: "c-1" })?.[1]).toEqual({ quantity: 4096, unit: "output_tokens" })
  })

  it("should refuse an argument that is not an integer of 1 or more, and a settlement without answer", () => {
    expect(() => costsOf(fn, { contact_id: "c-1", max_output_tokens: 0 })).toThrow(ConnectorCostError)
    expect(() => costsOf(fn, { contact_id: "c-1", max_output_tokens: "300" })).toThrow(ConnectorCostError)
    expect(() => settledQuantities(fn, { contact_id: "c-1" }, [])).toThrow(ConnectorCostError)
  })
})

describe("connectorCostUnits: the billed units of each function of a declared connector", () => {
  it("should list the units of several, the one unit, and leave out a function without cost or whose cost counts calls only", () => {
    registerConnectors([
      billed({
        get_company: (fn) => ({ ...fn, cost: { per: "request" } }),
        list_contacts: (fn) => ({ ...fn, cost: { per: "page", unit: "calls" } }),
        get_contact: tokens,
      }),
    ])
    expect(connectorCostUnits("crm")).toEqual({
      "crm.list_contacts": ["calls"],
      "crm.get_contact": ["input_tokens", "output_tokens", "requests"],
      "crm.submit_enrichment": ["fields"],
    })
  })

  it("should refuse a connector that is not declared", () => {
    registerConnectors([billedConnector()])
    expect(() => connectorCostUnits("nope")).toThrow(ConnectorCostError)
  })
})

describe("registerConnectors: a free read (freeRead, rule 28)", () => {
  /** Le connecteur décrit, une fonction (par son nom court) remplacée. */
  const marked = (short: string, change: Change): ConnectorDefinition => {
    const base = describedConnector()
    return { ...base, functions: base.functions.map((fn) => (fn.name === `crm.${short}` ? change(fn) : fn)) }
  }
  const free: Change = (fn) => ({ ...fn, freeRead: true })

  it("should serve a read by GET marked freeRead with the mark, which read runs, and refuse the mark anywhere else by name", () => {
    registerConnectors([marked("get_contact", free)])
    expect(catalogFunctions().find((fn) => fn.name === "crm.get_contact")?.freeRead).toBe(true)
    expect(catalogFunctions().find((fn) => fn.name === "crm.get_company")?.freeRead).toBeUndefined()
    const refused = "freeRead is true only on a read served outside _act, sent by GET, without cost, background or async (rule 28): the function is refused."
    expect([
      refusalOf(marked("rename_contact", free)),
      refusalOf(marked("get_contact", (fn) => ({ ...free(fn), request: { ...fn.request, method: "POST" } }))),
      refusalOf(marked("get_contact", (fn) => ({ ...free(fn), cost: { per: "request" } }))),
      // Une valeur que la fabrique n'écrit jamais, passée par un hôte en JavaScript : refusée, jamais lue comme vraie.
      refusalOf(marked("get_contact", (fn) => ({ ...fn, freeRead: "yes" as unknown as true }))),
    ]).toEqual([`crm.rename_contact: ${refused}`, `crm.get_contact: ${refused}`, `crm.get_contact: ${refused}`, `crm.get_contact: ${refused}`])
  })
})
