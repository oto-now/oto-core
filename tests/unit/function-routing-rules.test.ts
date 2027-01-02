// @vitest-environment node
// Les règles d'ordre du classement des fonctions (`routage-et-recherche.md` § Classement des fonctions) : les fonctions que
// la personne peut appeler devant celles d'un connecteur sans compte, une « à connecter » seulement quand elle répond
// nettement mieux, ou quand rien d'utilisable ne répond ; une demande qui nomme un objet natif met les fonctions du paquet en
// tête ; une question ou une lecture à l'impératif classe lecture, écriture, sensible ; à score égal, la lecture avant l'écriture ; une seule fonction par
// nom proche. Le cas de l'issue de test du 26/11/2026 est rejoué sur
// les définitions de `@otomata_tech/connectors` (version épinglée) : Brevo seul branché, quatre connecteurs sans compte.
import * as connectorsLibrary from "@otomata_tech/connectors"
import * as z from "zod/v4"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { readingRatio } from "../helpers/temps-lineaire"
import { defineFunction, type CatalogFunction } from "../../packages/plateforme/server/catalog/define"
import { rankFunctions, usableFirst } from "../../packages/plateforme/server/catalog/ranking"
import { assistantFunctions, needsAccount } from "../../packages/plateforme/server/catalog/registry"
import { isReadRequest, requestKind } from "../../packages/plateforme/server/routing"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import { hintLines, proposedFunctions } from "../../packages/plateforme/server/context/hints"

const ok = async () => ({ text: "ok" })

function fn(name: string, description: string, fnClass: CatalogFunction["class"] = "read", origin: CatalogFunction["origin"] = "erp"): CatalogFunction {
  return defineFunction({ name, connector: name.split(".")[0].replace(/_act$/, ""), class: fnClass, origin, description, schema: z.strictObject({}), examples: [], refusals: [], run: ok })
}

const names = (ranked: readonly { fn: CatalogFunction }[]) => ranked.map((result) => result.fn.name)

describe("rankFunctions: order without accounts", () => {
  it("should put the read before the write at an equal score, reads first for a question, and one function per close name", () => {
    // Même description, verbes de même longueur : seul le genre les départage ; par le nom, l'écriture passait devant.
    const tied = [fn("crm.make_invoices", "Invoices of the customer, by month.", "write"), fn("crm.read_invoices", "Invoices of the customer, by month.")]
    const scores = rankFunctions(tied, "invoices of the customer", 5).map((result) => result.score)
    const catalog = [
      fn("crm.send_invoices", "Sends the invoices of the month to each customer by email.", "write"),
      fn("crm.invoice_totals", "Reads the totals of the invoices of the month."),
      fn("crm.get_user", "Gets the user of the API key."),
      fn("crm.get_user_v1", "Gets the user of the API key, through the first API."),
    ]
    expect({
      tie: [scores[0] === scores[1], names(rankFunctions(tied, "invoices of the customer", 5))],
      action: names(rankFunctions(catalog, "send the invoices of the month", 5)),
      question: names(rankFunctions(catalog, "send the invoices of the month ?", 5)),
      close: names(rankFunctions(catalog, "user of the API key", 5)),
    }).toEqual({
      tie: [true, ["crm.read_invoices", "crm.make_invoices"]],
      action: ["crm.send_invoices", "crm.invoice_totals"],
      question: ["crm.invoice_totals", "crm.send_invoices"],
      close: ["crm.get_user"],
    })
  })
})

