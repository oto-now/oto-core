// @vitest-environment node
// La validation d'un connecteur privé à l'écriture (`connecteurs-prives.md` § Validation), sans base : les trois
// contrôles (profil Custom API, déclaration d'oto-core, contrôles d'oto), dont tous les problèmes se rendent d'un coup ;
// le jugement d'une adresse par sa résolution (`resolutionFault`), sous une résolution remplacée ; et rien de ses schémas
// gardé par le processus une fois la définition jugée ou servie, puis lâchée.
import { createHash } from "node:crypto"
import type { LookupAddress } from "node:dns"
import v8 from "node:v8"
import vm from "node:vm"
import { toDefinition } from "@otomata_tech/connectors/custom-api"
import { afterEach, describe, expect, it, vi } from "vitest"
import { JsonSchemaArguments } from "../../packages/plateforme/server/catalog/arguments"
import { resolutionFault } from "../../packages/plateforme/server/connectors/address-guard"
import { declarationProblem } from "../../packages/plateforme/server/connectors/declaration-check"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import { looksSecret, secretInPath } from "../../packages/plateforme/server/private-connectors/literals"
import { declaredVersion } from "../../packages/plateforme/server/private-connectors/served"
import { privateConnectorProblems } from "../../packages/plateforme/server/private-connectors/validation"
import { ERP, erpConsentDefinition, erpDefinition } from "../helpers/private-connectors"
import { readingRatio } from "../helpers/temps-lineaire"

// Les faux secrets se composent à l'exécution, jamais en littéral (`testing-strategy.md § Anti-patterns`) : un jeton
// aléatoire base64url et hexadécimal, fixes d'un passage à l'autre, une clé à préfixe connu, un JWT.
const RANDOM_TOKEN = createHash("sha256").update("oto-core").digest("base64url")
const HEX_TOKEN = createHash("sha1").update("oto-core").digest("hex")
const PREFIXED_KEY = ["sk", "live", ""].join("_") + "a1B2c3D4".repeat(4)
const JWT_TOKEN = [{ alg: "HS256" }, { sub: "1234" }].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".") + ".c2lnbmF0dXJlLWJ5dGVz"

/** La résolution des adresses jugées : publique par défaut ; un test en change le défaut. */
const dns = vi.hoisted(() => ({ fault: new Map<string, "internal" | "unresolved">() }))

vi.mock("../../packages/plateforme/server/connectors/address-guard", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/connectors/address-guard")>()
  return { ...original, resolutionFault: async (url: string) => dns.fault.get(new URL(url).hostname) ?? null }
})

const codesOf = async (document: unknown, reserved: Iterable<string> = []) =>
  (await privateConnectorProblems(document, new Set(reserved))).map((problem) => `${problem.code} ${problem.path}`)

afterEach(() => {
  dns.fault.clear()
})

/** L'ERP, plus une suppression et un remplacement sous la classe donnée. */
function erpWith(method: string, written: Record<string, unknown>) {
  const erp = erpDefinition()
  const { name, description, input, examples, call } = erp.functions[1]
  return { ...erp, functions: [erp.functions[0], { name, description, input, examples, call: { ...call, method }, ...written }] }
}

describe("the class a method imposes", () => {
  const confirm = { summary: "Delete the order of {client}." }
  it.each([
    ["DELETE", { class: "write" }, "private_connector_class_destroy functions.1.class"],
    ["DELETE", { class: "read" }, "private_connector_class_destroy functions.1.class"],
    ["DELETE", { class: "sensitive", effect: "send", confirm }, "private_connector_class_destroy functions.1.class"],
    ["PUT", { class: "read" }, "private_connector_class_write functions.1.class"],
    ["PATCH", { class: "read" }, "private_connector_class_write functions.1.class"],
  ])("should refuse a new version where %s is %o", async (method, written, expected) => {
    expect(await codesOf(erpWith(method, written))).toEqual([expected])
  })

  it.each([
    ["DELETE", { class: "sensitive", effect: "destroy", confirm }],
    ["PUT", { class: "write" }],
    ["PATCH", { class: "write" }],
    ["POST", { class: "read" }],
  ])("should accept %s as %o", async (method, written) => {
    expect(await codesOf(erpWith(method, written))).toEqual([])
  })

  it.each([["DELETE", "read"], ["DELETE", "write"], ["PUT", "read"], ["PATCH", "read"]])("should still serve a saved version where %s is %s, as it was written", (method, written) => {
    const served = declaredVersion({ id: "00000000-0000-4000-8000-000000000001", name: "custom_0a1b2c3d", namespace: ERP, version: 1 }, erpWith(method, { class: written }))
    expect(served?.connector.functions.map((fn) => fn.class)).toEqual(["read", written])
  })
})

