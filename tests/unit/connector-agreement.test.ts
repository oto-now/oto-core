// @vitest-environment node
// Le texte à accepter avant tout branchement (`agreement`, `connecteurs-et-comptes.md` § Texte à accepter), à la
// déclaration, sans base : le texte de l'hôte et ses repères, les conditions du service, ce que l'hôte ajoute par
// connecteur ; à qui il se demande ; sa version, qui suit tout ce qui s'affiche. Au premier refus, rien n'est déclaré.
import { afterEach, describe, expect, it } from "vitest"
import type { AgreementDetails } from "../../packages/plateforme/schemas"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { askOf } from "../../packages/plateforme/server/connectors/agreement"
import type { Agreement } from "../../packages/plateforme/server/connectors/agreement-declaration"
import type { ConnectorTerms } from "../../packages/plateforme/server/connectors/connector-terms"
import { registerConnectors, type ConnectorOptions } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import { agreementOf, AGREEMENT, consentConnector, describedConnector, fakeHostedLinks, hostedConnector, keyOrSignInConnector, TERMS, TEST_APPLICATION, twoAccessConnector } from "../factories/described-connector"

const WITHOUT: Partial<Agreement> = { textWithoutTerms: { fr: "Texte sans lien.", en: "Text without a link." }, checksWithoutTerms: [{ id: "right", label: { fr: "J'ai le droit", en: "I may" } }] }
const crm = (terms?: unknown): ConnectorDefinition => ({ ...describedConnector(), terms: terms as ConnectorTerms })
const declare = (agreement: unknown, definitions: ConnectorDefinition[] = [crm(TERMS)], more: ConnectorOptions = {}) => registerConnectors(definitions, { agreement: agreement as Agreement, ...more })
const both = (fr: string, en = fr) => ({ fr, en })

afterEach(() => registerConnectors([]))

