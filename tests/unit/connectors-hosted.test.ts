// @vitest-environment node
// Le compte de l'hôte et le compte rattaché (`connecteurs-et-comptes.md` § Compte de l'hôte et compte rattaché), sans
// base : la déclaration (`holder`, `accountIdentity`, `act`, lecteur et port de l'hôte) et ses refus nommés ;
// l'assemblage à l'appel de la clé de l'hôte et de l'identifiant du compte dans l'adresse ; les champs de l'hôte
// absents ; et les décisions pures du retour du branchement : la date du tiers, les candidats, le choix après sondes.
import { randomBytes } from "crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { FunctionContext } from "../../packages/plateforme/server/catalog/define"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { catalogFunctions, findFunction } from "../../packages/plateforme/server/catalog/registry"
import { admittedOwnerKinds, formOwnerKinds } from "../../packages/plateforme/server/connectors/account-owners"
import { connectorAccountForms } from "../../packages/plateforme/server/connectors/account-secret"
import { registerConnectors, type ConnectorOptions } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorView } from "../../packages/plateforme/server/connectors/definition"
import { readHostFields } from "../../packages/plateforme/server/connectors/host-fields"
import { chooseHostedCandidate, hostedCandidates, hostedCreatedAt } from "../../packages/plateforme/server/connectors/hosted-link"
import { hostedRefusal, settleHostedReturn } from "../../packages/plateforme/server/connectors/hosted-refusals"
import type { Fetch } from "../../packages/plateforme/server/connectors/http"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { consentConnector, describedConnector, fakeHostedLinks, HOSTED_TERMS, hostedConnector, leveledConsentConnector, memoryTokens } from "../factories/described-connector"
import { loggedText } from "../helpers/logs"

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const key = () => `hk_${randomBytes(12).toString("hex")}`

