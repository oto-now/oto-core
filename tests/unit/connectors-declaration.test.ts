// @vitest-environment node
// Déclaration des connecteurs décrits par l'hôte (story moteur-des-connecteurs-decrits, AC1 à AC4) : sur une définition
// de test écrite dans la forme de la fabrique, les fonctions entrent au catalogue avec l'origine `connecteur`, leur
// JSON Schema servi et validé tel quel ; chaque définition invalide est refusée nommément, et rien n'est déclaré.
import * as z from "zod/v4"
import { afterEach, describe, expect, it } from "vitest"
import { checkArguments } from "../../packages/plateforme/server/catalog/arguments"
import { CatalogRegistrationError, defineErpFunction, registerFunctions } from "../../packages/plateforme/server/catalog/erp"
import { catalogFunctions, describeFunction, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import { functionCatalog } from "../../packages/plateforme/server/find"
import type { ConnectorApiError, ConnectorView, ConnectorFunctionDefinition, ConnectorProbeBalance } from "../../packages/plateforme/server/connectors/definition"
import { errorTable } from "../../packages/plateforme/server/connectors/error-table"
import { describedConnector, markingConnector, timedConnector } from "../factories/described-connector"
import "../helpers/mail-simule"

afterEach(() => {
  registerConnectors([])
  registerFunctions([])
})

const declaredNames = () => catalogFunctions().filter((fn) => fn.connector === "crm").map((fn) => fn.name)

/**
 * Un logo tel que la bibliothèque le stocke : le base64 de `size` octets qui commencent par la signature PNG et le bloc
 * `IHDR` d'une image de `width` × 64 pixels.
 */
function pngLogo(size: number, width = 64): string {
  const bytes = Buffer.alloc(size)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]).copy(bytes)
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(64, 20)
  return bytes.toString("base64")
}

/** Le connecteur de test, une fonction (par son nom court) remplacée par `change`. */
function withFunction(short: string, change: (fn: ConnectorFunctionDefinition) => ConnectorFunctionDefinition): ConnectorView {
  const base = describedConnector()
  return { ...base, functions: base.functions.map((fn) => (fn.name === `crm.${short}` ? change(fn) : fn)) }
}

/** Le connecteur de test, une ligne ajoutée au bout de sa table d'erreurs. */
function withError(error: ConnectorApiError): ConnectorView {
  const base = describedConnector()
  return { ...base, errors: [...base.errors, error] }
}

/** Le connecteur de test, sa sonde (`get_company`) lisant un solde ; `cost` : le coût déclaré de sa fonction. */
function withBalance(balance: ConnectorProbeBalance, cost?: ConnectorFunctionDefinition["cost"]): ConnectorView {
  const base = cost ? withFunction("get_company", (fn) => ({ ...fn, cost })) : describedConnector()
  return { ...base, probe: { function: "crm.get_company", nonEmpty: [], balance } }
}

