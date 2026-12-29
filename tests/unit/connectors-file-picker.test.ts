// @vitest-environment node
// Le sélecteur de fichiers d'un connecteur (`connecteurs-et-comptes.md` § Fichiers choisis par la personne), sans base : sa
// déclaration par l'hôte et ses refus nommés, l'adresse relue dans le libellé d'un compte, la forme des saisies.
import { afterEach, describe, expect, it } from "vitest"
import { declaredConnector } from "../../packages/plateforme/server/catalog/connector-source"
import { CatalogRegistrationError } from "../../packages/plateforme/server/catalog/erp"
import { consentedAs, consentLabel } from "../../packages/plateforme/server/connectors/consent-label"
import { registerConnectors, type ConnectorOptions } from "../../packages/plateforme/server/connectors/declaration"
import { PICKED_FILES_MAX } from "../../packages/plateforme/schemas"
import { pickedFilesCheckSchema, pickedFilesQuerySchema } from "../../packages/plateforme/schemas/picked-files"
import { consentConnector, describedConnector, filePickerOf, leveledConsentConnector } from "../factories/described-connector"

const APPLICATION = { clientId: "client-test", clientSecret: "secret-test" }
const ACCOUNT = "7a7f6f0e-6f5c-4b9e-9a43-0c2f3a1b5d11"

afterEach(() => registerConnectors([]))

function refusalOf(picker: unknown, options: ConnectorOptions = {}, definitions = [consentConnector()]): string {
  try {
    registerConnectors(definitions, { oauthApplications: { crm: APPLICATION }, ...options, filePickers: { crm: picker } as ConnectorOptions["filePickers"] })
  } catch (error) {
    if (error instanceof CatalogRegistrationError) return error.message
    throw error
  }
  return "(declared, no refusal)"
}