describe("isReadRequest", () => {
  it.each([
    "Ouvre la maison 99999",
    "Lis-moi le texte du message du propriétaire",
    "Lis le calendrier.",
    "Lire le calendrier de la maison",
    "Ouvre le fichier rapport.pdf",
    "Montre les factures en retard",
    "Affiche l’agenda de demain",
    "Liste tous les clients",
    "Liste-moi les réservations de 10:30",
    "Donne moi le solde du compte",
    "Regarde la fiche sans la modifier",
  ])("should take %s for a read", (phrase) => {
    expect(isReadRequest(phrase)).toBe(true)
  })

  it.each([
    // Une écriture suit : conjonction, ponctuation, impératif à pronom.
    "Lis le calendrier de la maison, bloque une nuit",
    "Lis le calendrier et bloque une nuit",
    "Lis le mail puis archive-le",
    "Lis le mail ensuite archive",
    "Lis le mail; archive",
    "Lis le mail : réponds que c'est bon",
    "Lis le mail - réponds que c'est bon",
    "Lis le mail\nArchive",
    "Lis le mail. Archive",
    "Lis le mail ! Archive",
    "Lis le mail archive-le",
    "Lis le mail mais réponds",
    "Ouvre le message pour y répondre",
    "Regarde si la page existe sinon crée la page",
    "Lis le mail then archive",
    "Lis le mail and archive",
    // Une création ou un droit accordé, sous un verbe de lecture.
    "Ouvre un ticket",
    "Ouvre-moi un compte",
    "Ouvre la page à l'équipe Ventes",
    "Ouvre l’accès au dossier",
    "Donne-moi accès au dossier",
    "Donne-moi les droits du dossier",
    // Un nom, une négation, un autre verbe, un verbe anglais.
    "Liste de diffusion ajouter Paul",
    "Affiche publicitaire créer",
    "Ne lis pas le mail",
    "N'ouvre pas la page",
    "Envoie la facture",
    "Donne la facture",
    "Lisbonne",
    "Read the invoices",
    "",
  ])("should not take %j for a read", (phrase) => {
    expect(isReadRequest(phrase)).toBe(false)
  })

  it("should leave requestKind unchanged for an imperative read", () => {
    expect(requestKind("Ouvre la maison 99999")).toBe("action")
  })

  it("should read a hostile phrase in linear time", () => {
    const size = 100_000
    for (const [head, unit] of [["lis ", "a"], ["lis ", "a-"], ["lis ", " "], ["ouvre ", "a-la-"]]) {
      const phrase = (chars: number) => (head + unit.repeat(chars)).slice(0, chars)
      expect(readingRatio(isReadRequest, phrase(size / 4), phrase(size)).linear, unit).toBe(true)
    }
  })
})

describe("rankFunctions: reads before writes and sensitive functions", () => {
  const catalog = [
    fn("crm.read_invoices", "Reads the invoices for the customer.", "read"),
    fn("crm.update_invoices", "Updates invoices.", "write"),
    fn("crm.send_invoices", "Sends invoices.", "sensitive"),
  ]
  const ranked = (phrase: string) => rankFunctions(catalog, phrase, 5)
  const scoreCatalog = [
    fn("aa.invoices", "Invoices.", "read"),
    fn("bb.invoices", "Invoices.", "write"),
    fn("cc.invoices", "Invoices.", "sensitive"),
  ]
  const scoreRanked = (phrase: string) => rankFunctions(scoreCatalog, phrase, 5, new Set(["bb.invoices", "cc.invoices"]))

  it("should put a read first for an imperative request, ahead of better-scored writes", () => {
    const results = ranked("Lis invoices")
    expect(names(results)).toEqual(["crm.read_invoices", "crm.update_invoices", "crm.send_invoices"])
    expect(results[1].score).toBeGreaterThan(results[0].score)
    expect(results[2].score).toBeGreaterThan(results[0].score)
  })

  it("should order reads, writes, then sensitive functions for a question", () => {
    expect(names(ranked("invoices ?"))).toEqual(["crm.read_invoices", "crm.update_invoices", "crm.send_invoices"])
  })

  it("should order reads, writes, then sensitive functions for an imperative request", () => {
    expect(names(ranked("Montre-moi invoices"))).toEqual(["crm.read_invoices", "crm.update_invoices", "crm.send_invoices"])
  })

  it("should keep score order for a chained phrase and a write request", () => {
    for (const phrase of ["Lis invoices et", "Read invoices", "Send invoices"]) {
      const results = scoreRanked(phrase)
      expect(names(results)).toEqual(["bb.invoices", "cc.invoices", "aa.invoices"])
      const scores = results.map((result) => result.score)
      expect(scores).toEqual([...scores].sort((a, b) => b - a))
    }
  })
})

describe("rankFunctions: a native object named (issue #358)", () => {
  // Les fonctions du connecteur répondent mieux que celles du paquet : sans la règle, elles passent devant.
  const catalog = [
    fn("tracker_act.add_comment", "Adds a comment on a page or on a ticket.", "write"),
    fn("tracker_act.add_row", "Adds a row to a table.", "write"),
    fn("comment.add", "Adds a comment on a node of the space.", "write", "paquet"),
    fn("table.write", "Writes rows in a table of the space.", "write", "paquet"),
  ]
  /** Les noms dans l'ordre, et si la première a le score le plus bas : la règle passe avant le score. */
  const ranked = (phrase: string) => {
    const results = rankFunctions(catalog, phrase, 5)
    return { names: names(results), firstScoredLower: results[0].score < Math.max(...results.map((result) => result.score)) }
  }

  it("should put the package's functions first when the request names a native object, ahead of better scores", () => {
    expect({ page: ranked("add a comment on the page"), table: ranked("add a row to the table") }).toEqual({
      page: { names: ["comment.add", "tracker_act.add_comment"], firstScoredLower: true },
      table: { names: ["table.write", "tracker_act.add_row"], firstScoredLower: true },
    })
  })

  it("should leave the order alone for a request that names no native object, or names the connector with it", () => {
    expect({ ticket: names(rankFunctions(catalog, "add a comment on the ticket", 5)), connector: names(rankFunctions(catalog, "add a comment on the tracker page", 5)) }).toEqual({
      ticket: ["tracker_act.add_comment", "comment.add"],
      connector: ["tracker_act.add_comment", "comment.add"],
    })
  })
})