function refusalOf(definitions: readonly ConnectorView[]): string {
  try {
    registerConnectors(definitions)
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "(declared, no refusal)"
}

describe("registerConnectors", () => {
  it("should add the declared functions to the catalog with the origin connecteur, examples without their title (AC1)", () => {
    registerConnectors([describedConnector()])
    expect(declaredNames()).toEqual([
      "crm.get_company",
      "crm.list_contacts",
      "crm.get_contact",
      "crm.rename_contact",
      "crm.untag_contact",
      "crm_act.post_entry",
    ])
    const contact = findFunction(catalogFunctions(), "crm.get_contact")
    expect([contact?.origin, contact?.class, contact?.examples]).toEqual(["connecteur", "read", [{ contact_id: "c-42" }]])
    expect(typeof findFunction(catalogFunctions(), "crm_act.post_entry")?.summarize).toBe("function")
  })

  it("should serve the JSON Schema of the description as is in the contract, and validate arguments against it (AC2)", () => {
    const definition = describedConnector()
    registerConnectors([definition])
    const fn = findFunction(catalogFunctions(), "crm.get_contact")
    if (!fn) throw new Error("crm.get_contact is not declared")
    const { text, data } = describeFunction(fn, "acme")
    expect(data.arguments_schema).toEqual(definition.functions[2].schema)
    expect(text).toContain("- contact_not_found: No contact with this id. (HTTP 404)")
    expect(text).toContain("- access_rejected: Crm refused access: the key is invalid or lacks the scope.")
    expect(checkArguments(fn.schema, { contact_id: "c-42" }).success).toBe(true)
    expect(checkArguments(fn.schema, { contact_id: "C 42", extra: 1 })).toEqual({
      success: false,
      issues: [
        { path: [], message: 'Unrecognized key: "extra"', code: "unrecognized_keys" },
        { path: ["contact_id"], message: 'must match pattern "^[a-z0-9_-]{1,40}$"', code: "pattern" },
      ],
    })
    expect(checkArguments(fn.schema, {})).toEqual({ success: false, issues: [{ path: ["contact_id"], message: "Required", code: "required" }] })
  })

  it("should accept a description, a PNG logo of 16 KB and a logo domain, and serve the description in the contract and atop the connector in the list", () => {
    const description = "Crm is the sales CRM of the team. Use it for companies and their contacts, never for invoices."
    registerConnectors([{ ...describedConnector(), description, logo: pngLogo(16 * 1024), logoDomain: "crm.example.co.uk" }])
    const contact = findFunction(catalogFunctions(), "crm.get_contact")
    if (!contact) throw new Error("crm.get_contact is not declared")
    const lines = describeFunction(contact, "acme").text.split("\n")
    expect(lines.slice(1, 3)).toEqual([contact.description, `About the connector crm: ${description}`])
    const list = functionCatalog(catalogFunctions().filter((fn) => fn.connector === "crm"), [], "acme").text.split("\n")
    expect(list[1]).toBe("crm: Crm is the sales CRM of the team.")
  })

  it("should serve neither line for a connector without a description", () => {
    registerConnectors([{ ...describedConnector(), description: "A".repeat(2000) }, describedConnector("other")])
    const contact = findFunction(catalogFunctions(), "other.get_contact")
    if (!contact) throw new Error("other.get_contact is not declared")
    expect(describeFunction(contact, "acme").text).not.toContain("About the connector")
    const list = functionCatalog(catalogFunctions().filter((fn) => fn.connector === "other"), [], "acme").text.split("\n")
    expect(list[1]).toBe("other:")
  })

  it("should replace the whole declaration at each call, so that a hot reload doubles nothing (AC1)", () => {
    registerConnectors([describedConnector()])
    registerConnectors([describedConnector()])
    expect(declaredNames()).toHaveLength(6)
    registerConnectors([])
    expect(declaredNames()).toEqual([])
  })

  const REFUSALS: [string, () => ConnectorView[], string][] = [
    ["an invalid name", () => [{ ...describedConnector(), name: "Crm" }], 'Invalid connector name "Crm": lowercase ASCII letters, digits and _, starting with a letter, 40 characters at most.'],
    ["a namespace of the package", () => [describedConnector("mail")], "Connector mail: the namespace is already served by another source."],
    ["a duplicate", () => [describedConnector(), describedConnector()], "Duplicate connector crm in registerConnectors."],
    // `connector.description` et `connector.logo_domain` du format (oto-now/connectors#244).
    ["an empty description", () => [{ ...describedConnector(), description: "  " }], "crm: description must be 1 to 2000 characters."],
    ["a description too long", () => [{ ...describedConnector(), description: "a".repeat(2001) }], "crm: description must be 1 to 2000 characters."],
    ["a description that is not text", () => [{ ...describedConnector(), description: 42 } as unknown as ConnectorView], "crm: description must be 1 to 2000 characters."],
    // Le logo stocké par la bibliothèque : base64 sans préfixe d'une image PNG de 64 × 64 pixels et 16 Ko au plus.
    ...(
      [
        ["a logo over 16 KB", pngLogo(16 * 1024 + 1)],
        ["a logo that is not a PNG", Buffer.from("GIF89a-not-a-png-but-long-enough").toString("base64")],
        ["a PNG logo of 32 × 64 pixels", pngLogo(64, 32)],
        ["a logo with a data: prefix", `data:image/png;base64,${pngLogo(64)}`],
        ["a logo that is not base64", `${pngLogo(64)}!`],
        ["an empty logo", ""],
      ] as const
    ).map(([cas, logo]): [string, () => ConnectorView[], string] => [cas, () => [{ ...describedConnector(), logo }], "crm: logo must be a base64 PNG of 64x64 pixels and 16 KB at most."]),
    // Un nombre, que le type refuse : la déclaration vient d'un module JavaScript de l'hôte, que rien ne type.
    ["a logo that is not text", () => [{ ...describedConnector(), logo: 42 } as unknown as ConnectorView], "crm: logo must be a base64 PNG of 64x64 pixels and 16 KB at most."],
    ...(["https://crm.example.test", "crm.example.test/app", "Crm.Example.test", "crm.example.test:443", "crm", "crm.example.test.", "-crm.example.test", ""] as const).map(
      (logoDomain): [string, () => ConnectorView[], string] => [
        `a logo domain ${JSON.stringify(logoDomain)}`,
        () => [{ ...describedConnector(), logoDomain }],
        "crm: logoDomain must be a lowercase domain name, without scheme, port or path (example.com).",
      ],
    ),
    // Les `modes` portés depuis la bibliothèque, sans défaut (écran Connecteurs, oto-core#103).
    [
      "no modes",
      () => [{ ...describedConnector(), modes: undefined } as unknown as ConnectorView],
      "crm: modes must list who serves an account (platform, byo_user, byo_org).",
    ],
    ["empty modes", () => [{ ...describedConnector(), modes: [] }], "crm: modes must list who serves an account (platform, byo_user, byo_org)."],
    [
      "an unknown mode",
      () => [{ ...describedConnector(), modes: ["byo_user", "byo_team"] } as unknown as ConnectorView],
      'crm: mode "byo_team" is unknown: platform, byo_user, byo_org.',
    ],
    // `accountsNeverShared` : un connecteur qui admet un compte commun, ou qu'aucune personne n'ouvre, le contredit.
    ["accountsNeverShared false", () => [{ ...describedConnector(), modes: ["byo_user"], accountsNeverShared: false } as unknown as ConnectorView], "crm: accountsNeverShared is true, or absent."],
    [
      "accounts never shared with organisation accounts",
      () => [{ ...describedConnector(), modes: ["byo_user", "byo_org"], accountsNeverShared: true }],
      "crm: accountsNeverShared does not go with the mode byo_org: an account is always one person's own.",
    ],
    [
      "accounts never shared that no person opens",
      () => [{ ...describedConnector(), modes: ["platform"], accountsNeverShared: true }],
      "crm: accountsNeverShared needs an access each person opens for themselves: byo_user, oauth2_user or accountIdentity.",
    ],
    ["a mode twice", () => [{ ...describedConnector(), modes: ["byo_org", "byo_org"] }], "crm: modes lists a mode twice."],
    ["an http address", () => [{ ...describedConnector(), baseUrl: "http://crm.example.test" }], "crm: baseUrl must start with https:// or with a url setting."],
    [
      "basic authentication on a field the credential does not declare",
      () => [{ ...describedConnector(), auth: { kind: "basic", username: "api_id", password: "api_key" } }],
      "crm: auth basic must name credential fields: password, and username when it declares one.",
    ],
    [
      "basic authentication without password",
      () => [{ ...describedConnector(), auth: { kind: "basic", username: "api_key" } as unknown as ConnectorView["auth"] }],
      "crm: auth basic must name credential fields: password, and username when it declares one.",
    ],
    [
      "a key in the query with a prefix",
      () => [{ ...describedConnector(), auth: { kind: "api_key", in: "query", name: "key", prefix: "Key ", key: "api_key" } as unknown as ConnectorView["auth"] }],
      "crm: auth api_key: a key in the query takes no prefix.",
    ],
    [
      "a key in the query that an argument would replace",
      () => [{ ...describedConnector(), auth: { kind: "api_key", in: "query", name: "limit", key: "api_key" } }],
      "crm.list_contacts: a constant or argument query parameter would replace the authentication parameter limit.",
    ],
    [
      "an address citing an unknown setting",
      () => [{ ...describedConnector(), baseUrl: "https://{tenant}.crm.example.test" }],
      "crm: baseUrl cites {tenant}, which is not a setting.",
    ],
    [
      "a url setting in the middle of an address",
      () => [{ ...describedConnector(), settings: [{ name: "server", label: "Server", type: "url" }], baseUrl: "https://crm.example.test/{server}" }],
      "crm: baseUrl: url setting {server} must open the address, alone.",
    ],
    [
      "an address per region missing a choice",
      () => [
        {
          ...describedConnector(),
          baseUrl: undefined,
          settings: [{ name: "region", label: "Region", type: "choice", choices: ["us", "eu"] }],
          baseUrls: { setting: "region", values: { us: "https://us.crm.example.test" } },
        },
      ],
      "crm: baseUrl must give one address to each choice of region.",
    ],
    [
      "a text setting whose pattern is not anchored",
      () => [{ ...describedConnector(), settings: [{ name: "domain", label: "Domain", type: "text", pattern: "[a-z]+" }] }],
      'crm: setting "domain": pattern must be anchored (^…$).',
    ],
    [
      "a schema that is not strict",
      () => [withFunction("get_company", (fn) => ({ ...fn, schema: { type: "object", properties: {} } }))],
      "crm.get_company: schema must be a strict object (type object, additionalProperties false): unknown keys are refused, not ignored.",
    ],
    [
      "a schema Ajv cannot compile",
      () => [withFunction("get_company", (fn) => ({ ...fn, schema: { type: "object", additionalProperties: false, properties: { a: { type: "texte" } } } }))],
      "crm.get_company: schema is not a valid JSON Schema 2020-12 (schema is invalid: data/properties/a/type must be equal to one of the allowed values, data/properties/a/type must be array, data/properties/a/type must match a schema in anyOf).",
    ],
    [
      "an example the schema refuses",
      () => [withFunction("get_contact", (fn) => ({ ...fn, examples: [{ title: "Bad", input: { contact_id: 42 } }] }))],
      "crm.get_contact: examples[0] does not match the schema (contact_id: must be string).",
    ],
    [
      "a function outside its namespace",
      () => [withFunction("get_company", (fn) => ({ ...fn, name: "erp.get_company" }))],
      'Invalid function name "erp.get_company" in crm: expected crm.<name> in lowercase ASCII letters, digits and _, 64 characters at most.',
    ],
    [
      "a sensitive function without a summary",
      () => [withFunction("post_entry", (fn) => ({ ...fn, confirm: undefined }))],
      "crm.post_entry: a sensitive function needs confirm.summary (two-step confirmation).",
    ],
    [
      "a header that would replace the authentication",
      () => [{ ...describedConnector(), headers: { Authorization: "Basic x" } }],
      "crm.get_company: a constant or argument header would replace the authentication header authorization.",
    ],
    [
      "a list in the query without queryArrays",
      () => [{ ...describedConnector(), queryArrays: undefined }],
      "crm.list_contacts: list argument tags in the query needs the connector's queryArrays.",
    ],
    [
      "a cursor that goes nowhere",
      () => [withFunction("list_contacts", (fn) => ({ ...fn, pagination: { kind: "cursor", requestParam: "page_token", next: "next_cursor", maxPages: 3 } }))],
      "crm.list_contacts: pagination requestParam page_token is not an argument placed in the query or the body.",
    ],
    [
      "a check of an unknown kind",
      () => [withFunction("post_entry", (fn) => ({ ...fn, checks: [{ kind: "formula", refusal: "entry_unbalanced", items: "lines", fields: ["debit", "credit"] }] }))],
      "crm.post_entry: check formula is not supported, or names no refusal of the function (equal_sums with items and two fields).",
    ],
    [
      "a mark outside the closed list",
      () => [withError({ status: 402, code: "payment", message: "Pay.", marksAccount: "banned" as never })],
      "crm: error payment: marksAccount must be credential_rejected or quota_exhausted.",
    ],
    [
      "a body condition of another shape",
      () => [withError({ status: 402, code: "payment", message: "Pay.", body: { path: "error.code", equals: [] } })],
      "crm: error payment: body equals must list distinct text, number or boolean values.",
    ],
    [
      "a body condition with both operators",
      () => [withError({ status: 402, code: "payment", message: "Pay.", body: { path: "message", equals: ["spent"], contains: ["spent"] } as never })],
      "crm: error payment: body must be {path, equals} or {path, contains}.",
    ],
    [
      "a body condition without operator",
      () => [withError({ status: 402, code: "payment", message: "Pay.", body: { path: "message" } as never })],
      "crm: error payment: body must be {path, equals} or {path, contains}.",
    ],
    [
      "a body condition that contains nothing",
      () => [withError({ status: 402, code: "payment", message: "Pay.", body: { path: "message", contains: [] } })],
      "crm: error payment: body contains must list distinct non-empty texts.",
    ],
    [
      "a body condition that contains an empty text",
      () => [withError({ status: 402, code: "payment", message: "Pay.", body: { path: "message", contains: ["spent", ""] } })],
      "crm: error payment: body contains must list distinct non-empty texts.",
    ],
    [
      "a body condition that contains a number",
      () => [withError({ status: 402, code: "payment", message: "Pay.", body: { path: "message", contains: [402] as never } })],
      "crm: error payment: body contains must list distinct non-empty texts.",
    ],
    [
      "a body condition that contains a text twice",
      () => [withError({ status: 402, code: "payment", message: "Pay.", body: { path: "message", contains: ["spent", "spent"] } })],
      "crm: error payment: body contains must list distinct non-empty texts.",
    ],
    [
      "a 2xx status without a body condition",
      () => [withError({ status: 200, code: "no_credits", message: "Spent.", marksAccount: "quota_exhausted" })],
      "crm: error no_credits: a 2xx status needs a body condition, or every success would be refused.",
    ],
    [
      "a refused key marked on a 403 alone",
      () => [withError({ status: [402, 403], code: "denied", message: "Denied.", marksAccount: "credential_rejected" })],
      "crm: error denied: a 403 without a body condition cannot mark credential_rejected (a missing right is not a refused key).",
    ],
    [
      "spent credits marked on a 429 alone",
      () => [{ ...describedConnector(), errors: [{ status: 429, code: "spent", message: "Spent.", marksAccount: "quota_exhausted" }] }],
      "crm: error spent: a 429 without a body condition cannot mark quota_exhausted (a rate limit is not spent credits).",
    ],
    [
      "a marking entry to retry",
      () => [withError({ status: 402, code: "spent", message: "Spent.", retryable: true, marksAccount: "quota_exhausted" })],
      "crm: error spent: an entry that marks the account is not retryable.",
    ],
    [
      "a body condition after a plain entry of the same status",
      () => [withError({ status: 400, code: "expired", message: "Expired.", body: { path: "error.code", equals: [190] }, marksAccount: "credential_rejected" })],
      "crm: error expired: its body condition comes after an entry without one for status 400, so it is never read.",
    ],
    [
      "a refusal that marks on a text condition",
      () => [withFunction("get_contact", (fn) => ({ ...fn, refusals: [...fn.refusals, { code: "spent", when: "credits are spent", message: "Spent.", marksAccount: "quota_exhausted" }] }))],
      "crm.get_contact: refusal spent: a refusal with body or marksAccount needs an HTTP status in when, not a text condition.",
    ],
    [
      "a probe with a required argument",
      () => [{ ...describedConnector(), probe: { function: "crm.get_contact", nonEmpty: ["email"] } }],
      "crm: probe must name a read function of the connector without required arguments, and list nonEmpty paths.",
    ],
    [
      "a probe that reads a balance with a function that costs",
      () => [withBalance({ path: "credits.remaining", min: 1, unit: "credits" }, { per: "request" })],
      "crm: probe crm.get_company reads a balance, so it must declare no cost: one never pays to learn whether one can pay.",
    ],
    ["a function timeout equal to the connector's", () => [timedConnector(5_000)], "crm.get_company: timeoutMs equals the connector's (5000): it says nothing, drop it."],
    // Une fonction longue (`background`, règle 21 de la fabrique) : son propre délai, et `true` seul ; les quatre codes
    // de la règle sont joués par les cas communs (`connectors-background.test.ts`).
    [
      "a long function without its own timeout",
      () => [withFunction("get_company", (fn) => ({ ...fn, background: true }))],
      "crm.get_company: a long function declares its own timeout, that of the call itself without the queue, never the connector's (background_no_timeout).",
    ],
    [
      "a background that is not true",
      () => [withFunction("get_company", (fn) => ({ ...fn, timeoutMs: 120_000, background: false }) as unknown as ConnectorFunctionDefinition)],
      "crm.get_company: background is true or absent.",
    ],
    ["a requirement this package does not honour", () => [withFunction("get_contact", (fn) => ({ ...fn, requires: ["confirm.reads", "later.feature"] }))], 'crm.get_contact: requires "later.feature", which this package does not honour: the function is refused, not run without it.'],
    ["an empty list of requirements", () => [withFunction("get_contact", (fn) => ({ ...fn, requires: [] }))], "crm.get_contact: requires lists what the host must honour, or is absent."],
    ["an unknown key on a function", () => [withFunction("get_contact", (fn) => ({ ...fn, retries: 3 }) as ConnectorFunctionDefinition)], "crm.get_contact: unknown key retries: this package does not execute it, so the function is refused, not run otherwise."],
    ...(
      [
        ["a function timeout that is not an integer", 1_500.5],
        ["a function timeout under one second", 999],
        ["a function timeout above the connector's bound", 300_001],
      ] as const
    ).map(([what, timeoutMs]): [string, () => ConnectorView[], string] => [
      what,
      () => [timedConnector(timeoutMs as number)],
      "crm.get_company: timeoutMs must be an integer from 1000 to 300000.",
    ]),
    ...(
      [
        ["an empty balance path", { path: "", min: 1, unit: "credits" }],
        ["a balance path with an empty segment", { path: "credits..remaining", min: 1, unit: "credits" }],
        ["a balance path with a leading dot", { path: ".credits", min: 1, unit: "credits" }],
        ["a balance path with a space", { path: "credits remaining", min: 1, unit: "credits" }],
        ["a balance threshold that is not a number", { path: "credits", min: "1", unit: "credits" }],
        ["a negative balance threshold", { path: "credits", min: -1, unit: "credits" }],
        ["an infinite balance threshold", { path: "credits", min: Number.POSITIVE_INFINITY, unit: "credits" }],
        ["a balance without unit", { path: "credits", min: 1 }],
        ["a balance with an empty unit", { path: "credits", min: 1, unit: "" }],
        ["a balance with an unknown key", { path: "credits", min: 1, unit: "credits", covers: "quota" }],
      ] as const
    ).map(([what, balance]): [string, () => ConnectorView[], string] => [
      what,
      () => [withBalance(balance as unknown as ConnectorProbeBalance)],
      "crm: probe balance must give a dotted path, a min of zero or more and a unit, and nothing else.",
    ]),
  ]

  it("should refuse each invalid definition by name, and declare nothing (AC3)", () => {
    const verdicts = Object.fromEntries(
      REFUSALS.map(([name, definitions]) => {
        registerConnectors([describedConnector("crm_before")])
        const message = refusalOf(definitions())
        return [name, { message, kept: catalogFunctions().filter((fn) => fn.connector === "crm_before").length }]
      }),
    )
    expect(verdicts).toEqual(Object.fromEntries(REFUSALS.map(([name, , message]) => [name, { message, kept: 6 }])))
  })

  it("should accept a function timeout shorter or longer than the connector's, from one second to the connector's bound", () => {
    for (const timeoutMs of [1_000, 2_000, 60_000, 300_000]) {
      registerConnectors([timedConnector(timeoutMs)])
      expect(declaredNames()).toHaveLength(6)
    }
  })

  it("should accept a probe that reads a balance with a function that declares no cost, and a probe without balance whose function costs", () => {
    registerConnectors([withBalance({ path: "accounts.0.balance", min: 0, unit: "EUR" })])
    expect(declaredNames()).toHaveLength(6)
    registerConnectors([withFunction("get_company", (fn) => ({ ...fn, cost: { per: "request" } }))])
    expect(declaredNames()).toHaveLength(6)
  })

  it("should accept the service's refusal signal (body, marksAccount) and give a marking row the code of its mark", () => {
    const definition = markingConnector()
    registerConnectors([definition])
    expect(declaredNames()).toHaveLength(6)
    // La première fonction n'a pas de refus propre : sa table est celle du connecteur.
    const fn = definition.functions[0]
    expect(fn.refusals).toEqual([])
    expect(errorTable(definition, fn).map(({ status, code, refusal, body }) => ({ status, code, refusal, body: body !== undefined }))).toEqual([
      { status: 200, code: "quota_exhausted", refusal: "no_credits", body: true },
      { status: 400, code: "credential_rejected", refusal: "authorization_expired", body: true },
      { status: 400, code: "invalid_arguments", refusal: "invalid_request", body: false },
      { status: 401, code: "credential_rejected", refusal: "key_rejected", body: false },
      { status: 403, code: "upstream_error", refusal: "scope_missing", body: false },
      { status: 429, code: "rate_limited", refusal: "rate_limited", body: false },
    ])
  })

  it("should keep the namespaces of the application functions and of the declared connectors apart (AC3)", () => {
    registerFunctions([
      defineErpFunction({ name: "erp.lookup", class: "read", description: "Reads.", schema: z.strictObject({}), examples: [{}], run: async () => ({ text: "ok" }) }),
    ])
    expect(refusalOf([describedConnector("erp")])).toBe("Connector erp: the namespace is already served by another source.")
    registerFunctions([])
    registerConnectors([describedConnector()])
    expect(() =>
      registerFunctions([
        defineErpFunction({ name: "crm.lookup", class: "read", description: "Reads.", schema: z.strictObject({}), examples: [{}], run: async () => ({ text: "ok" }) }),
      ]),
    ).toThrow('Namespace "crm" of crm.lookup is already served by another source.')
  })

  it("should serve a function that engages under <connector>_act, its connector unchanged, and keep that namespace", () => {
    registerConnectors([describedConnector()])
    const engaging = catalogFunctions().filter((fn) => fn.name.startsWith("crm_act."))
    expect(engaging.map((fn) => [fn.name, fn.connector, fn.class])).toEqual([["crm_act.post_entry", "crm", "sensitive"]])
    expect(findFunction(catalogFunctions(), "crm.post_entry")).toBeNull()
    expect(() =>
      registerFunctions([
        defineErpFunction({ name: "crm_act.lookup", class: "read", description: "Reads.", schema: z.strictObject({}), examples: [{}], run: async () => ({ text: "ok" }) }),
      ]),
    ).toThrow('Namespace "crm_act" of crm_act.lookup is already served by another source.')
    registerConnectors([])
    registerFunctions([
      defineErpFunction({ name: "crm_act.lookup", class: "read", description: "Reads.", schema: z.strictObject({}), examples: [{}], run: async () => ({ text: "ok" }) }),
    ])
    expect(refusalOf([describedConnector()])).toBe("Connector crm: the namespace is already served by another source.")
    expect(refusalOf([describedConnector("crm_act")])).toBe("Connector crm_act: a name ending in _act is kept for the functions of a connector that engage.")
  })
})