describe("declaring a file picker", () => {
  it("should keep the picker of the connector, and none for a connector the host gives none", () => {
    expect(refusalOf(filePickerOf())).toBe("(declared, no refusal)")
    expect(declaredConnector("crm")?.filePicker).toEqual(filePickerOf())
    registerConnectors([consentConnector()], { oauthApplications: { crm: APPLICATION } })
    expect(declaredConnector("crm")?.filePicker).toBeUndefined()
  })

  const picker = filePickerOf()
  const REFUSALS: [string, () => string, string][] = [
    ["an undeclared connector", () => refusalOf(picker, { oauthApplications: {} }, []), "no connector of this name is declared."],
    ["a connector with a key", () => refusalOf(picker, { oauthApplications: {} }, [describedConnector()]), "only a connector a person consents to (oauth2_user) opens a file picker."],
    ["no OAuth application", () => refusalOf(picker, { oauthApplications: {} }), "the OAuth application of the connector is needed too (oauthApplications)."],
    ["an empty key", () => refusalOf({ ...picker, apiKey: " " }), "needs a non-empty clientId, apiKey and appId."],
    ["a client secret under its own key", () => refusalOf({ ...picker, clientSecret: "secret-test" }), "unknown key clientSecret."],
    ["the client secret as the browser key", () => refusalOf({ ...picker, apiKey: "secret-test" }), "clientId, apiKey and appId go to the browser: never the client secret."],
    ["no expected rights", () => refusalOf({ ...picker, scopes: [] }), "scopes must list the rights the connector asks for, those of the identity left out."],
    ["a wider right than expected", () => refusalOf({ ...picker, scopes: ["offline_access", "contacts.selected"] }), "the connector also asks for contacts.read, which scopes does not expect."],
    ["an expected right never asked for", () => refusalOf({ ...picker, scopes: [...picker.scopes, "contacts.selected"] }), "the connector does not ask for contacts.selected, which scopes expects."],
    ["an unknown list function", () => refusalOf({ ...picker, list: { ...picker.list, function: "crm.nope" } }), 'list: "crm.nope" is not one of its functions.'],
    ["a list that writes", () => refusalOf({ ...picker, list: { ...picker.list, function: "crm.rename_contact" } }), "list: crm.rename_contact is not a plain read function."],
    ["a list without pages", () => refusalOf({ ...picker, list: { ...picker.list, function: "crm.get_contact" } }), "list: crm.get_contact must be paginated by cursor and declare output.items."],
    ["a missing field", () => refusalOf({ ...picker, list: { ...picker.list, fields: { id: "id" } } }), "list: fields needs the path of id, name, mimeType, modifiedAt."],
    ["a fixed cursor", () => refusalOf({ ...picker, list: { ...picker.list, input: { cursor: "a" } } }), "list: input must not set cursor, the cursor."],
    ["a check argument out of the path", () => refusalOf({ ...picker, check: { ...picker.check, argument: "other" } }), "check: argument must be a path argument of crm.get_contact."],
  ]
  it.each(REFUSALS)("should refuse %s, and never quote a value", (_name, refused, message) => {
    const said = refused()
    expect(said).toBe(`File picker for crm: ${message}`)
    expect(said).not.toContain("secret-test")
  })

  it("should refuse a wider right asked for at one access level, and leave out the rights of the identity", () => {
    // Niveau `read` : `contacts.read`. Niveau `full` : `contacts.write` et `entries.write` en plus, jamais ceux de l'identité.
    const leveled = (scopes: string[]) => refusalOf({ ...picker, scopes }, {}, [leveledConsentConnector()])
    expect(leveled(["offline_access", "contacts.read", "contacts.write", "entries.write"])).toBe("(declared, no refusal)")
    expect(leveled(["offline_access", "contacts.read"])).toBe("File picker for crm: the connector also asks for contacts.write, which scopes does not expect.")
    expect(leveled(["offline_access", "contacts.write", "entries.write"])).toBe("File picker for crm: the connector also asks for contacts.read, which scopes does not expect.")
  })

  it("should refuse arguments its list function refuses", () => {
    expect(refusalOf({ ...picker, list: { ...picker.list, input: { nope: 1 } } })).toMatch(/^File picker for crm: list: crm\.list_contacts refuses its arguments/)
  })
})

describe("the address a person consented as", () => {
  it("should read it back from an untouched label, and from nothing else", () => {
    expect(consentedAs(consentLabel("lea@contoso.test", "Crm"), "Crm")).toBe("lea@contoso.test")
    const others = ["My files", "Lea Martin (Crm)", "lea@contoso.test", "lea@contoso.test (Other)", consentLabel(`${"a".repeat(90)}@contoso.test`, "Crm")]
    expect(others.map((label) => consentedAs(label, "Crm"))).toEqual([null, null, null, null, null])
  })
})

describe("what the browser sends", () => {
  it("should admit file ids, a bounded number, and refuse anything that could shape an address", () => {
    const admits = (ids: unknown) => pickedFilesCheckSchema.safeParse({ account: ACCOUNT, ids }).success
    const many = (count: number) => Array.from({ length: count }, (_, index) => `f${index}`)
    expect([admits(["1AbC_d-9"]), admits(many(PICKED_FILES_MAX))]).toEqual([true, true])
    const refused = [[], many(PICKED_FILES_MAX + 1), [""], ["a/b"], [".."], ["a?x=1"], ["a%2Fb"], ["a b"], ["a\n"], ["é"], ["a".repeat(201)], [1], "a", undefined]
    expect(refused.map(admits)).toEqual(refused.map(() => false))
  })

  it("should refuse an account that is not an id, an unknown key and an oversized cursor", () => {
    const refused = [{ account: "x" }, {}, { account: ACCOUNT, other: "1" }, { account: ACCOUNT, cursor: "" }, { account: ACCOUNT, cursor: "c".repeat(4097) }]
    expect(refused.map((input) => pickedFilesQuerySchema.safeParse(input).success)).toEqual(refused.map(() => false))
  })
})