describe("the agreement of the host, at the declaration", () => {
  it.each<[string, unknown, string]>([
    ["no object", "text", "agreement must be an object."],
    ["an unknown key", { ...AGREEMENT, note: "x" }, "agreement has an unknown key note."],
    ["no version", { ...AGREEMENT, version: "" }, "agreement needs a version of 1 to 40 letters, digits, dots, _ or -."],
    ["a version that holds the mark of the digest", { ...AGREEMENT, version: "2026+1" }, "agreement needs a version of 1 to 40"],
    ["no title", { ...AGREEMENT, title: undefined }, "agreement needs a title in fr and en, 1 to 200 characters each."],
    ["a text in one language", { ...AGREEMENT, text: { fr: "{terms}" } }, "agreement needs a text in fr and en, 1 to 20000 characters each."],
    ["an empty button", { ...AGREEMENT, button: both("") }, "agreement needs a button in fr and en, 1 to 60 characters each."],
    ["no box", { ...AGREEMENT, checks: [] }, "agreement needs 1 to 10 checks."],
    ["a box twice", { ...AGREEMENT, checks: [...AGREEMENT.checks, ...AGREEMENT.checks] }, "agreement needs checks with distinct ids"],
    ["a box without its English", { ...AGREEMENT, checks: [{ id: "read", label: { fr: "J'ai lu", en: " " } }] }, "agreement needs for each of checks a label in fr and en"],
    ["an unknown mark", { ...AGREEMENT, title: both("{service} {org}") }, "agreement has an unknown mark {org} (fr): only {service} and {terms} are replaced."],
    ["an unknown mark in a box", { ...AGREEMENT, checks: [{ id: "read", label: { fr: "Lu", en: "Read {url}" } }] }, "agreement has an unknown mark {url} (en)"],
    ["no link in one language", { ...AGREEMENT, text: { fr: "Texte {terms}", en: "Text" } }, "agreement needs {terms}, the address of the service's terms, exactly once in text (en)."],
    ["the link twice", { ...AGREEMENT, text: both("{terms} {terms}") }, "exactly once in text (fr)."],
    ["the link in a box", { ...AGREEMENT, checks: [{ id: "read", label: both("{terms}") }] }, "agreement has {terms} outside text (fr)."],
    ["the service named nowhere", { ...AGREEMENT, title: both("Relier") }, "agreement needs {service}, the name of the connector, in title or text (fr)."],
    ["a text without terms alone", { ...AGREEMENT, textWithoutTerms: WITHOUT.textWithoutTerms }, "agreement needs textWithoutTerms and checksWithoutTerms together, or neither."],
    ["a text without terms that cites them", { ...AGREEMENT, ...WITHOUT, textWithoutTerms: both("{terms}") }, "agreement has {terms} outside text (fr)."],
  ])("should refuse %s, and declare nothing", (_, agreement, message) => {
    expect(() => declare(agreement)).toThrow(message)
    expect(declaredConnector("crm")).toBeNull()
  })

  it("should compose one text for each connector: its name, the address of its terms, and the words of a service without terms", () => {
    declare({ ...AGREEMENT, ...WITHOUT }, [crm(TERMS), { ...describedConnector("open"), label: "Open $& Data", terms: { none: "open_data" } }])
    expect(agreementOf("crm").content).toEqual({ title: both("Relier Crm", "Connect Crm"), text: both(`Texte. Conditions : ${TERMS.url}`, `Text. Terms: ${TERMS.url}`), checks: AGREEMENT.checks, button: AGREEMENT.button, service: "Crm", terms: TERMS.url, details: null })
    expect(agreementOf("open").content).toMatchObject({ title: { fr: "Relier Open $& Data" }, text: WITHOUT.textWithoutTerms, checks: WITHOUT.checksWithoutTerms, terms: null })
    declare({ ...AGREEMENT, ...WITHOUT }, [crm({ none: "not_found" })])
    expect(agreementOf("crm").content).toMatchObject({ text: WITHOUT.textWithoutTerms, checks: WITHOUT.checksWithoutTerms, terms: null })
    expect(() => declare(AGREEMENT, [crm({ none: "no_terms" })])).toThrow("agreement needs textWithoutTerms and checksWithoutTerms: crm has no address of terms to link to.")
  })

  it("should compose a whole text of a host, its sentence on the terms and its box shorter for a service without any", () => {
    const [use, risk, link] = ["Acme utilise ce compte ou cette clé pour faire ce que demandent à leur assistant les personnes qui y ont accès.", "Le service peut interdire l'accès par un autre outil, et limiter ou fermer votre compte.", "Cet usage reste soumis aux conditions du service : "]
    const right = "J'ai le droit de relier ce compte ou cette clé"
    const host: Agreement = {
      version: "connecteur-v1",
      title: both("{service} dans Acme", "{service} in Acme"),
      text: both(`${use} ${risk} ${link}{terms}`),
      checks: [{ id: "right", label: both(`${right} et je suis responsable du respect des conditions du service.`) }],
      button: both("Relier", "Connect"),
      textWithoutTerms: both(use),
      checksWithoutTerms: [{ id: "right", label: both(`${right}.`) }],
    }
    declare(host, [crm(TERMS), { ...describedConnector("open"), label: "Open", terms: { none: "no_terms" } }])
    const [linked, open] = [agreementOf("crm").content, agreementOf("open").content]
    expect([linked.title.fr, linked.text.fr, linked.checks[0].label.fr]).toEqual(["Crm dans Acme", `${use} ${risk} ${link}${TERMS.url}`, `${right} et je suis responsable du respect des conditions du service.`])
    expect([open.title.en, open.text.fr, open.checks[0].label.fr]).toEqual(["Open in Acme", use, `${right}.`])
  })

  it("should change the version with anything the person reads, and the wording with anything but the address of the terms", () => {
    const composed = (agreement: Partial<Agreement> = {}, definition: Partial<ConnectorDefinition> = {}, details?: AgreementDetails) => {
      const base = consentConnector()
      registerConnectors([{ ...base, terms: TERMS, ...definition } as ConnectorDefinition], { agreement: { ...AGREEMENT, ...agreement }, oauthApplications: { crm: TEST_APPLICATION }, ...(details ? { agreementDetails: { crm: details } } : {}) })
      return agreementOf("crm")
    }
    const reference = composed()
    expect(reference.version).toMatch(/^test-1\+[0-9a-f]{64}$/)
    expect(composed().version).toBe(reference.version)
    // L'ordre des clés ne change rien : l'empreinte est celle du contenu.
    expect(composed({ title: { en: AGREEMENT.title.en, fr: AGREEMENT.title.fr } }).version).toBe(reference.version)
    const moved = composed({}, { terms: { url: "https://crm.example.test/legal", checkedOn: "2026-12-02" } })
    expect([moved.version === reference.version, moved.wording === reference.wording]).toEqual([false, true])
    const details = { reads: "Vos contacts.", changes: null, purpose: "Répondre.", recipients: "Votre assistant.", privacyUrl: "https://acme.example.test/privacy" }
    const changes = [
      composed({ title: both("Relier {service}.") }),
      composed({ text: { ...AGREEMENT.text, en: "Other. {terms}" } }),
      composed({ button: both("Oui") }),
      composed({ checks: [{ id: "read", label: both("Lu") }] }),
      composed({ checks: [{ id: "other", label: AGREEMENT.checks[0].label }] }),
      composed({}, { label: "Crm 2" }),
      composed({}, {}, details),
    ]
    expect(new Set([reference, ...changes].map(({ version }) => version)).size).toBe(8)
    expect(new Set([reference, ...changes].map(({ wording }) => wording)).size).toBe(8)
    expect(composed({ version: "test-2" }).hostVersion).toBe("test-2")
  })
})