describe("privateConnectorProblems", () => {
  it("should accept the ERP: a key in a header, a read and a sensitive write", async () => {
    expect(await codesOf(erpDefinition())).toEqual([])
  })

  it("should name every problem at once: the profile's, then oto's, the declaration not judged on a refused profile", async () => {
    const definition = erpDefinition()
    definition.connector.base_url = "http://erp.exemple.test/api"
    definition.connector.namespace = "custom_autre"
    Object.assign(definition.connector.auth, { kind: "oauth2_user" })
    dns.fault.set("erp.exemple.test", "internal")
    expect(await codesOf(definition)).toEqual([
      "custom_api_base_url_not_https connector.base_url",
      expect.stringMatching(/^custom_api_schema_invalid /),
      "private_connector_namespace_mismatch connector.namespace",
      "private_connector_modes connector.modes",
      "private_connector_address_not_https connector.base_url",
    ])
  })

  it("should refuse an authentication the package does not run for a private connector", async () => {
    const definition = erpDefinition()
    Object.assign(definition.connector.auth, { kind: "oauth2_jwt_bearer" })
    expect(await codesOf(definition)).toEqual([expect.stringMatching(/ connector\.auth\.kind$/)])
  })

  it("should refuse a file output, and so an origin that would receive the account's authentication", async () => {
    const definition = erpDefinition()
    const file = { from: "url", path: "file.url", auth: "account", origin: "https://files.exemple.test", types: { pdf: ["application/pdf"] }, name: { template: "f.pdf" } }
    Object.assign(definition.functions[0], { output: { file } })
    expect(await codesOf(definition)).toEqual([expect.stringMatching(/ functions\.0\.output\.file$/)])
  })

  it("should accept a person's consent, its resource and scopes written as addresses without resolving them", async () => {
    expect(await codesOf(erpConsentDefinition())).toEqual([])
    // Ni appelés ni résolus : un hôte interne y passe, comme les droits de Google, qui sont des adresses.
    dns.fault.set("ressource.exemple.test", "internal")
    dns.fault.set("www.googleapis.com", "internal")
    const auth = {
      resource: "https://ressource.exemple.test/mcp",
      scopes: ["https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/userinfo.email"],
      identity: { url: "https://id.exemple.test/me", path: "email", scopes: ["https://www.googleapis.com/auth/userinfo.email"] },
    }
    expect(await codesOf(erpConsentDefinition({ auth }))).toEqual([])
  })

  it("should judge every address of a consent as the API's, and refuse an audience written as one", async () => {
    dns.fault.set("login.exemple.test", "internal")
    dns.fault.set("id.exemple.test", "unresolved")
    expect((await codesOf(erpConsentDefinition())).sort()).toEqual([
      "private_connector_address_internal connector.auth.authorize_url",
      "private_connector_address_unresolved connector.auth.identity.url",
    ])
    dns.fault.clear()
    const codes = await codesOf(erpConsentDefinition({ auth: { authorize_params: { audience: "https://erp.exemple.test" } } }))
    expect(codes).toEqual(["private_connector_address_not_admitted connector.auth.authorize_params.audience"])
  })

  it("should refuse a consent whose modes are not each person's own account", async () => {
    for (const modes of [["byo_org"], ["byo_user", "byo_org"], ["byo_org", "byo_user"]]) {
      const problems = await privateConnectorProblems(erpConsentDefinition({ connector: { modes } }), new Set())
      expect(problems.filter((problem) => problem.code === "private_connector_modes")).toEqual([
        { code: "private_connector_modes", path: "connector.modes", message: 'with oauth2_user each person connects their own account: modes must be exactly ["byo_user"]' },
      ])
    }
  })

  it("should refuse a secret in authorize_params, which every member reads and the browser sends", async () => {
    for (const params of [{ client_secret: RANDOM_TOKEN }, { prompt: PREFIXED_KEY }, { hint: JWT_TOKEN }]) {
      expect(await codesOf(erpConsentDefinition({ auth: { authorize_params: params } }))).toContain(`private_connector_literal_secret connector.auth.authorize_params.${Object.keys(params)[0]}`)
    }
    expect(await codesOf(erpConsentDefinition({ auth: { authorize_params: { prompt: "consent" } } }))).toEqual([])
  })

  it("should refuse request and request_uri in authorize_params: a signed request would replace the return address, the state and the proof", async () => {
    for (const name of ["request", "request_uri"]) {
      const problems = await privateConnectorProblems(erpConsentDefinition({ auth: { authorize_params: { [name]: "urn:exemple:1" } } }), new Set())
      expect(JSON.stringify(problems)).toContain(`authorizeParams must not set ${name}, which the package sets itself.`)
    }
  })

  it("should refuse a resource with a query, credentials or a secret in its path", async () => {
    const withUser = new URL("https://erp.exemple.test/api")
    withUser.username = "user"
    withUser.password = "pass"
    for (const resource of ["https://erp.exemple.test/api?key=1", withUser.toString()]) {
      expect((await codesOf(erpConsentDefinition({ auth: { resource } }))).length).toBeGreaterThan(0)
    }
    expect(await codesOf(erpConsentDefinition({ auth: { resource: `https://erp.exemple.test/${RANDOM_TOKEN}` } }))).toEqual(["private_connector_literal_secret connector.auth.resource"])
  })

  it("should refuse a namespace the instance already serves, alone or with _act", async () => {
    expect(await codesOf(erpDefinition(), [ERP])).toEqual(["private_connector_namespace_taken connector.name"])
    expect(await codesOf(erpDefinition(), [`${ERP}_act`])).toEqual(["private_connector_namespace_taken connector.name"])
  })

  it("should refuse an address that resolves to an internal host, or does not resolve", async () => {
    dns.fault.set("erp.exemple.test", "internal")
    expect(await codesOf(erpDefinition())).toEqual(["private_connector_address_internal connector.base_url"])
    dns.fault.set("erp.exemple.test", "unresolved")
    expect(await codesOf(erpDefinition())).toEqual(["private_connector_address_unresolved connector.base_url"])
  })

  it("should refuse what oto-core would not declare, which the profile accepts", async () => {
    const definition = erpDefinition()
    definition.connector.label = "x".repeat(81)
    expect(await privateConnectorProblems(definition, new Set())).toEqual([
      { code: "private_connector_declaration", path: "", message: `${ERP}: label must be 1 to 80 characters.` },
    ])
  })

  it("should refuse by itself, whatever the profile says, an address that is not a fixed https address on port 443", async () => {
    const at = async (base: string) => (await codesOf({ ...erpDefinition(), connector: { ...erpDefinition().connector, base_url: base } })).filter((code) => code.startsWith("private_connector_address"))
    expect(await at("http://erp.exemple.test/api")).toEqual(["private_connector_address_not_https connector.base_url"])
    // L'adresse à identifiants se compose à l'exécution, sans sa forme en littéral, que `check-public` refuse.
    const withUser = new URL("https://erp.exemple.test/api")
    withUser.username = "user"
    withUser.password = "pass"
    expect(await at(withUser.toString())).toEqual(["private_connector_address_userinfo connector.base_url"])
    expect(await at("https://erp.exemple.test/api?api_key=abc")).toEqual(["private_connector_address_query connector.base_url"])
    expect(await at("https://erp.exemple.test/api#x")).toEqual(["private_connector_address_query connector.base_url"])
    expect(await at("https://erp.exemple.test:8443/api")).toEqual(["private_connector_address_port connector.base_url"])
    expect(await at("https://erp.exemple.test:443/api")).toEqual([])
    expect(await at("not an address")).toEqual(["private_connector_address_unreadable connector.base_url"])
  })

  it("should judge the token and logo addresses as the API's", async () => {
    const definition = erpDefinition()
    Object.assign(definition.connector, {
      auth: { kind: "oauth2_client_credentials", token_url: "https://id.exemple.test/token?secret=1", client_id: "client_id", client_secret: "client_secret" },
      credential: [
        { name: "client_id", label: "Client id", secret: false },
        { name: "client_secret", label: "Client secret", secret: true },
      ],
      logo_domain: "intranet.exemple.test",
    })
    dns.fault.set("intranet.exemple.test", "internal")
    expect((await codesOf(definition)).filter((code) => code.startsWith("private_connector_"))).toEqual([
      "private_connector_address_query connector.auth.token_url",
      "private_connector_address_internal connector.logo_domain",
    ])
  })

  it("should take as logo domain a bare host name only", async () => {
    const at = async (domain: string) =>
      (await codesOf({ ...erpDefinition(), connector: { ...erpDefinition().connector, logo_domain: domain } })).filter((code) => code.startsWith("private_connector_"))
    expect(await at("erp.exemple.test")).toEqual([])
    for (const domain of ["erp.exemple.test/logo", "erp.exemple.test:8443", "localhost", "Erp.exemple.test"]) {
      expect(await at(domain)).toEqual(["private_connector_logo_domain connector.logo_domain"])
    }
  })

  it("should refuse an absolute address anywhere else in the connector and its auth, and keep a sentence that cites one", async () => {
    const definition = erpDefinition()
    Object.assign(definition.connector, { headers: { "X-Callback": "https://hooks.exemple.test/in" }, description: "The ERP, documented at https://docs.exemple.test." })
    Object.assign(definition.connector.auth, { revocation_url: "https://id.exemple.test/revoke", userinfo: "//id.exemple.test/me" })
    expect((await codesOf(definition)).filter((code) => code.startsWith("private_connector_address"))).toEqual([
      "private_connector_address_not_admitted connector.auth.revocation_url",
      "private_connector_address_not_admitted connector.auth.userinfo",
      "private_connector_address_not_admitted connector.headers.X-Callback",
    ])
  })

  it("should refuse a function path or a value that the address parser reads absolute, judged by its origin, in the connector and in each call", async () => {
    // Sans base, le parseur lit chacune de ces formes absolue : `https:` sans `//`, `\` pour `/`, une tabulation effacée.
    const forms = ["https:/169.254.169.254", "https:\\169.254.169.254", "https:hote.exemple.test", "/\\hote.exemple.test", "\\\\hote.exemple.test", "https://hote.exemple\t.test/x", "//hote.exemple.test"]
    const at = async (change: (definition: ReturnType<typeof erpDefinition>, form: string) => void) =>
      Promise.all(
        forms.map(async (form) => {
          const definition = erpDefinition()
          change(definition, form)
          return codesOf(definition)
        }),
      )
    // Le chemin d'une fonction : le profil refuse ce qui ne commence pas par `/` ou porte une espace ; oto refuse chaque forme.
    const path = "functions.0.call.path"
    expect(await at((definition, form) => (definition.functions[0].call.path = form))).toEqual([
      [`custom_api_schema_invalid ${path}`, `private_connector_address_not_admitted ${path}`],
      [`custom_api_schema_invalid ${path}`, `private_connector_address_not_admitted ${path}`],
      [`custom_api_schema_invalid ${path}`, `private_connector_address_not_admitted ${path}`],
      [`private_connector_address_not_admitted ${path}`],
      [`custom_api_schema_invalid ${path}`, `private_connector_address_not_admitted ${path}`],
      [`custom_api_schema_invalid ${path}`, `private_connector_address_not_admitted ${path}`],
      [`private_connector_address_not_admitted ${path}`],
    ])
    // Une constante d'une fonction, un en-tête du connecteur : oto seul les refuse.
    const constant = "functions.1.call.constants.body.next"
    expect((await at((definition, form) => Object.assign(definition.functions[1].call, { constants: { body: { next: form } } }))).flat()).toEqual(forms.map(() => `private_connector_address_not_admitted ${constant}`))
    expect((await at((definition, form) => Object.assign(definition.connector, { headers: { "X-Next": form } }))).flat()).toEqual(forms.map(() => "private_connector_address_not_admitted connector.headers.X-Next"))
    // Un chemin qui ne commence pas par `/` changerait l'hôte auquel il se colle (`@`, `.`, `:port`).
    for (const glued of ["@hote.exemple.test/x", ".hote.exemple.test/x", ":8443/x"]) {
      const definition = erpDefinition()
      definition.functions[0].call.path = glued
      expect(await codesOf(definition)).toContain(`private_connector_address_not_admitted ${path}`)
    }
    // Un chemin sous sa base, une valeur à schéma opaque, une phrase qui cite une adresse : permis.
    const kept = erpDefinition()
    kept.functions[0].call.path = "/produits/a\\b"
    Object.assign(kept.functions[0].call, { constants: { query: { sort: "name:asc", format: "json" } } })
    Object.assign(kept.connector, { headers: { Accept: "application/json" }, description: "Documented at https://docs.exemple.test, see //docs." })
    expect(await codesOf(kept)).toEqual([])
  })

  it("should refuse a fixed value that looks like a secret, header, query or body, and keep an argument or an account field", async () => {
    const definition = erpDefinition()
    Object.assign(definition.connector, { headers: { "X-Client-Token": "abc123", Accept: "application/json", "X-Trace": "Bearer abc" } })
    Object.assign(definition.functions[0].call, { constants: { query: { apiKey: "abc", format: "json", page_token: 1 }, headers: { "X-Erp-Version": "2" } } })
    Object.assign(definition.functions[1].call, { constants: { body: { meta: { password: "hunter2", source: "oto" } } } })
    expect((await codesOf(definition)).filter((code) => code.startsWith("private_connector_"))).toEqual([
      "private_connector_literal_secret connector.headers.X-Client-Token",
      "private_connector_literal_secret connector.headers.X-Trace",
      "private_connector_literal_secret functions.0.call.constants.query.apiKey",
      "private_connector_literal_secret functions.0.call.constants.query.page_token",
      "private_connector_literal_secret functions.1.call.constants.body.meta.password",
    ])
    // Une clé en en-tête par le compte (`auth`), un argument en query : permis, la définition n'en porte que le nom.
    const argument = erpDefinition()
    Object.assign(argument.functions[0].call, { query: { q: "q", token: "q" } })
    expect((await codesOf(argument)).filter((code) => code.startsWith("private_connector_literal"))).toEqual([])
  })

  it("should never quote the value of a fixed secret in its problem", async () => {
    const definition = erpDefinition()
    Object.assign(definition.connector, { headers: { "X-Client-Token": "s3cr3t-value" } })
    const problems = await privateConnectorProblems(definition, new Set())
    expect(JSON.stringify(problems)).not.toContain("s3cr3t-value")
  })

  it("should refuse a fixed value by its form under an ordinary name, in an array of the body and in a path segment, without quoting it", async () => {
    const definition = erpDefinition()
    definition.connector.base_url = `https://erp.exemple.test/api/${RANDOM_TOKEN}`
    Object.assign(definition.connector, { headers: { "X-Trace": PREFIXED_KEY } })
    Object.assign(definition.functions[0].call, { constants: { query: { ref: JWT_TOKEN } } })
    Object.assign(definition.functions[1].call, { constants: { body: { tags: ["oto", HEX_TOKEN], lines: [{ note: `ref ${RANDOM_TOKEN}` }] } } })
    const problems = await privateConnectorProblems(definition, new Set())
    expect(problems.filter((item) => item.code.startsWith("private_connector_")).map((item) => `${item.code} ${item.path}`)).toEqual([
      "private_connector_literal_secret connector.base_url",
      "private_connector_literal_secret connector.headers.X-Trace",
      "private_connector_literal_secret functions.0.call.constants.query.ref",
      "private_connector_literal_secret functions.1.call.constants.body.tags.1",
      "private_connector_literal_secret functions.1.call.constants.body.lines.0.note",
    ])
    for (const secret of [RANDOM_TOKEN, PREFIXED_KEY, JWT_TOKEN, HEX_TOKEN]) expect(JSON.stringify(problems)).not.toContain(secret)
  })

  it("should refuse a secret name inside an array of the body, and keep its ordinary items", async () => {
    const definition = erpDefinition()
    Object.assign(definition.functions[1].call, { constants: { body: { auth: [{ password: "hunter2" }], tags: ["oto", "erp"] } } })
    expect((await codesOf(definition)).filter((code) => code.startsWith("private_connector_"))).toEqual(["private_connector_literal_secret functions.1.call.constants.body.auth.0.password"])
  })

  describe("looksSecret and secretInPath", () => {
    it.each([
      ["an account id", "acct_1Nv0FGQ9RKHgCVdK"],
      ["a dated API version", "2024-01-01"],
      ["a short API version", "v2"],
      ["a UUID", "0b9f3c2e-1a4d-4e5f-9a8b-7c6d5e4f3a2b"],
      ["a media type", "application/vnd.github.v3+json"],
      ["a composed identifier", "CustomerAccountNumber12345Europe"],
      ["a resource path", "projects/my-project-123456/locations/europe-west1"],
      ["a long number", "12345678901234567890123456789012345"],
      ["a timestamp", "2024-01-01T00:00:00.000Z"],
      ["a user agent", "oto-platform/1.2.3 (+https://docs.exemple.test/agent)"],
    ])("should keep %s as a fixed value and as a path segment", (_label, value) => {
      expect(looksSecret("ref", value)).toBe(false)
      expect(secretInPath(`https://erp.exemple.test/api/${value}/{tenant}`)).toBe(false)
    })

    it("should judge a fixed value and an address in linear time, on hostile texts of the size of a definition", () => {
      const whole = 256_000
      const hostile = (unit: string) => (chars: number) => unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars)
      // Chaque motif mis en échec au plus tard : un JWT sans second point, du remplissage suivi d'une lettre, un préfixe sans corps, une clé PEM sans fin, un jeton sans fin.
      for (const unit of [" eyJaaaaaaaaaaaa", "====a", " ghp_x", "-----BEGIN P", "aB3dE", "abcd"]) {
        const text = hostile(unit)
        expect(readingRatio((value) => looksSecret("ref", value), text(whole / 4), text(whole)).linear).toBe(true)
        expect(readingRatio((value) => secretInPath(`https://erp.exemple.test/${value}`), text(whole / 4), text(whole)).linear).toBe(true)
      }
    })

    it("should refuse random tokens of 32 characters, hexadecimal and base62, in the share the thresholds of literals.ts state", () => {
      // Mulberry32 à graine fixe : les mêmes 2 000 tirages par alphabet à chaque passage.
      let seed = 1
      const next = () => {
        seed = (seed + 0x6d2b79f5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
      const draw = (alphabet: string) => Array.from({ length: 2000 }, () => Array.from({ length: 32 }, () => alphabet[Math.floor(next() * alphabet.length)]).join(""))
      const hex = draw("0123456789abcdef")
      const base62 = draw("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
      // Les jetons base62 que ni une classe manquante ni une suite de quatre minuscules n'écartent : jugés sur leur seule entropie.
      const mixed = base62.filter((token) => /[a-z]/.test(token) && /[A-Z]/.test(token) && /[0-9]/.test(token) && !/[a-z]{4}/.test(token))
      const refused = (tokens: string[]) => `${tokens.filter((token) => looksSecret("ref", token)).length}/${tokens.length}`
      expect({ hex: refused(hex), base62: refused(base62), mixed: refused(mixed) }).toEqual({ hex: "2000/2000", base62: "1982/2000", mixed: "1109/1109" })
    })
  })

  it("should bound a definition to 100 functions", async () => {
    const definition = erpDefinition()
    const [read] = definition.functions
    definition.functions = Array.from({ length: 101 }, (_, i) => ({ ...read, name: `search_${i}` }))
    expect(await codesOf(definition)).toContain("custom_api_too_large functions")
  })
})

describe("resolutionFault", () => {
  type Done = (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void
  const resolving = (addresses: string[] | Error) => ((_host: string, _options: unknown, done: Done) =>
    addresses instanceof Error ? done(addresses as NodeJS.ErrnoException, []) : done(null, addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })))) as never

  it("should judge every address resolved, and an address written as an IP", async () => {
    const { resolutionFault: real } = await vi.importActual<typeof import("../../packages/plateforme/server/connectors/address-guard")>(
      "../../packages/plateforme/server/connectors/address-guard",
    )
    expect(await real("https://erp.exemple.test/api", resolving(["93.184.216.34"]))).toBeNull()
    expect(await real("https://erp.exemple.test/api", resolving(["93.184.216.34", "10.0.0.7"]))).toBe("internal")
    expect(await real("https://erp.exemple.test/api", resolving(["::ffff:169.254.169.254"]))).toBe("internal")
    expect(await real("https://erp.exemple.test/api", resolving(new Error("ENOTFOUND")))).toBe("unresolved")
    expect(await real("https://erp.exemple.test/api", resolving([]))).toBe("unresolved")
    expect(await real("https://127.0.0.1/api")).toBe("internal")
    expect(await real("https://[::1]/api")).toBe("internal")
    // Une IPv4 décimale, que `URL` ramène à sa forme pointée ; les métadonnées en clair ; une ULA ; les formes IPv6 qui portent une IPv4.
    expect(await real("https://2130706433/api")).toBe("internal")
    expect(await real("https://169.254.169.254/latest")).toBe("internal")
    expect(await real("https://[fd00:ec2::254]/api")).toBe("internal")
    expect(await real("https://[fc00::1]/api")).toBe("internal")
    expect(await real("https://[::a00:1]/api")).toBe("internal")
    expect(await real("https://[2002:a00:1::1]/api")).toBe("internal")
    expect(await real("https://[2001:0:4136:e378::1]/api")).toBe("internal")
    expect(await real("https://[2606:4700:4700::1111]/api")).toBeNull()
    // Une adresse illisible ou autre que `https` ne se juge pas : elle lève, quel que soit l'appelant.
    await expect(real("http://erp.exemple.test/api", resolving(["93.184.216.34"]))).rejects.toThrow(/only a readable https address/)
    await expect(real("not an address", resolving(["93.184.216.34"]))).rejects.toThrow(/only a readable https address/)
    expect(resolutionFault).not.toBe(real)
  })
})