/** Les définitions de la bibliothèque des connecteurs nommés. */
function libraryConnectors(wanted: readonly string[]): ConnectorDefinition[] {
  return Object.values(connectorsLibrary).flatMap((module: unknown) =>
    typeof module === "object" && module !== null && "connector" in module && wanted.includes((module.connector as ConnectorDefinition).name)
      ? [module.connector as ConnectorDefinition]
      : [],
  )
}

describe("rankFunctions: usable first (test of 26/11/2026)", () => {
  beforeAll(() => {
    registerConnectors(libraryConnectors(["brevo", "affinity", "aircall", "allo", "amplitude"]))
  })

  afterAll(() => {
    registerConnectors([])
  })

  /** Brevo branché ; affinity, aircall, allo et amplitude sans compte ; le paquet s'appelle sans compte. */
  const usable = (one: CatalogFunction) => (!needsAccount(one) || one.connector === "brevo" ? null : ("connect" as const))
  const ranked = (phrase: string, limit = 5) => usableFirst(rankFunctions(assistantFunctions(), phrase, assistantFunctions().length), limit, usable).map((result) => [result.fn.name, result.missing])
  const connectors = (phrase: string) => [...new Set(usableFirst(rankFunctions(assistantFunctions(), phrase, assistantFunctions().length), 5, usable).map((result) => result.fn.connector))]

  it("should rank Brevo first, propose no unconnected function that does not answer clearly better, and keep the catalogue findable", () => {
    expect({
      contacts: ranked("liste de contacts").slice(0, 2),
      // Le score de 1,00 d'allo, d'amplitude, d'affinity et d'aircall venait d'un mot du catalogue qui commençait celui
      // de la demande (« new », « email ») : aucune n'est plus proposée. Brevo, branché, l'est depuis ses formules
      // françaises (connectors v1.267.0).
      newsletter: connectors("newsletter"),
      emailing: connectors("emailing"),
      subscribers: connectors("combien d'abonnés"),
      // Aircall répond nettement mieux que les fonctions Brevo trouvées par « contacts » : après elles, la dernière place.
      better: ranked("contacts Aircall", 3),
      // Rien d'utilisable ne répond : les meilleures à connecter sortent.
      nothingUsable: ranked("liste les appels Aircall", 2),
    }).toEqual({
      contacts: [
        ["brevo.list_contacts", null],
        ["brevo.list_lists", null],
      ],
      newsletter: ["brevo"],
      emailing: ["brevo"],
      subscribers: ["brevo"],
      better: [
        ["brevo.list_contacts", null],
        ["brevo.list_contacts_of_list", null],
        ["aircall.list_contacts", "connect"],
      ],
      nothingUsable: [
        ["aircall.list_calls", "connect"],
        ["aircall.search_calls", "connect"],
      ],
    })
    expect(connectors("liste de contacts")).toEqual(["brevo"])
  })

  it("should mark a proposal to connect in the context, with connector.connect", () => {
    const lines = hintLines({ functions: proposedFunctions(assistantFunctions(), "liste les appels Aircall", undefined, usable).slice(0, 1), help: null }, "acme")
    expect(lines).toEqual([
      "Functions that may do it (read a contract with acme_read path <function>, run it with acme_call):",
      `- aircall.list_calls (to connect): ${lines[1].split(": ").slice(1).join(": ")}`,
      'Marked "to connect": no account the user can use yet; offer to connect the connector with acme_call {"function": "connector.connect", "arguments": {"connector": "<connector>"}} instead of calling the function.',
    ])
    // Un compte sous le niveau de la classe : demander l'accès, jamais brancher un compte de plus.
    expect(hintLines({ functions: [{ name: "affinity_act.create_note", sentence: "Creates a note.", missing: "access" }], help: null }, "acme").slice(1)).toEqual([
      "- affinity_act.create_note (ask for access): Creates a note.",
      `Marked "ask for access": the user's accounts of this connector do not allow this function; ask whoever manages the account for access instead of calling it.`,
    ])
    // Un compte connecté à un niveau d'accès qui ne la couvre pas : le reconnecter, par le lien du refus.
    expect(hintLines({ functions: [{ name: "affinity_act.create_note", sentence: "Creates a note.", missing: "level" }], help: null }, "acme").slice(1)).toEqual([
      "- affinity_act.create_note (connected for less): Creates a note.",
      `Marked "connected for less": the account of this connector was connected at an access level that does not allow this function; a call sends nothing and gives the link where its owner connects it again at a wider level.`,
    ])
  })
})