describe("who is asked", () => {
  it("should ask for a key, a consent and a linked account, on each access of a connector, and never for the host's key alone or without credential", () => {
    const hostKey: ConnectorDefinition = { ...describedConnector("own"), credential: [{ name: "api_key", label: "API key", secret: true, holder: "host" as const }], modes: ["platform" as const] }
    declare(AGREEMENT, [crm(TERMS), { ...consentConnector("sign"), terms: TERMS }, hostedConnector("hosted"), { ...keyOrSignInConnector("two"), terms: TERMS }, hostKey], { oauthApplications: { sign: TEST_APPLICATION, two: TEST_APPLICATION } })
    for (const name of ["crm", "sign", "hosted", "two"]) expect(declaredConnector(name)?.accesses.every((access) => access.agreement?.version === agreementOf(name).version), name).toBe(true)
    // La clé de l'hôte seule : rien à accepter, et aucune adresse de conditions n'est exigée.
    expect([askOf(declaredConnector("own")), hostKey.terms]).toEqual([null, undefined])
  })

  it("should refuse to start when a connector a person connects says nothing of its terms, and ask for nothing without an agreement", () => {
    for (const definition of [crm(), { ...twoAccessConnector(), terms: undefined }]) {
      expect(() => declare(AGREEMENT, [definition])).toThrow("Connector crm has no terms: with an agreement, each connector a person connects declares the address of its service's terms")
      expect(declaredConnector("crm")).toBeNull()
    }
    registerConnectors([crm()])
    expect(askOf(declaredConnector("crm"))).toBeNull()
  })

  it("should refuse a hosted link without an agreement, and what only an agreement uses", () => {
    const hosted = [hostedConnector("reseau")]
    expect(() => registerConnectors(hosted, { hostedLinks: { reseau: fakeHostedLinks().port } })).toThrow("Hosted links for reseau need an agreement: give registerConnectors the text each person accepts before connecting their account.")
    expect(() => registerConnectors(hosted, { sharesKeep: { reseau: [] } })).toThrow("sharesKeep needs an agreement")
    expect(declaredConnector("reseau")).toBeNull()
    registerConnectors(hosted, { hostedLinks: { reseau: fakeHostedLinks().port }, agreement: AGREEMENT })
    expect(declaredConnector("reseau")).not.toBeNull()
  })
})

// Les cas communs de la bibliothèque des connecteurs partagés, recopiés : `termsCases`, qu'elle exporte, les remplacera quand
// la version épinglée le portera.
const PAGE = "https://www.example.com/terms"
const on = (url: unknown, checkedOn: unknown = "2026-12-29") => ({ url, checkedOn })
const TERMS_ACCEPTED: [string, unknown][] = [
  ["page", on("https://www.example.com/legal/terms")],
  ["root of a domain", on("https://terms.example.com")],
  ["query that names the page", on("https://example.com/legal?doc=msa")],
  ["encoded character", on("https://example.com/conditions-g%C3%A9n%C3%A9rales.pdf")],
  ["three hundred characters", on(`https://www.example.com/${"a".repeat(276)}`)],
  ["open data", { none: "open_data" }],
  ["no terms", { none: "no_terms" }],
  ["terms not found", { none: "not_found" }],
]
const TERMS_REFUSED: [string, unknown][] = [
  ["empty", {}],
  ["without the day", { url: PAGE }],
  ["without the address", { checkedOn: "2026-12-29" }],
  ["address and none", { ...on(PAGE), none: "no_terms" }],
  ["unknown key", { ...on(PAGE), title: "Terms" }],
  ["address not a text", on(3)],
  ["none unknown", { none: "to_be_read" }],
  ["too long", on(`https://www.example.com/${"a".repeat(277)}`)],
  ["space", on("https://www.example.com/our terms")],
  ["accent", on("https://www.example.com/conditions-générales")],
  ["cyrillic domain", on("https://www.ex\u0430mple.com/terms")],
  ["http", on("http://www.example.com/terms")],
  ["credentials", on("https://www.example.com@terms.example.net/")],
  ["port", on("https://www.example.com:8443/terms")],
  ["ip address", on("https://192.0.2.1/terms")],
  ["encoded domain", on("https://xn--exmple-cua.com/terms")],
  ["capitals in the domain", on("https://www.Example.com/terms")],
  ["single label", on("https://localhost/terms")],
  ["fragment", on("https://www.example.com/terms#section-2")],
  ["tracking", on(`${PAGE}?utm_source=footer`)],
  ["day in another order", on(PAGE, "29/12/2026")],
  ["day that does not exist", on(PAGE, "2026-02-30")],
  // Hors des cas communs.
  ["null", null],
  ["the key of the description file", { url: PAGE, checked_on: "2026-12-29" }],
  ["script", on("javascript:alert(1)")],
  ["backslash", on("https://www.example.com\\@terms.example.net/")],
  ["markup", on("https://www.example.com/<b>")],
]