afterEach(() => {
  registerConnectors([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function refusalOf(definitions: readonly ConnectorView[], options: ConnectorOptions = {}): string {
  try {
    registerConnectors(definitions, options)
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "(declared, no refusal)"
}

/** Le connecteur rattaché de test, une fonction (par son nom court) remplacée par `change`. */
function hostedWith(short: string, change: (fn: ConnectorView["functions"][number]) => object): ConnectorView {
  const base = hostedConnector()
  return { ...base, functions: base.functions.map((fn) => (fn.name === `crm.${short}` ? (change(fn) as typeof fn) : fn)) }
}

describe("declaring host fields, account identity and act", () => {
  it("should declare a hosted connector with the host's reader and port, and keep them for the call and the link", () => {
    const reader = () => ({ api_key: key() })
    const { port } = fakeHostedLinks()
    registerConnectors([hostedConnector()], { hostCredentials: { crm: reader }, hostedLinks: { crm: port }, hostedTerms: { crm: HOSTED_TERMS } })
    const declared = declaredConnector("crm")?.accesses[0]
    expect([declared?.hostCredentials, declared?.hostedLinks, catalogFunctions().filter((fn) => fn.connector === "crm")]).toEqual([reader, port, expect.any(Array)])
    expect(catalogFunctions().filter((fn) => fn.connector === "crm")).toHaveLength(6)
  })

  const REFUSALS: [string, () => ConnectorView[], string][] = [
    ["an unknown holder", () => [{ ...describedConnector(), credential: [{ name: "api_key", label: "API key", secret: true, holder: "tenant" as "host" }] }], 'crm: credential field api_key has holder "tenant": account or host.'],
    ["an account identity on a consent connector", () => [{ ...consentConnector(), accountIdentity: { name: "account_id", label: "Account", pattern: "^[a-z]+$" } }], "crm: accountIdentity does not go with oauth2_user: a consent's account is the person's own."],
    // Les niveaux d'accès n'existent que sous `oauth2_user`, que l'identité d'un compte rattaché refuse : refus explicite.
    ["access levels with an account identity", () => [{ ...leveledConsentConnector(), accountIdentity: { name: "account_id", label: "Account", pattern: "^[a-z]+$" } }], "crm: accountIdentity does not go with oauth2_user: a consent's account is the person's own."],
    ["an identity pattern that is not anchored", () => [{ ...hostedConnector(), accountIdentity: { name: "account_id", label: "Account", pattern: "[a-z]+" } }], "crm: accountIdentity: pattern must be anchored (^…$)."],
    ["an identity pattern that does not compile", () => [{ ...hostedConnector(), accountIdentity: { name: "account_id", label: "Account", pattern: "^[a-z$" } }], "crm: accountIdentity: pattern is not a valid regular expression."],
    ["an identity named like a credential field", () => [{ ...hostedConnector(), accountIdentity: { name: "api_key", label: "Account", pattern: "^[a-z]+$" } }], "crm: credential fields, settings and the account identity need distinct names."],
    ["an address that does not cite the identity", () => [{ ...hostedConnector(), baseUrl: "https://crm.example.test/v2" }], "crm: baseUrl must cite the account identity {account_id}, after the host."],
    ["an identity in the host", () => [{ ...hostedConnector(), baseUrl: "https://{account_id}.crm.example.test/v2" }], "crm: baseUrl: the account identity {account_id} may only follow the host."],
    ["an argument carrying the identity", () => [hostedWith("get_contact", (fn) => ({ ...fn, schema: { ...fn.schema, properties: { ...(fn.schema.properties as object), account_id: { type: "string" } } } }))], "crm.get_contact: no argument may carry the account identity account_id: it comes from the account, never from the agent."],
    ["a function without act", () => [hostedWith("get_company", (fn) => ({ ...fn, act: undefined }))], "crm.get_company: act must be true (the function engages or destroys) or false."],
    ["a read function that acts", () => [hostedWith("get_company", (fn) => ({ ...fn, act: true }))], "crm.get_company: a read function never engages: act must be false."],
    ["a sensitive function that does not act", () => [hostedWith("post_entry", (fn) => ({ ...fn, act: false }))], "crm.post_entry: a sensitive function engages: act must be true."],
  ]

  it("should refuse each invalid definition by name, and declare nothing", () => {
    const verdicts = Object.fromEntries(
      REFUSALS.map(([name, definitions]) => {
        registerConnectors([describedConnector("crm_before")])
        const message = refusalOf(definitions())
        return [name, { message, kept: catalogFunctions().filter((fn) => fn.connector === "crm_before").length }]
      }),
    )
    expect(verdicts).toEqual(Object.fromEntries(REFUSALS.map(([name, , message]) => [name, { message, kept: 6 }])))
  })

  const REGISTRATION_REFUSALS: [string, ConnectorOptions, string][] = [
    ["a reader for an undeclared connector", { hostCredentials: { other: () => ({}) } }, "Host credentials for other: no connector of this name with a host field is declared."],
    ["a reader that is not a function", { hostCredentials: { crm: { api_key: "x" } as unknown as () => Record<string, string> } }, "Host credentials for crm must be a function that returns the host fields."],
    ["a port for an undeclared connector", { hostedLinks: { other: fakeHostedLinks().port } }, "Hosted links for other: no connector of this name with an accountIdentity is declared."],
    ["a port without its three methods", { hostedLinks: { crm: { createLink: async () => ({ url: "https://x.test" }) } as never } }, "Hosted links for crm need createLink, listAccounts and probe."],
  ]

  it("should refuse each invalid reader or port at registration", () => {
    const verdicts = Object.fromEntries(REGISTRATION_REFUSALS.map(([name, options]) => [name, refusalOf([hostedConnector()], options)]))
    expect(verdicts).toEqual(Object.fromEntries(REGISTRATION_REFUSALS.map(([name, , message]) => [name, message])))
  })

  it("should refuse a reader for a connector without any host field", () => {
    expect(refusalOf([describedConnector()], { hostCredentials: { crm: () => ({ api_key: "x" }) } })).toBe("Host credentials for crm: no connector of this name with a host field is declared.")
  })
})

describe("the account form of a connector where each person connects their own", () => {
  // `platform` seul sert la clé de l'hôte, mais sur un compte rattaché ou un consentement chacun connecte le sien :
  // l'écran lui offre « Connecter mon compte », que la 1.8.0 avait retiré avec le formulaire des connecteurs `platform`.
  it("should give a platform-only hosted connector a personal form, ready when the host gives its port", () => {
    const { port } = fakeHostedLinks()
    registerConnectors([hostedConnector()], { hostCredentials: { crm: () => ({ api_key: key() }) }, hostedLinks: { crm: port }, hostedTerms: { crm: HOSTED_TERMS } })
    const form = connectorAccountForms().find((candidate) => candidate.connector === "crm")
    expect(form).toMatchObject({ consent: false, hosted: { ready: true }, ownerKinds: ["user"], fields: [] })
  })

  it("should offer the person on a platform-only consent connector, and nobody on a host key alone", () => {
    expect(formOwnerKinds({ ...consentConnector(), modes: ["platform"] })).toEqual(["user"])
    expect(formOwnerKinds({ ...hostedConnector(), accountIdentity: undefined })).toEqual([])
  })

  it("should not admit a personal account created by hand on a platform-only hosted connector: it is born of its link", () => {
    expect(admittedOwnerKinds(hostedConnector())).toEqual(["org", "team"])
  })
})

describe("assembling a call on a hosted account", () => {
  function context(fields: Record<string, string>, linkedId?: string): FunctionContext {
    const credential = { fields, settings: {}, tokens: memoryTokens(), ...(linkedId !== undefined ? { linkedId } : {}) }
    return { credential, account: { id: `account-${randomBytes(4).toString("hex")}` } } as unknown as FunctionContext
  }

  it("should put the host's key in its header and the account's id in the base address, never in an argument", async () => {
    const hostKey = key()
    registerConnectors([hostedConnector()], { hostCredentials: { crm: () => ({ api_key: hostKey }) } })
    const send = vi.fn<Fetch>(async () => json({ items: [], has_more: false }))
    vi.stubGlobal("fetch", send)
    const fn = findFunction(catalogFunctions(), "crm.list_contacts")
    if (!fn) throw new Error("crm.list_contacts is not declared")
    await fn.run(context({ api_key: hostKey }, "acc_42-x"), {} as never)
    const [url, init] = send.mock.calls[0]
    expect([url, new Headers(init.headers).get("x-api-key")]).toEqual(["https://crm.example.test/v2/acc_42-x/contacts?view=full", hostKey])
  })

  it("should refuse, without sending, an account opened without its id", async () => {
    registerConnectors([hostedConnector()])
    vi.spyOn(console, "error").mockImplementation(() => {})
    const send = vi.fn<Fetch>(async () => json({}))
    vi.stubGlobal("fetch", send)
    const fn = findFunction(catalogFunctions(), "crm.get_company")
    if (!fn) throw new Error("crm.get_company is not declared")
    const error = await fn.run(context({ api_key: key() }), {} as never).then(
      () => null,
      (reason: unknown) => reason,
    )
    expect([error instanceof PlatformError && error.code, send.mock.calls]).toEqual(["internal", []])
  })
})

describe("reading the host's fields", () => {
  const declaredWith = (options: ConnectorOptions) => {
    registerConnectors([hostedConnector()], options)
    const declared = declaredConnector("crm")?.accesses[0]
    if (!declared) throw new Error("crm is not declared")
    return declared
  }
  const message = "Hosted Crm needs the API key of this application, which is not configured. Ask whoever runs this application to configure it."
  const org = { id: "0b5e8f1c-2d3a-4c5b-8e6f-7a8b9c0d1e2f", slug: "acme", name: "Acme", prefix: "acme", brand: {}, domains: null }

  it("should give the host's fields read at each call", () => {
    let current = key()
    const declared = declaredWith({ hostCredentials: { crm: () => ({ api_key: current }) } })
    expect(readHostFields(declared, org)).toEqual({ api_key: current })
    current = key()
    expect(readHostFields(declared, org)).toEqual({ api_key: current })
  })

  it("should refuse without a usable reader, naming the field and nothing of the reader", () => {
    const readers: [string, ConnectorOptions][] = [
      ["no reader", {}],
      ["a reader that throws", { hostCredentials: { crm: () => { throw new Error("vault down: hk_leaked") } } }],
      ["a reader without the field", { hostCredentials: { crm: () => ({}) } }],
      ["a reader with an empty field", { hostCredentials: { crm: () => ({ api_key: "  " }) } }],
    ]
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const verdicts = Object.fromEntries(
      readers.map(([name, options]) => {
        const declared = declaredWith(options)
        let thrown: unknown
        try {
          readHostFields(declared, org)
        } catch (error) {
          thrown = error
        }
        return [name, thrown instanceof PlatformError && [thrown.code, thrown.message]]
      }),
    )
    expect(verdicts).toEqual(Object.fromEntries(readers.map(([name]) => [name, ["not_enabled", message]])))
    expect(loggedText(logged)).not.toContain("hk_leaked")
  })

  // Un connecteur que l'application paie, ouvert organisation par organisation : le lecteur reçoit l'organisation qui
  // appelle, et `null` refuse pour elle seule.
  it("should give the reader the organisation that calls, and refuse it by name when the reader keeps its key from it", () => {
    const opened = new Set(["acme"])
    const asked: unknown[] = []
    const declared = declaredWith({
      hostCredentials: {
        crm: (context) => {
          asked.push(context)
          return opened.has(context.org.slug) ? { api_key: "hk_open" } : null
        },
      },
    })
    let refusal: unknown
    try {
      readHostFields(declared, { ...org, id: "1c6f9a2d-3e4b-4d6c-9f7a-8b9cad0e1f30", slug: "nouvelle", name: "Nouvelle" })
    } catch (error) {
      refusal = error
    }
    expect({
      opened: readHostFields(declared, org),
      refusal: refusal instanceof PlatformError && [refusal.code, refusal.message, refusal.details],
      asked,
    }).toEqual({
      opened: { api_key: "hk_open" },
      refusal: ["not_enabled", "Hosted Crm is not open to Nouvelle with the key of this application. Ask whoever runs this application to open it.", { reason: "host_closed" }],
      asked: [{ org: { id: "1c6f9a2d-3e4b-4d6c-9f7a-8b9cad0e1f30", slug: "nouvelle" } }, { org: { id: org.id, slug: "acme" } }],
    })
  })
})

describe("the dates of the third party", () => {
  it("should read an ISO date with its zone, and nothing else", () => {
    const dates: [string | null, string | null][] = [
      ["2026-10-17T09:30:00Z", "2026-10-17T09:30:00.000Z"],
      ["2026-10-17T09:30:00.123456789Z", "2026-10-17T09:30:00.123Z"],
      ["2026-10-17T11:30:00+02:00", "2026-10-17T09:30:00.000Z"],
      ["2026-10-17T09:30Z", "2026-10-17T09:30:00.000Z"],
      [null, null],
      ["1697000000000", null],
      ["2026-10-17 09:30:00", null],
      ["2026-10-17T09:30:00", null],
      ["2026-13-45T09:30:00Z", null],
    ]
    const verdicts = Object.fromEntries(dates.map(([given]) => [String(given), hostedCreatedAt(given)?.toISOString() ?? null]))
    expect(verdicts).toEqual(Object.fromEntries(dates.map(([given, read]) => [String(given), read])))
  })
})

describe("choosing the candidate of a return", () => {
  const requestAt = new Date("2026-10-17T10:00:00Z")
  const at = (minutes: number) => new Date(requestAt.getTime() + minutes * 60_000)
  const none = { mine: new Set<string>(), elsewhere: new Set<string>() }

  it("should keep the named account when created at most 5 minutes before the request, or the person's own whatever its date", () => {
    const listed = [
      { id: "fresh", createdAt: at(1) },
      { id: "edge", createdAt: at(-5) },
      { id: "old", createdAt: at(-10) },
      { id: "undated", createdAt: null },
      { id: "mine", createdAt: at(-60 * 24 * 365) },
    ]
    const kept = listed.filter((account) => "candidates" in hostedCandidates(listed, { mine: new Set(["mine"]), elsewhere: new Set() }, { createdAt: requestAt, hint: account.id }))
    expect(kept.map((account) => account.id)).toEqual(["fresh", "edge", "mine"])
  })

  it("should keep only the person's own accounts when the return names none", () => {
    const listed = [
      { id: "fresh", createdAt: at(1) },
      { id: "mine", createdAt: at(-60 * 24 * 365) },
    ]
    expect(hostedCandidates(listed, { mine: new Set(["mine"]), elsewhere: new Set() }, { createdAt: requestAt })).toEqual({ candidates: [listed[1]] })
    expect(hostedCandidates(listed, none, { createdAt: requestAt })).toEqual({ refusal: "no_candidate" })
  })

  it("should drop another person's ids, refuse one named by the hint, and refuse when nothing is left", () => {
    const listed = [{ id: "theirs", createdAt: at(1) }]
    const ownership = { mine: new Set<string>(), elsewhere: new Set(["theirs"]) }
    expect(hostedCandidates(listed, ownership, { createdAt: requestAt })).toEqual({ refusal: "no_candidate" })
    expect(hostedCandidates(listed, ownership, { createdAt: requestAt, hint: "theirs" })).toEqual({ refusal: "forbidden" })
    expect(hostedCandidates(listed, none, { createdAt: requestAt, hint: "absent" })).toEqual({ refusal: "no_candidate" })
    expect(hostedCandidates([{ id: "old", createdAt: at(-10) }], none, { createdAt: requestAt, hint: "old" })).toEqual({ refusal: "no_candidate" })
  })

  it("should restrict the candidates to the hint", () => {
    const listed = [
      { id: "one", createdAt: at(1) },
      { id: "two", createdAt: at(2) },
    ]
    expect(hostedCandidates(listed, none, { createdAt: requestAt, hint: "two" })).toEqual({ candidates: [listed[1]] })
  })

  it("should link the only live candidate, and refuse two live ones, all dead ones, or any it could not read", () => {
    const one = { id: "one", createdAt: at(1) }
    const two = { id: "two", createdAt: at(2) }
    const alive = (who: string) => ({ state: "alive" as const, label: who })
    expect(chooseHostedCandidate([{ account: one, probe: alive("ada") }, { account: two, probe: { state: "dead" } }])).toEqual({ account: one, label: "ada" })
    expect(chooseHostedCandidate([{ account: one, probe: alive("ada") }, { account: two, probe: alive("lea") }])).toEqual({ refusal: "ambiguous_candidates" })
    expect(chooseHostedCandidate([{ account: one, probe: { state: "dead" } }, { account: two, probe: { state: "dead" } }])).toEqual({ refusal: "candidates_dead" })
    expect(chooseHostedCandidate([{ account: one, probe: alive("ada") }, { account: two, probe: { state: "unavailable" } }])).toEqual({ unavailable: true })
  })

  it("should name each refusal with a closed code, the reason in details, and nothing about the accounts", () => {
    const named = (["not_found", "expired", "invalid_arguments", "no_candidate", "candidates_dead", "ambiguous_candidates", "forbidden"] as const).map((reason) => {
      const error = hostedRefusal(reason, "Hosted Crm")
      return [reason, error.code, error.details?.refusal ?? null]
    })
    expect(named).toEqual([
      ["not_found", "not_found", null],
      ["expired", "invalid_arguments", "expired"],
      ["invalid_arguments", "invalid_arguments", null],
      ["no_candidate", "not_found", "no_candidate"],
      ["candidates_dead", "not_enabled", "candidates_dead"],
      ["ambiguous_candidates", "conflict", "ambiguous_candidates"],
      ["forbidden", "forbidden", null],
    ])
  })
})

describe("settling a refused return", () => {
  it("should log its own failure by name only, and leave the refusal the person must read", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const db = {
      tx: async () => {
        throw new TypeError("secret detail")
      },
    } as unknown as PlatformDb
    await expect(settleHostedReturn(db, "request", hostedRefusal("no_candidate", "Crm"))).resolves.toBeUndefined()
    expect(loggedText(logged)).toContain("settle_hosted_return failed (TypeError)")
    expect(loggedText(logged)).not.toContain("secret detail")
  })
})