// Le ramasse-miettes appelé par le test : `--expose-gc` posé à l'exécution, la fonction lue dans un contexte neuf.
v8.setFlagsFromString("--expose-gc")
const collectGarbage = vm.runInNewContext("gc") as () => void

/** Ceux de `refs` encore vivants après trois passages complets du ramasse-miettes, chacun après la fin de la tâche en cours. */
async function alive(refs: readonly WeakRef<object>[]): Promise<number> {
  for (let round = 0; round < 3; round++) {
    await new Promise((resolve) => setImmediate(resolve))
    collectGarbage()
  }
  return refs.filter((ref) => ref.deref() !== undefined).length
}

describe("private connector schemas", () => {
  /** Les schémas d'entrée d'une définition jugée à l'écriture, tels que les compile le contrôle de déclaration. */
  function checkedSchemas(): WeakRef<object>[] {
    // La forme de la lib et `ConnectorDefinition` sont la même structure, sans lien de types entre les deux paquets.
    const definition = toDefinition(erpDefinition()) as unknown as ConnectorDefinition
    expect(declarationProblem(definition, new Set())).toBeNull()
    return definition.functions.map((fn) => new WeakRef(fn.schema))
  }

  /** Les schémas compilés d'une version servie (`declaredVersion`). */
  function servedSchemas(): WeakRef<object>[] {
    const served = declaredVersion({ id: "00000000-0000-4000-8000-000000000001", name: "custom_0a1b2c3d", namespace: ERP, version: 1 }, erpDefinition())
    if (!served) throw new Error("the version does not declare")
    return served.connector.functions.map((fn) => {
      if (!(fn.schema instanceof JsonSchemaArguments)) throw new Error("a described function has a JSON Schema")
      return new WeakRef(fn.schema.json)
    })
  }

  it("should keep no schema of a checked or served definition once it is dropped, which the process validator would hold for good", async () => {
    const refs = [...checkedSchemas(), ...servedSchemas()]
    expect(refs.length).toBeGreaterThan(0)
    expect(await alive(refs)).toBe(0)
  })
})