describe("the terms of a service, in the definition", () => {
  it.each(TERMS_ACCEPTED)("should admit: %s", (_, terms) => {
    declare({ ...AGREEMENT, ...WITHOUT }, [crm(terms)])
    expect(agreementOf("crm").content.terms).toBe((terms as { url?: string }).url ?? null)
  })

  it.each(TERMS_REFUSED)("should refuse, with an agreement or not: %s", (_, terms) => {
    expect(() => declare(AGREEMENT, [crm(terms)])).toThrow(/crm: terms/)
    expect(() => registerConnectors([crm(terms)])).toThrow(/crm: terms/)
    expect(declaredConnector("crm")).toBeNull()
  })
})

describe("what the host adds for one connector", () => {
  const DETAILS: AgreementDetails = { reads: "Vos contacts.", changes: null, purpose: "Répondre à vos demandes.", recipients: "Votre assistant.", privacyUrl: "https://acme.example.test/privacy" }
  const add = (details: unknown, name = "crm") =>
    declare(AGREEMENT, [{ ...keyOrSignInConnector(), terms: TERMS }, { ...describedConnector("other"), terms: TERMS }], { oauthApplications: { crm: TEST_APPLICATION }, agreementDetails: { [name]: details as AgreementDetails } })

  it("should keep the details of a connector with a consent in its text", () => {
    add(DETAILS)
    expect([agreementOf("crm").content.details, agreementOf("other").content.details]).toEqual([DETAILS, null])
  })

  it.each<[string, unknown, RegExp, string?]>([
    ["an empty text", { ...DETAILS, reads: " " }, /needs reads/],
    ["a missing text", { ...DETAILS, recipients: undefined }, /needs recipients/],
    ["a text too long", { ...DETAILS, purpose: "x".repeat(501) }, /needs purpose/],
    ["changes left out", { ...DETAILS, changes: undefined }, /needs changes/],
    ["empty changes", { ...DETAILS, changes: "" }, /needs changes/],
    ["a page in http", { ...DETAILS, privacyUrl: "http://acme.example.test/privacy" }, /needs privacyUrl/],
    ["a page that is a script", { ...DETAILS, privacyUrl: "javascript:alert(1)" }, /needs privacyUrl/],
    ["a page with a password", { ...DETAILS, privacyUrl: `https://a:${"b"}@acme.example.test/` }, /needs privacyUrl/],
    ["an unknown key", { ...DETAILS, note: "x" }, /unknown key note/],
    ["no object", "text", /must be an object/],
    ["a connector with a key alone", DETAILS, /no connector of this name with an oauth2_user access/, "other"],
    ["an unknown connector", DETAILS, /no connector of this name with an oauth2_user access/, "absent"],
  ])("should refuse %s, and declare nothing", (_, details, message, name) => {
    expect(() => add(details, name)).toThrow(message)
    expect(declaredConnector("crm")).toBeNull()
  })

  it("should keep apart from the text the functions a share in place keeps, none included, and refuse any other", () => {
    const keep = (sharesKeep: unknown) => declare(AGREEMENT, [hostedConnector("reseau"), crm(TERMS)], { sharesKeep: sharesKeep as Record<string, string[]> })
    declare(AGREEMENT, [hostedConnector("reseau")])
    const { version } = agreementOf("reseau")
    for (const names of [["post_entry"], []]) {
      keep({ reseau: names })
      expect([agreementOf("reseau").sharesKeep, agreementOf("reseau").version]).toEqual([names, version])
    }
    expect(() => keep({ reseau: ["post_entry", "gone"] })).toThrow("sharesKeep for reseau: gone is no sensitive function of this connector (post_entry).")
    expect(() => keep({ reseau: ["rename_contact"] })).toThrow("rename_contact is no sensitive function")
    expect(() => keep({ reseau: "post_entry" })).toThrow("sharesKeep for reseau needs a list of function names.")
    expect(() => keep({ crm: [] })).toThrow("sharesKeep for crm: no connector of this name with an accountIdentity is declared.")
  })
})
