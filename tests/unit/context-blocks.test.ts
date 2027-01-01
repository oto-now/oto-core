// @vitest-environment node
// Blocs code, personne, organisation et équipe de `context` (E03-S01, AC22, P39) : formats exacts
// de la section « Contrat MCP » de la story ; depuis E05-S12 (D109), les faits de la personne, de
// l'organisation et des équipes, en tête de la partie de leur Contexte.
// E03-S08 : Contextes, nouveautés, procédures utiles, contenus récents, aperçu, filtrage, pannes.
// Depuis E01-S10 (lot t1-c2), tout ce qui lit la base tourne sur une base réelle : l'organisation O de
// `reference-org.ts` et P, semées par la connexion d'administration, une graine par jeu de données
// (`seedReferenceTables`, `tests/helpers/reference-org-sql.ts`), lues sous la personne. La RLS n'y garde
// que l'isolation par organisation : la base rend les lignes interdites de O, et celles de P à qui en est
// membre ; le service prouve qu'il les filtre (`security-patterns.md § Droits dans le service`).
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { candidate } from "../integration/fixtures/acme"
import { SERVED_GUESTS } from "../../packages/plateforme/schemas"
import { buildContext, previewContext } from "../../packages/plateforme/server/context"
import { codeBlock, workspaceRules } from "../../packages/plateforme/server/context/blocks/code"
import { routingHints } from "../../packages/plateforme/server/context/hints"
import { contextBodies } from "../../packages/plateforme/server/context/blocks/contexts"
import { newsItems } from "../../packages/plateforme/server/context/blocks/news"
import { orgAddress, orgFacts } from "../../packages/plateforme/server/context/blocks/org"
import { personFacts } from "../../packages/plateforme/server/context/blocks/person"
import { usefulProcedures } from "../../packages/plateforme/server/context/blocks/procedures"
import { recentBlock, recentText } from "../../packages/plateforme/server/context/blocks/recent"
import { teamFacts } from "../../packages/plateforme/server/context/blocks/team"
import { CONTEXT_BUDGET } from "../../packages/plateforme/server/context/engine"
import { lastCtxAt } from "../../packages/plateforme/server/ctx"
import { fromDatabaseError, READ_PAGE_ROWS } from "../../packages/plateforme/server/errors"
import { day } from "../../packages/plateforme/server/nodes/read-format"
import type { Identity, IdentityTeam } from "../../packages/plateforme/server/identity"
import type { Candidate, RequestKind } from "../../packages/plateforme/server/routing"
import { connectDeps } from "../helpers/mcp"
import { hex } from "../helpers/plateforme"
import {
  addBlocks,
  blockUuid,
  contentTables,
  nodeId,
  openDraftRow,
  ORG as O,
  OTHER_ORG,
  PEOPLE,
  TEAMS,
  type ContentNode,
  type Person,
  type RuleSpec,
} from "../helpers/reference-org"
import { seedReferenceTables, type ReferenceOrgSql } from "../helpers/reference-org-sql"
import type { Row, Tables } from "../helpers/simulated-db"
import { loggedText } from "../helpers/logs"
import { seedWithAdmin, spyDb, sqlConfigured, type SeededData, portable } from "../helpers/sql"
import { privateFolderPending, privateFolderSuite } from "../helpers/pending-migrations"

// Ces tests supposent le dossier `private` en base (fiche D107) : sautés, la version nommée, tant que
// 20260928120000 n'est pas appliquée au projet (`database-patterns.md § Règles`).
const privatePending = await privateFolderPending()

// Une lecture en panne ne se provoque pas sur une base réelle partagée (AC13) : la panne se pose à la
// frontière des modules que lit l'assemblage de `context/index.ts`, dont les exports gardent leur forme
// d'une partie d'E01-S10 à l'autre ; hors d'AC13, chacun rend le vrai résultat.
vi.mock("../../packages/plateforme/server/context/blocks/contexts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/context/blocks/contexts")>()
  return { ...original, contextBodies: vi.fn(original.contextBodies) }
})
vi.mock("../../packages/plateforme/server/context/blocks/news", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/context/blocks/news")>()
  return { ...original, newsItems: vi.fn(original.newsItems) }
})
vi.mock("../../packages/plateforme/server/context/blocks/recent", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/context/blocks/recent")>()
  return { ...original, recentBlock: vi.fn(original.recentBlock) }
})
vi.mock("../../packages/plateforme/server/ctx", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/plateforme/server/ctx")>()
  return { ...original, lastCtxAt: vi.fn(original.lastCtxAt) }
})

const ORG = { id: "org-1", slug: "acme", name: "Acme Énergies", prefix: "acme", brand: {}, domains: "sales, customer support, energy consulting" }
const VENTES: IdentityTeam = { id: "team-ventes", slug: "ventes", name: "Ventes", folder: "ventes", role: "lead" }
const CONSEIL: IdentityTeam = { id: "team-conseil", slug: "conseil", name: "Conseil", folder: "conseil", role: "member" }

function identity(fields: Partial<Identity> = {}): Identity {
  return {
    org: ORG,
    user: { id: "user-claire", email: "claire@example.test", name: "Claire Morel" },
    member: { role: "member", profile: { name: "Claire Morel", handle: "claire", language: "français" } },
    teams: [VENTES, CONSEIL],
    isStaff: false,
    viaGrant: false,
    hasOpenGrant: false,
    ...fields,
  }
}

// ------------------------------------------------------------------------------------ Base réelle

/** Graines, sessions et lectures sur le projet partagé, sous la charge des autres agents. */
const REAL_BASE_TIMEOUT = 120_000

let seed: SeededData | undefined

/** La graine du fichier (`seedWithAdmin`), ouverte au premier jeu semé : sautées, les suites n'ouvrent aucune connexion. */
function theSeed(): SeededData {
  seed ??= seedWithAdmin()
  return seed
}

afterAll(async () => {
  // Organisations et personnes.
  await seed?.cleanup()
}, REAL_BASE_TIMEOUT)

/**
 * O et P semés sur la base réelle depuis leurs tables simulées (`seedReferenceTables`), une graine par jeu
 * de données, comme la base simulée repartait des siennes. Le journal s'écrit ensuite, l'outil de chaque
 * ligne sous le préfixe réel d'O (`t<hex>`, tiré par la graine) : les documents récents ne comptent que
 * `<préfixe>_read` et `<préfixe>_write`. `extra` : des identifiants réels choisis (`orderedIds`).
 */
async function seedO(tables: Tables, extra: Record<string, string> = {}): Promise<ReferenceOrgSql> {
  const { journal = [], ...rest } = tables
  const ref = await seedReferenceTables(theSeed(), rest, extra)
  const simulatedTool = `${O.prefix}_`
  const tool = (value: unknown) => (typeof value === "string" && value.startsWith(simulatedTool) ? `${ref.org.prefix}_${value.slice(simulatedTool.length)}` : value)
  if (journal.length > 0) await ref.write({ journal: journal.map((row) => ({ ...row, tool: tool(row.tool) })) })
  return ref
}

/**
 * Des identifiants réels pour des blocs simulés, rangés dans le même ordre : la base réelle tire chaque
 * identifiant au hasard, et une lecture par pages avance par identifiant ; un bloc que la graine connaît
 * déjà garde le sien (`extra` de `seedReferenceTables`). Préfixe tiré par passage : deux passages en même
 * temps sur le projet ne se croisent pas.
 */
function orderedIds(simulated: readonly string[]): Record<string, string> {
  const prefix = hex(4)
  return Object.fromEntries([...simulated].sort().map((id, rank) => [id, `${prefix}-0000-4000-8000-${rank.toString(16).padStart(12, "0")}`]))
}

/**
 * La ligne du routage et ses candidates (E11-S16, AC-a1) : la fin du bloc code, sous « ## This request » (E05-S12,
 * AC-9), jusqu'au bloc suivant.
 */
function routingLineOf(text: string): string {
  const title = "## This request\n"
  const start = text.indexOf(title) + title.length
  const end = text.indexOf("\n\n", start)
  return text.slice(start, end === -1 ? undefined : end)
}

describe("codeBlock", () => {
  const unmatched = { candidates: [], served: null, kind: "action" as const }
  /** Un résultat qui commence par « context has changed » porte le nouveau code et les Contextes changés ; l'appel a couru. */
  const PASS_LINE =
    'Pass this ctx to every acme_ tool. If a result starts with "context has changed", it gives a new ctx and the changed contexts: read them and use the new ctx from then on; the call itself ran, do not repeat it.'

  // E05-S12 (AC-9) : les règles de l'espace entre la consigne du code et la ligne du routage.
  it("should give the code, the instruction to pass it, the rules of the workspace, then the request", () => {
    expect(codeBlock({ prefix: "acme", code: "7K3Q-M2XA", phrase: "Relance les devis", ...unmatched })).toEqual({
      name: "code",
      text: [
        "ctx: 7K3Q-M2XA",
        PASS_LINE,
        workspaceRules("acme"),
        "## This request",
        "Request « Relance les devis »: no procedure matches. Say so instead of guessing; acme_find can search pages, tables and functions.",
      ].join("\n"),
    })
  })

  it("should ask for the request when none was given", () => {
    expect(codeBlock({ prefix: "acme", code: "7K3Q-M2XA", candidates: [], served: null, kind: null }).text.split("\n").at(-1)).toBe(
      "No request given: call acme_context again with the user's request as phrase to get the matching procedure.",
    )
  })

  // E11-S16 (AC-a1, AC-a3) : sans étape servie, les candidates par titre et résumé et une seule consigne,
  // quel que soit le genre de la phrase : l'assistant choisit celle qui correspond ; rien ne correspond, il le dit.
  it("should list the closest procedures by title and summary with one instruction for any request, and say when nothing matches (AC8)", () => {
    const candidates = [
      { ...candidate("ventes/relance_prospects", 0.62), title: "Relancer les prospects", summary: "Relance les prospects à traiter." },
      { ...candidate("ventes/qualifier_prospects", 0.6), title: "Qualifier les prospects", summary: "Complète les fiches des prospects." },
    ]
    const routing = (phrase: string, fields: { candidates: Candidate[]; kind: RequestKind }) =>
      routingLineOf(codeBlock({ prefix: "acme", code: "7K3Q-M2XA", phrase, served: null, ...fields }).text)
    // Contexte plus court (AC7) : ni score ni mots en commun, ils servent l'auteur (données, aperçu).
    const closest = [
      "- ventes/relance_prospects — Relancer les prospects: Relance les prospects à traiter.",
      "- ventes/qualifier_prospects — Qualifier les prospects: Complète les fiches des prospects.",
      "Read the one that fits the request with acme_read, if any; otherwise search with acme_find or ask the user.",
    ]
    // AC-a4 : la règle du routage renvoie aux candidates, au lieu de faire demander.
    expect(workspaceRules("acme")).toContain(
      "\n- The procedures closest to the request are listed right after this part, the best match first when there is one: read the one that fits with acme_read, then follow its steps in order; otherwise search, and ask the user when nothing fits.\n",
    )
    const question = "Combien de prospects avons-nous à Valbrune, et lesquels ?"
    const cases = [
      ["prospects", "action"],
      [question, "data"],
      ["Comment je relance ?", "how"],
      ["Peux-tu relancer ?", "request"],
    ] as const
    // Contexte plus court : ni seuil ni écart du réglage (« steps are served from a score of … »), qui servaient l'auteur.
    const unclear = (phrase: string) => `Request « ${phrase} »: no clear match. Closest procedures:`
    for (const [phrase, kind] of cases) {
      expect(routing(phrase, { candidates, kind })).toBe([unclear(phrase), ...closest].join("\n"))
    }
    expect(routing(question, { candidates: [], kind: "data" })).toBe(
      `Request « ${question} »: no procedure matches. It is a question: search with acme_find, acme_read or acme_call table.rows and answer it.`,
    )
    expect(routing("donne-moi une recette de crêpes", { candidates: [], kind: "action" })).toBe(
      "Request « donne-moi une recette de crêpes »: no procedure matches. Say so instead of guessing; acme_find can search pages, tables and functions.",
    )
    expect(routing("x".repeat(250), { candidates: [], kind: "action" }).startsWith(`Request « ${"x".repeat(200)} »: no procedure`)).toBe(true)
    // E11-S19 (AC-d3) : une demande d'édition sans candidate dit la marche : les mots exacts par find, puis write.
    expect(routing("Corrige le tarif de la grille", { candidates: [], kind: "edit" })).toBe(
      "Request « Corrige le tarif de la grille »: no procedure matches. It asks to change a content: search with acme_find for the exact words to change, not the document's title; each block found comes with its section and how to edit it with acme_write.",
    )
  })

  // E11-S19 (AC-c1, AC-c2) : `context` léger, sans les règles ; la ligne dit ce qui vaut encore du code d'où l'on repart.
  it("should replace the rules by what still holds since the earlier ctx in a light context", () => {
    const light = (changed: string[]) =>
      codeBlock({ prefix: "acme", code: "7K3Q-M2XA", phrase: "Relance les devis", ...unmatched, since: { code: "AAAA-BBBB", changed } }).text.split("\n")
    expect(light([]).slice(0, 4)).toEqual([
      "ctx: 7K3Q-M2XA",
      PASS_LINE,
      "Since ctx AAAA-BBBB: nothing changed; the rules and contexts served with it still hold.",
      "## This request",
    ])
    expect(light(["contexte", "ventes/contexte"])[2]).toBe(
      "Since ctx AAAA-BBBB: the rules and the other contexts served with it still hold; the changed contexts follow (contexte, ventes/contexte).",
    )
  })

  // 2026-10-27 (JB) : plus d'étapes servies ; la procédure décidée en tête des proches, marquée « best match », à lire par
  // `read` puis à suivre ; E11-S04 (AC-b3) : sur une demande « comment », la lire, l'expliquer, n'exécuter que sur demande.
  it("should list the decided procedure first as the best match, to read then follow, the others after it, and explain for a how question", () => {
    const served = { ...candidate("todo/creer_un_projet", 0.78), title: "Créer un nouveau projet", summary: "Crée un projet de la todo." }
    const task = { ...candidate("todo/ajouter_une_tache", 0.58), title: "Ajouter une tâche", summary: "Ajoute une tâche à ma todo." }
    const routing = (phrase: string, kind: RequestKind, candidates: Candidate[]) =>
      routingLineOf(codeBlock({ prefix: "demo", code: "7K3Q-M2XA", phrase, served, candidates, kind }).text)
    const how = "Comment je crée un projet ?"
    const asked = "Peux-tu créer un projet ?"
    const head = (phrase: string) => [`Request « ${phrase} »: closest procedures, the best match first:`, "- todo/creer_un_projet — Créer un nouveau projet: Crée un projet de la todo. (best match)"]
    const other = "- todo/ajouter_une_tache — Ajouter une tâche: Ajoute une tâche à ma todo."
    const follow =
      'If the request is about « Créer un nouveau projet », read todo/creer_un_projet with demo_read {"path": "todo/creer_un_projet"}, then follow its steps in order (if it is about another one listed, read and follow that one instead). ' +
      'Each ```call block in it holds <function> <arguments JSON>: run it with demo_call {"function": "<function>", "arguments": <arguments JSON>}, replacing each "<…>" value with the real one. ' +
      "Ask the user's explicit approval before anything that sends, or that changes data beyond the steps of the procedure the user asked for."

    expect(routing(asked, "request", [served, task])).toBe([...head(asked), other, follow].join("\n"))
    expect(routing(how, "how", [served, task])).toBe(
      [...head(how), other, 'It asks how: read todo/creer_un_projet with demo_read {"path": "todo/creer_un_projet"}, explain its steps, and run them only if the user asks.'].join("\n"),
    )
    expect(routing(asked, "action", [served])).toBe([...head(asked), follow].join("\n"))
  })

  // Contexte plus court (AC9 bis) : un résumé servi par `context` est sa première phrase, 160 caractères au plus.
  it("should serve the first sentence of a summary, cut at a word to 160 characters at most", () => {
    const long = `${"Relance les devis ".repeat(12)}en attente.`
    const candidates = [
      { ...candidate("ventes/a", 0.5), title: "A", summary: "Relance les devis. Se demande : « relance devis », « devis en attente »." },
      { ...candidate("ventes/b", 0.4), title: "B", summary: long },
    ]
    const lines = routingLineOf(codeBlock({ prefix: "acme", code: "7K3Q-M2XA", phrase: "devis", served: null, candidates, kind: "action" }).text).split("\n")
    const cut = `${"Relance les devis ".repeat(8)}Relance les…`
    expect([lines[1], lines[2], cut.length <= 160, long.length > 160]).toEqual(["- ventes/a — A: Relance les devis.", `- ventes/b — B: ${cut}`, true, true])
  })

  // Fonctions toujours proposées (AC2) : sous une procédure servie, après sa consigne, en recours, sans le guide.
  it("should list the functions close to the request after a served procedure, as a fallback", () => {
    const served = candidate("todo/creer_un_projet", 0.78)
    const hints = { functions: [{ name: "brevo_act.update_template", sentence: "Update a transactional template, the fields given only." }], help: null }
    const lines = codeBlock({ prefix: "demo", code: "7K3Q-M2XA", phrase: "mets à jour mon template Brevo", served, candidates: [served], kind: "edit", hints }).text.split("\n")
    expect(lines.slice(-2)).toEqual([
      "Functions close to the request, for what the procedure does not cover (read a contract with demo_read path <function>, run it with demo_call):",
      "- brevo_act.update_template: Update a transactional template, the fields given only.",
    ])
  })

  // 2026-10-27 (JB) : l'adresse d'Oto en première règle ; le `context` léger ne redit pas les règles, ni elle.
  it("should give the address of Oto as the first rule, and not in a light context", () => {
    const address = orgAddress("https://demo.example.test/api/mcp")
    const lines = codeBlock({ prefix: "acme", code: "7K3Q-M2XA", phrase: "Relance les devis", ...unmatched, address }).text.split("\n")
    expect(lines.slice(2, 4)).toEqual(["## How this workspace works", `- ${address}`])
    const light = codeBlock({ prefix: "acme", code: "7K3Q-M2XA", phrase: "Relance les devis", ...unmatched, address, since: { code: "AAAA-BBBB", changed: [] } }).text
    expect(light).not.toContain("This Oto is at")
  })
})

/** La phrase de langue des faits de la personne (E05-S11, AC-37). */
const REPLY_IN_FRENCH = "Reply in French unless the user writes in another language."

// E05-S12 (AC-1) : les faits de l'ancien bloc « You work for », en une ligne, sans perte.
describe("personFacts (AC22)", () => {
  it("should name the person, handle, role, teams with the lead mark, and the reply language", () => {
    expect(personFacts(identity())).toBe(`You: Claire Morel (claire), member of Acme Énergies. Teams: Ventes (lead), Conseil. ${REPLY_IN_FRENCH}`)
  })

  it.each([
    ["admin", "administrator of"],
    ["member", "member of"],
  ] as const)("should render the role %s as « %s <org> »", (role, words) => {
    const person = identity({ member: { role, profile: {} }, teams: [] })
    expect(personFacts(person)).toBe(`You: Claire Morel, ${words} Acme Énergies. Teams: none. ${REPLY_IN_FRENCH}`)
  })

  it("should leave out the handle when the profile has none", () => {
    const person = identity({ member: { role: "member", profile: {} } })
    expect(personFacts(person)).toBe(`You: Claire Morel, member of Acme Énergies. Teams: Ventes (lead), Conseil. ${REPLY_IN_FRENCH}`)
  })

  // AC-36, AC-37 : la langue du profil, sinon celle de l'organisation, sinon le français ; une valeur
  // enregistrée hors de `fr` et `en` ne compte pas.
  it.each([
    ["the profile language over the organisation's", "en", "fr", "English"],
    ["the organisation language without a profile language", undefined, "en", "English"],
    ["the organisation language over a profile language outside fr and en", "français", "en", "English"],
    ["French without either", undefined, undefined, "French"],
    ["French over an organisation language outside fr and en", undefined, "de", "French"],
  ])("should reply in %s", (_case, profileLanguage, orgLanguage, words) => {
    const person = identity({
      org: { ...ORG, brand: orgLanguage ? { language: orgLanguage } : {} },
      member: { role: "member", profile: profileLanguage ? { language: profileLanguage } : {} },
    })
    expect(personFacts(person).endsWith(` Reply in ${words} unless the user writes in another language.`)).toBe(true)
  })
})

// E05-S13 (AC-2, HN-E05S13-1) : les domaines restent dans la description de `context`, plus dans la ligne de faits.
describe("orgFacts", () => {
  it("should give the organisation alone, even with work domains", () => {
    expect(orgFacts(ORG)).toBe("Organisation: Acme Énergies.")
  })
})

// 21/10 : l'assistant ne pouvait donner le lien d'une page ; l'origine de la requête MCP, jamais une adresse illisible.
describe("orgAddress", () => {
  it("should give the address of Oto and of its pages from the request origin, and nothing for an unreadable one", () => {
    expect(orgAddress("https://demo.example.test/api/mcp")).toBe(
      "This Oto is at https://demo.example.test. A page opens at https://demo.example.test/n/<path>: give the user that link when you point to a page.",
    )
    for (const origin of [undefined, "", "javascript:alert(1)", "https://user@demo.example.test"]) expect(orgAddress(origin)).toBeNull()
  })
})

describe.skipIf(!sqlConfigured)(portable("teamFacts (AC22)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  /** Claire : Ventes, qu'elle mène (son équipe par défaut), puis Support, que mène Paul. */
  const claireOf = (ref: ReferenceOrgSql) => ref.identityOf("claire", { teams: [ref.teamOf("ventes", "claire"), ref.teamOf("support", "claire")] })

  it("should give a line per team in the identity's order, with their lead's profile name", async () => {
    const ref = await seedO(oTables())
    const facts = await teamFacts(await ref.db("claire"), claireOf(ref))
    expect(facts).toEqual({ teams: ["Team Ventes. Lead: Claire Morel.", "Team Support. Lead: Paul Girard."], teamConnectors: [[], []], connectors: [] })
  })

  it("should leave out Lead: when the lead has no profile name", async () => {
    const tables = oTables()
    // Des profils sans nom ; le handle reste, que l'espace `private/<handle>` de chacun exige (`nodes_guard`).
    for (const lead of ["claire", "paul"] as const) {
      const member = tables.members.find((row) => row.org_id === O.id && row.user_id === PEOPLE[lead].id)
      if (member) member.profile = { handle: lead }
    }
    const ref = await seedO(tables)
    expect((await teamFacts(await ref.db("claire"), claireOf(ref))).teams).toEqual(["Team Ventes.", "Team Support."])
  })

  // E04-S01 N17 : sans équipe, les faits lisent encore les connecteurs adoptés (aucun ici : `mail` est bloqué).
  it("should give no team line when the identity has none", async () => {
    const ref = await seedO(oTables())
    expect(await teamFacts(await ref.db("claire"), ref.identityOf("claire", { teams: [] }))).toEqual({ teams: [], teamConnectors: [], connectors: [] })
  })

  // E01-S07 AC20 : la base rend aussi à Léa, membre de P, les membres de P. Paul, responsable de Support, n'a de
  // nom de profil que dans P (son handle reste dans O, `nodes_guard`) : sans le filtre de l'organisation, ce nom
  // vient quel que soit l'ordre des lignes rendues, qu'aucune lecture ne fixe.
  it("should name the leads of the identity's teams in its organisation only, when the database holds members of another", async () => {
    const tables = oTables()
    const paul = tables.members.find((row) => row.org_id === O.id && row.user_id === PEOPLE.paul.id)
    if (paul) paul.profile = { handle: "paul" }
    tables.members.push({ org_id: OTHER_ORG.id, user_id: PEOPLE.paul.id, role: "member", default_team_id: null, profile: { name: "Paul d'ailleurs" } })
    const ref = await seedO(tables)
    expect((await teamFacts(await ref.db("lea"), leaOf(ref))).teams).toEqual(["Team Ventes. Lead: Claire Morel.", "Team Support."])
  })
})

describe.skipIf(!sqlConfigured)(portable("buildContext target (AC16, N31)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  /** O sans procédure : le routage ne trouve rien, et `orgs.settings` n'a pas de réglage (réglage par défaut). */
  let ref: ReferenceOrgSql

  beforeAll(async () => {
    ref = await seedO(oTables())
  }, REAL_BASE_TIMEOUT)

  // E03-S02, AC8 : sans étape servie, aucune cible (la phrase n'est jamais journalisée) ; sans phrase, rien de routé.
  it("should serve no step and no candidate for an unmatched request, and null routing fields without a request (AC8)", async () => {
    const db = await ref.db("claire")
    const claire = ref.identityOf("claire", { teams: [] })
    const prefix = ref.org.prefix
    const unmatched = await buildContext(db, claire, { phrase: "donne-moi une recette de crêpes" }, { userAgent: null })
    expect(unmatched.data).toMatchObject({ served: null, candidates: [], data_question: false })
    expect(unmatched.target).toBeNull()
    // La question passe par `requestKind` jusqu'à la consigne « chercher et répondre » (banc, preuve 11).
    const question = "Combien de prospects avons-nous à Valbrune, et lesquels ?"
    const asked = await buildContext(db, claire, { phrase: question }, { userAgent: null })
    expect(asked.data).toMatchObject({ served: null, candidates: [], data_question: true })
    expect(routingLineOf(asked.text)).toBe(
      `Request « ${question} »: no procedure matches. It is a question: search with ${prefix}_find, ${prefix}_read or ${prefix}_call table.rows and answer it.`,
    )
    const help = await buildContext(db, claire, { phrase: "C'est quoi un Contexte ?" }, { userAgent: null })
    expect(help.data).toMatchObject({ data_question: false })
    const none = await buildContext(db, claire, {}, { userAgent: null })
    expect(none.data).toEqual({ ctx: none.ctx, served: null, candidates: [], data_question: null })
  })
})

// ------------------------------------------------------------------------------------------ E03-S08

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Un horodatage `hours` heures avant maintenant : les fenêtres de 90 jours se comptent sur l'horloge. */
function ago(hours: number): string {
  return new Date(Date.now() - hours * 3_600_000).toISOString()
}

/** O et son contenu (E03-S03), plus les tables que lit E03-S08. */
function oTables(nodes: ContentNode[] = [], rules: RuleSpec[] = []): Tables {
  // `mail` bloqué : ouvert par défaut, il dirait ses comptes ; ces cas portent sur les Contextes, pas sur les connecteurs.
  const blocked = [{ org_id: O.id, connector: "mail", state: "inactive" }]
  return { ...contentTables(rules, nodes), ctx: [], journal: [], connector_activations: blocked, node_aliases: [] }
}

/** Le bloc de niveau 2 du texte qui commence par `heading`, jusqu'au bloc de niveau 2 suivant. */
function section(text: string, heading: string): string | undefined {
  return text
    .split("\n\n## ")
    .map((part, index) => (index === 0 ? part : `## ${part}`))
    .find((part) => part.startsWith(heading))
}

/** Une version publiée (`node_versions`), comme `publish_node` l'écrit. */
function version(path: string, revision: number, title: string, at: string): Row {
  return { node_id: nodeId(path), revision, title, summary: `${title}.`, kind: "page", meta: {}, blocks: [], author: null, created_at: at }
}

let journalIds = 0

/** Une ligne de journal d'un appel d'outil de `person` (`<p>_read` sans erreur par défaut). */
function journalLine(person: Person, target: string, at: string, fields: Row = {}): Row {
  journalIds += 1
  return { id: journalIds, org_id: O.id, user_id: PEOPLE[person].id, team_id: null, method: "tools/call", tool: "acme_read", target, is_error: false, ts: at, ...fields }
}

/** Des blocs écrits par `person` à `at` (`blocks.updated_by`). */
function authored(tables: Tables, ids: string[], person: Person, at: string): void {
  for (const row of tables.blocks.filter((block) => ids.includes(String(block.id)))) Object.assign(row, { updated_by: PEOPLE[person].id, updated_at: at })
}

/** Léa, de Ventes (son équipe par défaut) et de Support. */
function leaOf(ref: ReferenceOrgSql): Identity {
  return ref.identityOf("lea", { teams: [ref.teamOf("ventes", "lea"), ref.teamOf("support", "lea")] })
}

describe.skipIf(!sqlConfigured || privatePending)(privateFolderSuite(portable("Contextes of the person (E03-S08, AC1)"), privatePending), { timeout: REAL_BASE_TIMEOUT }, () => {
  const RULE = `Règle : ${"chaque devis est relu avant envoi. ".repeat(28)}`.trim()
  const TEMPLATE = Array.from({ length: 10 }, (_, index) => `ligne ${index} du modèle de relance`).join("\n")
  const VENTES_HEAD = "## Context: team Ventes (ventes/contexte)\nTeam Ventes. Lead: Claire Morel."
  // E11-S03 (AC-b1) : plus de taille par partie, le Contexte de Ventes est servi entier, son bloc clôturé compris.
  const VENTES_WHOLE = `${VENTES_HEAD}\n### Règles\n\n${RULE}\n\n\`\`\`text\n${TEMPLATE}\n\`\`\``

  /** Les Contextes de O : publiés, un brouillon ouvert sur celui de Tout le monde, la racine publiée, un Contexte d'une équipe d'ailleurs. */
  function contextTables(rules: RuleSpec[] = [], space: Partial<ContentNode> = {}): Tables {
    const tables = oTables(
      [
        { path: "support/faq", title: "FAQ support", summary: "Réponses types." },
        { path: "private/lea/contexte", ...space },
        { path: "conseil", owner: { kind: "team", teamId: "team-conseil", userId: null } },
        { path: "conseil/contexte" },
      ],
      rules,
    )
    // Un Contexte n'existe qu'au chemin d'une équipe de l'organisation (`is_context_path`) : l'équipe Conseil, sans Léa.
    tables.teams.push({ id: "team-conseil", org_id: O.id, slug: "conseil", name: "Conseil", lead_user_id: null })
    // Léa est de Support en base aussi (`leaOf`) : la base ne rend le contenu d'un Contexte qu'à qui le lit
    // (`20261021130000`).
    tables.team_members.push({ team_id: TEAMS.support.id, user_id: PEOPLE.lea.id, role: "member" })
    addBlocks(tables, "guide", "published", [{ type: "paragraph", text: "Guide de l'organisation." }])
    addBlocks(tables, "contexte", "published", [
      { type: "heading", text: "Mission", data: { level: 1 } },
      { type: "paragraph", text: "Acme Test conçoit des opérations d'autoconsommation collective." },
      { type: "reference", data: { path: "support/faq" } },
      { type: "heading", text: "Règles", data: { level: 1 } },
      { type: "paragraph", text: "Aucun email n'est envoyé sans accord." },
    ])
    addBlocks(tables, "contexte", "draft", [{ type: "paragraph", text: "BROUILLON du contexte." }])
    openDraftRow(tables, "contexte", { title: "Titre en attente" })
    addBlocks(tables, "private/lea/contexte", "published", [
      { type: "heading", text: "Ton", data: { level: 1 } },
      { type: "paragraph", text: "Tutoiement, phrases courtes." },
      // E10-S04 (AC-b3) : sous `headingBase` 3, les niveaux 4 et 5 rendent six # au plus.
      { type: "heading", text: "Détail", data: { level: 4 } },
      { type: "heading", text: "Précision", data: { level: 5 } },
    ])
    addBlocks(tables, "ventes/contexte", "published", [
      { type: "heading", text: "Règles", data: { level: 1 } },
      { type: "paragraph", text: RULE },
      { type: "code", text: TEMPLATE, data: { language: "text" } },
    ])
    addBlocks(tables, "support/contexte", "published", [{ type: "paragraph", text: "Répondre sous 24 h ouvrées." }])
    addBlocks(tables, "conseil/contexte", "published", [{ type: "paragraph", text: "Réservé au Conseil." }])
    return tables
  }

  it("should serve everyone's, the personal, the default team's then the other team's published blocks, whole (AC1 ; E11-S03, AC-b1)", async () => {
    const ref = await seedO(contextTables())
    const lea = leaOf(ref)
    const { text } = await buildContext(await ref.db("lea"), lea, {}, { userAgent: null, origin: "https://demo.example.test" })
    // 2026-10-27 : l'adresse d'Oto en première règle, plus en fin de texte.
    expect(text).toContain(`## How this workspace works\n- ${orgAddress("https://demo.example.test")}\n`)
    const start = text.indexOf("## Context: ")
    // E05-S12 (AC-1) : chaque partie s'ouvre par sa ligne de faits ; plus aucun bloc personne, organisation ni équipe.
    expect(text.slice(0, start).endsWith(`${routingLineOf(text)}\n\n`)).toBe(true)
    // Les parties de Contexte finissent le texte : ni nouveauté depuis 14 jours, ni contenu récent de Léa.
    expect(text.slice(start)).toBe(
      [
        `## Context: everyone (contexte)\n${orgFacts(lea.org)}\n### Mission\n\nAcme Test conçoit des opérations d'autoconsommation collective.\n\n→ page: FAQ support — Réponses types. (support/faq)\n\n### Règles\n\nAucun email n'est envoyé sans accord.`,
        `## Context: you only (private/lea/contexte)\n${personFacts(lea)}\n### Ton\n\nTutoiement, phrases courtes.\n\n###### Détail\n\n###### Précision`,
        VENTES_WHOLE,
        "## Context: team Support (support/contexte)\nTeam Support. Lead: Paul Girard.\nRépondre sous 24 h ouvrées.",
      ].join("\n\n"),
    )
    for (const hidden of ["BROUILLON", "Titre en attente", "Guide de l'organisation", "conseil/contexte", "Réservé au Conseil", "Read the rest"]) {
      expect(text).not.toContain(hidden)
    }

    // Jamais publié (révision 0), ou illisible (règle `none` : niveau 0 calculé, la base rend le nœud) : la partie
    // garde son en-tête et ses faits, sans corps (E05-S12, AC-3).
    const hidden = await seedO(contextTables([{ node: "support/contexte", user: "lea", level: "none" }], { status: "draft", revision: 0 }))
    const hiddenLea = leaOf(hidden)
    const served = (await buildContext(await hidden.db("lea"), hiddenLea, {}, { userAgent: null })).text
    expect(section(served, "## Context: you only")).toBe(`## Context: you only (private/lea/contexte)\n${personFacts(hiddenLea)}`)
    expect(section(served, "## Context: team Support")).toBe("## Context: team Support (support/contexte)\nTeam Support. Lead: Paul Girard.")

    // Plus de blocs publiés qu'une lecture n'en rend (`supabase-patterns.md § Error Handling`) : le premier
    // par position a l'id le plus grand, il n'arrive qu'en seconde page.
    const paged = oTables()
    addBlocks(paged, "contexte", "published", Array.from({ length: 1001 }, (_, index) => ({ id: blockUuid(0x30000 + 1000 - index), type: "paragraph" as const, text: `Bloc ${index}.` })))
    const many = await seedO(paged, orderedIds(paged.blocks.map((block) => String(block.id))))
    const everyone = section((await buildContext(await many.db("lea"), leaOf(many), {}, { userAgent: null })).text, "## Context: everyone")
    expect(everyone?.split("\n").slice(0, 5)).toEqual(["## Context: everyone (contexte)", orgFacts(leaOf(many).org), "Bloc 0.", "", "Bloc 1."])
  })
})

/** Nœuds de O que Léa lit, un par ligne des nouveautés après « annonces » et « ventes/devis » (E11-S16, AC-b1). */
const NEWS_NODES = ["guide", "contexte", "ventes", "ventes/contexte", "ventes/devis/modele", "ventes/x", "ventes/x/y"]

/** Le genre d'un nœud de O : un Contexte à son chemin, une page sinon (`contentTables`). */
const kindOf = (path: string) => (path === "contexte" || path.endsWith("/contexte") ? "context" : "page")

// 2026-10-27 (JB) : les nouveautés sont servies dans le bloc des contenus récents, marquées `new v<rév>`, sous la borne
// dite dans son titre ; 10 lignes au plus en tout (contexte plus court, AC9).
describe.skipIf(!sqlConfigured)(portable("what's new (E03-S08, AC2, AC3)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  it("should list the last visible version of each node and the activations since the previous ctx in this organisation, most recent first, among the recent content (AC2 ; E11-S16, AC-b1)", async () => {
    const tables = oTables()
    tables.ctx.push(
      { code: "AAAA-0001", org_id: O.id, user_id: PEOPLE.lea.id, created_at: "2026-09-20T10:00:00.000Z" },
      { code: "AAAA-0002", org_id: OTHER_ORG.id, user_id: PEOPLE.lea.id, created_at: "2026-09-24T09:00:00.000Z" },
      { code: "AAAA-0003", org_id: O.id, user_id: PEOPLE.claire.id, created_at: "2026-09-24T09:00:00.000Z" },
    )
    tables.node_versions.push(
      // La plus récente, mais illisible de Léa : elle ne prend pas une des 10 lignes.
      version("support/faq", 3, "FAQ révisée", "2026-09-24T11:00:00.000Z"),
      // Huit versions d'un même nœud : une ligne, la dernière (E11-S16, AC-b1).
      ...[2, 3, 4, 5, 6, 7, 8, 9].map((revision) => version("annonces", revision, `Annonce ${revision}`, `2026-09-23T0${revision - 1}:00:00.000Z`)),
      version("ventes/devis", 2, "Devis révisé", "2026-09-22T09:00:00.000Z"),
      // Sept autres nœuds lus de Léa : les lignes 4 à 10.
      ...NEWS_NODES.map((path, rank) => version(path, 2, `Révision ${rank}`, `2026-09-22T0${8 - rank}:00:00.000Z`)),
      version("annonces", 1, "Annonce 1", "2026-09-21T10:00:00.000Z"),
      // Onzième ligne : pas servie, la borne étant de 10 lignes en tout (contexte plus court, AC9 ; 20 avant).
      version("ventes/tarifs", 2, "Tarifs révisés", "2026-09-21T09:00:00.000Z"),
      version("ventes/tarifs", 1, "Tarifs", "2026-09-19T09:00:00.000Z"),
      // Sur la base réelle, la requête ne se lit plus : une page de versions de P, plus récentes que celles
      // de O et que Léa, membre de P, lit sous l'isolation, remplirait la lecture sans le filtre de l'organisation.
      ...Array.from({ length: READ_PAGE_ROWS }, (_, index) => ({ ...version("ventes", 5 + index, "Ailleurs", "2026-09-24T10:30:00.000Z"), node_id: OTHER_ORG.node.id })),
    )
    const activation = (orgId: string, connector: string, state: string, at: string) => ({ org_id: orgId, connector, state, created_at: "2026-09-01T00:00:00.000Z", updated_at: at })
    // Des connecteurs de `platform.connectors` (clés étrangères) : `notion`, activé avant la borne, est désactivé plus
    // bas, après elle. Les activations de ce cas remplacent le blocage de `mail` d'`oTables`.
    tables.connector_activations.splice(0)
    tables.connector_activations.push(
      activation(O.id, "mail", "active", "2026-09-24T12:00:00.000Z"),
      activation(O.id, "notion", "active", "2026-09-18T12:00:00.000Z"),
      activation(OTHER_ORG.id, "mail", "active", "2026-09-24T13:00:00.000Z"),
    )
    const ref = await seedO(tables)

    // L'horloge figée au lendemain des données : la fenêtre de 90 jours du bloc (`RECENT_DAYS`) ramènerait sinon la borne
    // du 20/09 à « maintenant − 90 jours » dès le 21/12/2026. La session s'ouvre avant l'horloge figée.
    const leaDb = await ref.db("lea")
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-09-25T08:00:00.000Z"))
    // La borne est lue avant l'émission du code : lue après, elle serait la date du code émis.
    const { text } = await buildContext(leaDb, ref.identityOf("lea"), {}, { userAgent: null })
    expect(section(text, "## Recent content")).toBe(
      [
        "## Recent content (new: published since 2026-09-20)",
        "- Connector mail activated (2026-09-24)",
        "- annonces (page, new v9, 2026-09-23): Annonce 9",
        "- ventes/devis (page, new v2, 2026-09-22): Devis révisé",
        ...NEWS_NODES.map((path, rank) => `- ${path} (${kindOf(path)}, new v2, 2026-09-22): Révision ${rank}`),
      ].join("\n"),
    )
    // Désactivé après la borne du code émis à l'instant : une activation inactive n'est pas une nouveauté.
    await theSeed().admin`update platform.connector_activations set state = 'inactive' where org_id = ${ref.org.id} and connector = 'notion'`
    const after = await buildContext(leaDb, ref.identityOf("lea"), {}, { userAgent: null })
    expect(after.text).not.toContain("Connector notion")

    // Sans `ctx` antérieur ni contenu récent : depuis 14 jours ; rien → aucun bloc. La session s'ouvre avant l'horloge figée.
    vi.useRealTimers()
    const empty = await seedO(oTables())
    const db = await empty.db("marc")
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-09-25T08:00:00.000Z"))
    const first = await buildContext(db, empty.identityOf("marc"), {}, { userAgent: null })
    expect(section(first.text, "## Recent content")).toBeUndefined()
  })

  it("should serve a page published yesterday as new at the next conversation, then no more (AC3)", async () => {
    const yesterday = ago(24)
    const tables = oTables()
    tables.node_versions.push(version("ventes/devis", 2, "Devis révisé", yesterday))
    const ref = await seedO(tables)
    const db = await ref.db("claire")

    const first = await buildContext(db, ref.identityOf("claire"), {}, { userAgent: null })
    expect(section(first.text, "## Recent content")?.split("\n")[1]).toBe(`- ventes/devis (page, new v2, ${day(yesterday)}): Devis révisé`)
    // La conversation suivante : plus nouvelle depuis la précédente, ni lue ni écrite par Claire, plus servie.
    const next = await buildContext(db, ref.identityOf("claire"), {}, { userAgent: null })
    expect(next.text).not.toContain("ventes/devis (page")
  })
})

// 2026-10-27 (JB) : huit contenus proches de la demande au plus (cinq avant), seuil de pertinence inchangé.
describe.skipIf(!sqlConfigured)(portable("pages and tables close to the request"), { timeout: REAL_BASE_TIMEOUT }, () => {
  it("should list eight close pages at most", async () => {
    const pages = Array.from({ length: 9 }, (_, index): ContentNode => ({ path: `annonces/releve_${index}`, title: `Relevé des compteurs ${index}`, summary: `Relevé des compteurs du site ${index}.` }))
    const ref = await seedO(oTables(pages))
    const { text } = await buildContext(await ref.db("lea"), ref.identityOf("lea"), { phrase: "relevé des compteurs" }, { userAgent: null })
    const lines = section(text, "## Pages and tables close to the request")?.split("\n") ?? []
    expect(lines.filter((line) => line.startsWith("- annonces/releve_"))).toHaveLength(8)
  })
})

// 2026-10-27 (JB) : nouveautés et contenus récents en un bloc, une ligne par contenu, jamais deux fois le même.
describe("recentText", () => {
  it("should serve one line per content, the new version winning over the recent read, connectors kept, most recent first, 10 at most", () => {
    const since = "2026-10-20T09:00:00.000Z"
    const news = {
      versions: [{ path: "ventes/devis", kind: "page", revision: 3, title: "Devis 2026", at: "2026-10-26T08:00:00.000Z" }],
      activations: [{ connector: "mail", at: "2026-10-25T08:00:00.000Z" }],
    }
    const documents = [
      { path: "ventes/devis", kind: "page", title: "Devis 2026", at: "2026-10-27T08:00:00.000Z" },
      { path: "ventes/suivi", kind: "table", title: "Suivi", at: "2026-10-24T08:00:00.000Z" },
    ]
    expect(recentText(documents, news, since)).toEqual({
      name: "recent content",
      text: [
        "## Recent content (new: published since 2026-10-20)",
        "- ventes/devis (page, new v3, 2026-10-26): Devis 2026",
        "- Connector mail activated (2026-10-25)",
        "- ventes/suivi (table, 2026-10-24): Suivi",
      ].join("\n"),
    })
    const many = Array.from({ length: 25 }, (_, index) => ({ path: `ventes/p${String(index).padStart(2, "0")}`, kind: "page", title: `P${index}`, at: `2026-10-${String(26 - index).padStart(2, "0")}T08:00:00.000Z` }))
    const lines = recentText(many, null, null)?.text.split("\n") ?? []
    // Contexte plus court (AC9) : 10 lignes (20 avant).
    expect([lines[0], lines.length, lines.at(-1)]).toEqual(["## Recent content", 11, "- ventes/p09 (page, 2026-10-17): P9"])
    expect(recentText([], { versions: [], activations: [] }, since)).toBeNull()
  })
})

// 2026-10-27 (JB) : `context` ne sert plus ces procédures ; l'accueil (« Lancer avec Claude ») les lit dans le même ordre.
describe.skipIf(!sqlConfigured)(portable("useful procedures of the home (E03-S08, AC4)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  const PROCEDURES: ContentNode[] = [
    { path: "ventes/relance", kind: "procedure", summary: "Relance les devis en attente." },
    { path: "ventes/qualifier", kind: "procedure", summary: "Qualifie les prospects." },
    { path: "ventes/point", kind: "procedure", summary: "Fait le point sur le pipeline." },
    { path: "ventes/brouillon", kind: "procedure", summary: "Jamais publiée.", status: "draft", revision: 0 },
    { path: "support/ticket", kind: "procedure", summary: "Répond à un ticket." },
    { path: "annonces/lire", kind: "procedure", summary: "Lit les annonces." },
  ]
  const lines = (count: number, make: () => Row) => Array.from({ length: count }, make)

  it("should list the visible published procedures by the usage over 90 days the person may count, then by path (AC4)", async () => {
    const tables = oTables(PROCEDURES)
    // Sur la base réelle, Claire membre de P : ses lignes de P lui reviennent sous l'isolation, le service les écarte.
    tables.members.push({ org_id: OTHER_ORG.id, user_id: PEOPLE.claire.id, role: "member", default_team_id: null, profile: { name: PEOPLE.claire.name, handle: "claire" } })
    const ventes = { team_id: TEAMS.ventes.id }
    // Aux bords de la fenêtre de 90 jours : une ligne de 89 jours compte, une de 91 jours non.
    const inside = ago(24 * 89)
    const outside = ago(24 * 91)
    tables.journal.push(
      ...lines(4, () => journalLine("claire", "ventes/point", ago(24), ventes)),
      ...lines(3, () => journalLine("lea", "ventes/relance", inside, ventes)),
      journalLine("lea", "ventes/qualifier", ago(48), ventes),
      ...lines(5, () => journalLine("paul", "annonces/lire", ago(24), { team_id: TEAMS.support.id })),
      // Comptées, elles mettraient qualifier (4) devant relance (3) dans l'ordre de Claire.
      ...lines(3, () => journalLine("claire", "ventes/qualifier", outside, ventes)),
      ...lines(6, () => journalLine("claire", "ventes/qualifier", ago(24), { org_id: OTHER_ORG.id })),
      ...lines(2, () => journalLine("ada", "ventes/relance", ago(24))),
    )
    const ref = await seedO(tables)
    const paths = async (person: Person, who: Identity) => (await usefulProcedures(await ref.db(person), who, 60)).map((procedure) => procedure.path)

    // Claire mène Ventes : ses lignes et celles de Ventes comptent (H74, N3).
    expect(await paths("claire", ref.identityOf("claire"))).toEqual(["ventes/point", "ventes/relance", "ventes/qualifier", "annonces/lire"])
    // Léa, simple membre : ses seules lignes.
    expect(await paths("lea", ref.identityOf("lea"))).toEqual(["ventes/relance", "ventes/qualifier", "annonces/lire", "ventes/point"])
    // Ada, administratrice et simple membre de Ventes : ses lignes et toutes celles de ses équipes (isOrgAdmin).
    expect(await paths("ada", ref.identityOf("ada", { teams: [ref.teamOf("ventes", "ada")] }))).toEqual(["ventes/relance", "ventes/point", "ventes/qualifier", "annonces/lire", "support/ticket"])
    const empty = await seedO(oTables())
    expect(await usefulProcedures(await empty.db("marc"), empty.identityOf("marc"), 60)).toEqual([])
  })
})

describe.skipIf(!sqlConfigured)(portable("recent content (E03-S08, AC5 ; E05-S12, AC-20)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  it("should list the pages and tables the person read, wrote or published over 90 days, dated by their latest source, never a procedure, a Contexte, the root, a node she only created or an unreadable node (AC5)", async () => {
    const tables = oTables([
      { path: "ventes/suivi", kind: "table", title: "Suivi des prospects" },
      { path: "ventes/relance", kind: "procedure", title: "Relancer" },
      { path: "ventes/devis", title: "Devis" },
      { path: "ventes/devis/modele", title: "Modèle de devis" },
      { path: "ventes/tarifs", title: "Tarifs 2026" },
      { path: "ventes/x", title: "Notes de Léa" },
      // Des pages qu'elle lit, chacune n'ayant qu'une source, datée de 91 jours : jamais listées.
      { path: "annonces/lue", title: "Lue il y a 91 jours" },
      { path: "annonces/ecrite", title: "Écrite il y a 91 jours" },
      { path: "annonces/publiee", title: "Publiée il y a 91 jours" },
      // Son dossier personnel, posé par déclencheur à son nom, jamais publié : pas un document.
      { path: "private/lea", status: "draft", revision: 0 },
      // Une page qu'elle lit, lue, écrite et publiée par Claire seule (voir plus bas).
      { path: "annonces/de_claire", title: "Page de Claire" },
    ])
    const at = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 20, 30].map((hours) => [hours, ago(hours)]))
    // Aux bords de la fenêtre de 90 jours : une source de 89 jours compte, une de 91 jours non.
    const inside = ago(24 * 89)
    const outside = ago(24 * 91)
    const write = { tool: "acme_write" }
    tables.journal.push(
      journalLine("lea", "ventes/devis", at[30]),
      journalLine("lea", "ventes/devis/modele", at[20], write),
      journalLine("lea", "support/faq", at[10]),
      journalLine("lea", "journal", at[9]),
      journalLine("lea", "ventes/relance", at[8]),
      journalLine("lea", "contexte", at[7]),
      journalLine("lea", "guide", at[6]),
      journalLine("lea", "ventes/tarifs", at[5], { is_error: true }),
      journalLine("lea", "table.rows", at[4], { tool: "acme_call" }),
      journalLine("claire", "ventes/zone", at[3]),
      journalLine("lea", "annonces/lue", outside),
    )
    authored(tables, addBlocks(tables, "ventes/suivi", "published", [{ type: "row", key: "P-1", data: { ville: "Valbrune" } }]), "lea", at[2])
    authored(tables, addBlocks(tables, "ventes/x", "draft", [{ type: "paragraph", text: "Brouillon de Léa." }]), "lea", at[12])
    authored(tables, addBlocks(tables, "ventes/relance", "published", [{ type: "paragraph", text: "Étape." }]), "lea", at[1])
    authored(tables, addBlocks(tables, "annonces/ecrite", "draft", [{ type: "paragraph", text: "Écrit il y a longtemps." }]), "lea", outside)
    // Un bloc `draft` ne se lit que sous le brouillon ouvert de son nœud (`blocks_select_level`) : ceux-ci ont le leur.
    for (const path of ["ventes/x", "annonces/ecrite"]) openDraftRow(tables, path)
    for (const [path, updated] of [["ventes/tarifs", inside], ["annonces/publiee", outside], ["guide", at[1]], ["private/lea", at[1]]]) {
      Object.assign(tables.nodes.find((row) => row.id === nodeId(path)) ?? {}, { updated_by: PEOPLE.lea.id, updated_at: updated })
    }
    // Sur la base réelle, la requête ne se lit plus : la page de Claire, que Léa lit, a les trois sources de
    // Claire, plus récentes que chaque document de la liste de Léa ; une source que le service ne filtrerait
    // pas par la personne la mettrait en tête.
    tables.journal.push(journalLine("claire", "annonces/de_claire", at[1]))
    authored(tables, addBlocks(tables, "annonces/de_claire", "published", [{ type: "paragraph", text: "Écrit par Claire." }]), "claire", at[1])
    Object.assign(tables.nodes.find((row) => row.id === nodeId("annonces/de_claire")) ?? {}, { updated_by: PEOPLE.claire.id, updated_at: at[1] })
    const ref = await seedO(tables)

    const block = await recentBlock(await ref.db("lea"), ref.identityOf("lea"), null)
    expect(block?.text).toBe(
      [
        "## Recent content",
        `- ventes/suivi (table, ${day(at[2])}): Suivi des prospects`,
        `- ventes/x (page, ${day(at[12])}): Notes de Léa`,
        `- ventes/devis/modele (page, ${day(at[20])}): Modèle de devis`,
        `- ventes/devis (page, ${day(at[30])}): Devis`,
        `- ventes/tarifs (page, ${day(inside)}): Tarifs 2026`,
      ].join("\n"),
    )
    const empty = await seedO(oTables())
    expect(await recentBlock(await empty.db("marc"), empty.identityOf("marc"), null)).toBeNull()
  })
})

// E11-S03 (AC-b1, HN-E11S03-15, fiche D134) : plus de taille par bloc ; les bornes en lignes restent, et un arrêt se dit.
describe.skipIf(!sqlConfigured)(portable("the dynamic blocks served whole (E03-S08, AC6 ; E11-S03, AC-b1)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  it("should serve the recent documents whole", async () => {
    // Les 10 lignes servies (contexte plus court, AC9), aux titres assez longs pour dépasser l'ancienne taille.
    const documents = Array.from({ length: 10 }, (_, index): ContentNode => ({ path: `annonces/doc${String(index).padStart(2, "0")}`, title: `${"Un document au titre long ".repeat(6)}${index}` }))
    const updated = documents.map((_, index) => ago(index + 1))
    const tables = oTables(documents)
    documents.forEach((document, index) => {
      Object.assign(tables.nodes.find((row) => row.id === nodeId(document.path)) ?? {}, { updated_by: PEOPLE.marc.id, updated_at: updated[index] })
    })
    const documentsRef = await seedO(tables)
    const recent = await recentBlock(await documentsRef.db("marc"), documentsRef.identityOf("marc"), null)
    const recentLines = ["## Recent content", ...documents.map((document, index) => `- ${document.path} (page, ${day(updated[index])}): ${document.title}`)]
    // Plus longs que l'ancienne taille de 1 400 : entiers.
    expect(recent).toEqual({ name: "recent content", text: recentLines.join("\n") })
    expect(recent?.text.length).toBeGreaterThan(1_400)
  })
})

describe.skipIf(!sqlConfigured || privatePending)(privateFolderSuite(portable("previewContext (E03-S08, AC8)"), privatePending), { timeout: REAL_BASE_TIMEOUT }, () => {
  it("should render the text context would serve at the same instant, with the size, state and Contexte path of each block, writing nothing", async () => {
    const tables = oTables([
      { path: "private/lea/contexte" },
      { path: "ventes/relance", kind: "procedure", title: "Relancer les devis", summary: "Relance les devis en attente." },
    ])
    addBlocks(tables, "contexte", "published", [{ type: "paragraph", text: "Acme Test conçoit des opérations." }])
    addBlocks(tables, "ventes/contexte", "published", [{ type: "paragraph", text: `${"Une règle de Ventes. ".repeat(40)}\n${"Une autre règle. ".repeat(40)}` }])
    // Des étapes plus longues que le plafond (35 000, E11-S03) : jamais servies depuis le 2026-10-27, `read` les sert.
    addBlocks(tables, "ventes/relance", "published", [{ type: "paragraph", text: "Étape. ".repeat(6000) }])
    tables.ctx.push({ code: "AAAA-0001", org_id: O.id, user_id: PEOPLE.lea.id, created_at: "2026-09-20T10:00:00.000Z" })
    // Le vrai routage (`route_candidates`) sert la procédure : son résumé porte la demande mot pour mot.
    const ref = await seedO(tables)
    const db = await ref.db("lea")
    const lea = leaOf(ref)
    const phrase = "relance les devis"
    /** Ce que `context` écrit : un code par conversation (`ctx`) et, par sa porte, le journal. */
    const written = async () =>
      (await theSeed().admin<{ ctx: number; journal: number }[]>`
        select (select count(*)::int from platform.ctx where org_id = ${ref.org.id}) as ctx,
               (select count(*)::int from platform.journal where org_id = ${ref.org.id}) as journal`)[0]
    const before = await written()

    const preview = await previewContext(db, lea, { phrase })
    expect(await written()).toEqual(before)
    // 2026-10-20 : le poids sans plafond (la jauge d'un Contexte) : un bloc servi entier y pèse ce qu'il pèse au rapport.
    const entier = new Map(preview.whole.blocks.map((bloc) => [bloc.name, bloc.chars]))
    for (const bloc of preview.blocks.filter((un) => un.status === "full")) expect(entier.get(bloc.name), bloc.name).toBe(bloc.chars)
    expect(preview.whole.total).toBeGreaterThanOrEqual(preview.blocks.reduce((somme, bloc) => somme + bloc.chars, 0))
    // 2026-12-14 : le pire cas d'une demande ; trois équipes au plus, rien n'y est résumé : il pèse ce que pèse l'aperçu.
    expect(preview.worst).toEqual({ ...preview.whole, summarised: [] })
    const built = await buildContext(db, lea, { phrase }, { userAgent: null })
    expect(preview.text).toBe(built.text.replace(/^ctx: \S+/, "ctx: XXXX-XXXX"))
    // Contexte plus court (AC7, décision de JB) : les mots en commun en données de l'aperçu seulement, pour l'auteur ; ni
    // eux ni le score dans le texte servi, contenus proches compris.
    expect({ budget: preview.budget, served: preview.served, candidates: preview.candidates }).toEqual({
      budget: CONTEXT_BUDGET,
      served: built.data?.served,
      candidates: (built.data?.candidates as { path: string }[]).map((one) => ({ ...one, words: one.path === "ventes/relance" ? ["relance", "devis"] : expect.any(Array) })),
    })
    expect(preview.related?.length).toBeGreaterThan(0)
    expect(preview.related?.every((one) => typeof one.score === "number" && Array.isArray(one.words))).toBe(true)
    expect(preview.text).not.toMatch(/score \d|words in common/)
    // E05-S12 (AC-4) : une partie par Contexte, nommée par son chemin, `path` seulement quand son corps est servi.
    expect(preview.blocks.map(({ name, status, path }) => [name, status, path])).toEqual([
      ["code", "full", null],
      ["related", "full", null],
      ["contexte", "full", "contexte"],
      ["private/lea/contexte", "full", null],
      // Plus de taille par partie (E11-S03, AC-b1) : le Contexte de Ventes, plus long que l'ancienne, entier.
      ["ventes/contexte", "full", "ventes/contexte"],
      ["support/contexte", "full", null],
      // Ni nouveauté depuis la borne, ni contenu récent de Léa : aucun bloc (« Nothing new. » n'est plus servi).
    ])
    // 2026-10-27 : ni étapes, ni procédures utiles ; la procédure décidée en tête des proches, à lire.
    expect(preview.text).not.toContain("Étape. ")
    expect(preview.text).toContain(" (best match)")
    const included = preview.blocks.filter((block) => block.chars > 0)
    expect(included.reduce((sum, block) => sum + block.chars, 0) + 2 * (included.length - 1)).toBe(preview.text.length)
    const ventes = preview.blocks.find((block) => block.name === "ventes/contexte")
    const ventesText = section(preview.text, "## Context: team Ventes") ?? ""
    const ventesHead = "## Context: team Ventes (ventes/contexte)\nTeam Ventes. Lead: Claire Morel."
    expect([ventes?.chars, ventes?.head, ventesText]).toEqual([ventesText.length, ventesHead.length, `${ventesHead}\n${"Une règle de Ventes. ".repeat(40)}\n${"Une autre règle. ".repeat(40)}`])
  })
})

describe.skipIf(!sqlConfigured)(portable("filtering by the service (E03-S08, AC9)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  it("should serve Paul no ventes/ path he does not read in any block, from nodes, versions, blocks, links and journal lines the database returns", async () => {
    const tables = oTables([
      { path: "contexte/offres", owner: { kind: "team", teamId: TEAMS.ventes.id, userId: null }, title: "Offres de Ventes" },
      { path: "ventes/relance", kind: "procedure", summary: "Relance les devis." },
      { path: "support/ticket", kind: "procedure", summary: "Répond à un ticket." },
    ])
    const [paragraph] = addBlocks(tables, "contexte", "published", [{ type: "paragraph", text: "Les pages utiles sont liées ci-dessous." }])
    addBlocks(tables, "ventes/contexte", "published", [{ type: "paragraph", text: "Règles de Ventes." }])
    let linkId = 0
    for (const path of ["ventes/devis", "support/faq"]) {
      linkId += 1
      tables.links.push({ id: linkId, org_id: O.id, source_node_id: nodeId("contexte"), source_block_id: paragraph, target_path: path, target_key: null, target_node_id: nodeId(path) })
    }
    const faqAt = ago(3)
    tables.ctx.push({ code: "AAAA-0001", org_id: O.id, user_id: PEOPLE.paul.id, created_at: ago(24 * 5) })
    tables.node_versions.push(version("ventes/devis", 2, "Devis révisé", ago(2)), version("support/faq", 2, "FAQ révisée", faqAt))
    tables.journal.push(
      ...Array.from({ length: 3 }, () => journalLine("paul", "ventes/relance", ago(5), { team_id: TEAMS.support.id })),
      journalLine("paul", "ventes/tarifs", ago(6)),
      journalLine("claire", "ventes/devis", ago(1), { team_id: TEAMS.ventes.id }),
    )
    authored(tables, addBlocks(tables, "ventes/devis", "published", [{ type: "paragraph", text: "Écrit par Paul." }]), "paul", ago(4))
    Object.assign(tables.nodes.find((row) => row.id === nodeId("ventes/tarifs")) ?? {}, { updated_by: PEOPLE.paul.id, updated_at: ago(7) })
    const ref = await seedO(tables)
    const db = await ref.db("paul")
    const paul = ref.identityOf("paul")

    // L'aperçu d'abord : il n'émet aucun code, et le code que `context` émet ferait la borne des nouveautés suivantes.
    const preview = (await previewContext(db, paul, {})).text
    const built = (await buildContext(db, paul, {}, { userAgent: null })).text
    for (const text of [built, preview]) {
      // La vue invité nomme le seul contenu de Ventes que Paul lit : le dossier que possède Support, et ce qu'il porte.
      const guests = section(text, SERVED_GUESTS.title)
      expect(guests?.split("\n").slice(2)).toEqual(["### Team Ventes. Lead: Claire Morel.", "- ventes/zone (+1 under it) — ventes/zone — Summary of ventes/zone."])
      expect(text.replace(guests ?? "", "")).not.toMatch(/ventes\//)
      expect(text).not.toContain("contexte/offres")
      expect(section(text, "## Context: everyone")).toBe(
        `## Context: everyone (contexte)\n${orgFacts(paul.org)}\nLes pages utiles sont liées ci-dessous.`,
      )
      expect(section(text, "## Recent content")?.split("\n").slice(1)).toEqual([`- support/faq (page, new v2, ${day(faqAt)}): FAQ révisée`])
    }
  })
})

describe.skipIf(!sqlConfigured)(portable("acme_context through MCP (E03-S08, AC10)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  it("should serve the Contextes in the text, the same text in both channels, and only the fields of E03-S01 and E03-S02", async () => {
    const tables = oTables()
    addBlocks(tables, "contexte", "published", [{ type: "paragraph", text: "Acme Test conçoit des opérations." }])
    const ref = await seedO(tables)
    const lea = leaOf(ref)
    const deps = { db: await ref.db("lea"), org: lea.org, caller: { kind: "member" as const, identity: lea }, userAgent: "unit-test", journal: [], origin: "https://acme.test" }
    const session = await connectDeps({ ...deps, activeConnectors: () => Promise.resolve(new Set<string>()), adoptedConnectors: () => Promise.resolve(new Set<string>()) })

    const { text, result, isError } = await session.call("context", { phrase: "bonjour" })
    expect(isError).toBe(false)
    expect(section(text, "## Context: everyone")).toBe(`## Context: everyone (contexte)\n${orgFacts(lea.org)}\nAcme Test conçoit des opérations.`)
    const code = /^ctx: (\S+)/.exec(text)?.[1]
    expect(result.structuredContent).toEqual({ ctx: code, text, next_actions: [], served: null, candidates: [], data_question: false })
    expect(session.journal).toEqual([
      expect.objectContaining({ method: "tools/call", tool: `${ref.org.prefix}_context`, target: null, args: { phrase: "[masked]" }, ctx: code, result_chars: text.length }),
    ])
  })
})

describe.skipIf(!sqlConfigured)(portable("pages, tables and titled links of a Contexte (E03-S08, AC12 ; 2026-12-14)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  function link(tables: Tables, block: string, path: string, target: string | null): void {
    tables.links.push({ id: tables.links.length + 1, org_id: O.id, source_node_id: nodeId("contexte"), source_block_id: block, target_path: path, target_key: null, target_node_id: target })
  }

  // E05-S12 (D110 b) : ses procédures aussi, sous « Pages, tables and procedures here: ».
  // 2026-12-14 (décidé par JB) : plus de liste « Linked pages: » ; un lien nu prend le titre de sa cible trouvée, publiée et
  // lisible (un ancien chemin compris), les autres restent tels qu'écrits.
  it("should list its readable published pages, tables and procedures, 20 lines at most then the pointer to read, and title its bare links in its text", async () => {
    const tables = oTables([
      { path: "contexte/tarifs", title: "Tarifs 2026", summary: "Les tarifs des études." },
      { path: "contexte/equipe", kind: "table", title: "Équipe", summary: "Qui fait quoi." },
      { path: "contexte/notes", status: "draft", revision: 0 },
      { path: "contexte/accueil", kind: "procedure" },
      { path: "contexte/offres", owner: { kind: "team", teamId: TEAMS.ventes.id, userId: null } },
      { path: "support/faq", title: "FAQ support", summary: "Réponses types." },
      { path: "ventes/modele_relance" },
      { path: "support/delais", title: "Délais", summary: "Délais de réponse." },
      { path: "support/faq_clients", title: "FAQ clients", summary: "Questions des clients." },
    ])
    tables.node_aliases.push({ org_id: O.id, old_path: "support/ancienne_faq", node_id: nodeId("support/faq_clients") })
    const [first, reference, second] = addBlocks(tables, "contexte", "published", [
      { type: "paragraph", text: "Voir [[support/faq]], [[ventes/modele_relance]] et [[contexte/tarifs]]." },
      { type: "reference", data: { path: "support/delais" } },
      { type: "paragraph", text: "Aussi [[support/absente]], [[support/ancienne_faq]] et [[support/faq]]." },
    ])
    // Plus de liens qu'une lecture n'en rend (`supabase-patterns.md § Error Handling`) : les suivants n'arrivent
    // qu'en seconde page (la base numérote les liens dans l'ordre où la graine les écrit).
    for (let rank = 0; rank < 1000; rank += 1) link(tables, first, "support/absente", null)
    // Un bloc ne cite un chemin qu'une fois par clé (`links_source_target_key`) : chacun de ces liens a la sienne.
    tables.links.forEach((row, rank) => Object.assign(row, { target_key: `k${rank}` }))
    link(tables, first, "support/faq", nodeId("support/faq"))
    link(tables, first, "ventes/modele_relance", null)
    link(tables, first, "contexte/tarifs", nodeId("contexte/tarifs"))
    link(tables, reference, "support/delais", null)
    link(tables, second, "support/absente", null)
    link(tables, second, "support/ancienne_faq", null)
    link(tables, second, "support/faq", nodeId("support/faq"))
    // Une page jamais publiée n'est pas une page liée (N9).
    link(tables, second, "contexte/notes", nodeId("contexte/notes"))
    const ref = await seedO(tables)

    const contexte = section((await buildContext(await ref.db("paul"), ref.identityOf("paul"), {}, { userAgent: null })).text, "## Context: everyone")
    expect(contexte?.slice(contexte.indexOf("\n\nPages, tables and procedures here:") + 2)).toBe(
      [
        "Pages, tables and procedures here:",
        "- contexte/accueil — contexte/accueil — Summary of contexte/accueil.",
        "- contexte/equipe — Équipe — Qui fait quoi.",
        "- contexte/tarifs — Tarifs 2026 — Les tarifs des études.",
      ].join("\n"),
    )
    expect(contexte).toContain("Voir [[support/faq|FAQ support]], [[ventes/modele_relance]] et [[contexte/tarifs|Tarifs 2026]].")
    expect(contexte).toContain("Aussi [[support/absente]], [[support/ancienne_faq|FAQ clients]] et [[support/faq|FAQ support]].")
    expect(contexte).not.toContain("Linked pages:")

    // 22 enfants lisibles et un lien vers une page qu'il lit : les 20 lignes sont des enfants, pas de titre
    // pour la liste vide, et le pointeur dit la coupe (N20) ; avant eux par id, 1 000 enfants de Ventes
    // qu'il ne lit pas : les lisibles n'arrivent qu'en seconde page.
    const hidden = Array.from({ length: 1000 }, (_, index): ContentNode => ({ path: `contexte/a${String(index).padStart(3, "0")}`, owner: { kind: "team", teamId: TEAMS.ventes.id, userId: null } }))
    const crowded = oTables([...hidden, ...Array.from({ length: 22 }, (_, index) => ({ path: `contexte/c${String(index).padStart(2, "0")}` }))])
    const [many] = addBlocks(crowded, "contexte", "published", [{ type: "paragraph", text: "Beaucoup de pages, et [[support/faq]]." }])
    link(crowded, many, "support/faq", nodeId("support/faq"))
    const crowdedRef = await seedO(crowded)
    // La base réelle tire les identifiants au hasard : les 22 lisibles en reçoivent un qui suit ceux de Ventes
    // (`ffffffff-ffff-…`) ; aucune ligne ne vise ces nœuds.
    await theSeed().admin`
      update platform.nodes set id = ('ffffffff-ffff-4fff-bfff-' || substr(md5(id::text || random()::text), 1, 12))::uuid
       where org_id = ${crowdedRef.org.id} and path like 'contexte/c%'`
    const listed = section((await buildContext(await crowdedRef.db("paul"), crowdedRef.identityOf("paul"), {}, { userAgent: null })).text, "## Context: everyone")?.split("\n") ?? []
    expect(listed.slice(4)).toEqual([
      "Pages, tables and procedures here:",
      ...Array.from({ length: 20 }, (_, index) => `- contexte/c${String(index).padStart(2, "0")} — contexte/c${String(index).padStart(2, "0")} — Summary of contexte/c${String(index).padStart(2, "0")}.`),
      // E11-S03 (AC-b2) : le pointeur dit l'arrêt des listes.
      `Only the first 20 entries are listed. Read the rest: ${crowdedRef.org.prefix}_read {"path": "contexte"}.`,
    ])
  })
})

describe.skipIf(!sqlConfigured || privatePending)(privateFolderSuite(portable("failures (E03-S08, AC13)"), privatePending), { timeout: REAL_BASE_TIMEOUT }, () => {
  /** Une lecture en panne, rendue comme le module la rend : `fromDatabaseError` n'en garde jamais le message. */
  const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout on platform.links" }
  const failure = (context: string) => () => Promise.reject(fromDatabaseError(TIMEOUT, context))

  it("should replace the Contextes by their header and a pointer, omit a dynamic block whose read fails, log it, and still serve the ctx", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const tables = oTables([{ path: "private/lea/contexte" }, { path: "annonces/lire", kind: "procedure", summary: "Lit les annonces." }])
    addBlocks(tables, "contexte", "published", [{ type: "paragraph", text: "Acme Test conçoit des opérations." }])
    tables.journal.push(journalLine("lea", "annonces", ago(1)))
    const ref = await seedO(tables)
    const db = await ref.db("lea")
    const lea = leaOf(ref)
    const prefix = ref.org.prefix

    // La lecture des liens des Contextes en panne (`contexts.ts`).
    vi.mocked(contextBodies).mockImplementationOnce(failure("context: context links"))
    const contexts = await buildContext(db, lea, {}, { userAgent: null })
    // E05-S12 (AC-3) : l'en-tête, la ligne de faits, puis le pointeur.
    const notLoaded = (header: string, path: string, facts: string) => `## Context: ${header} (${path})\n${facts}\nNot loaded: read it with ${prefix}_read {"path": "${path}"}.`
    const everyoneNotLoaded = notLoaded("everyone", "contexte", orgFacts(lea.org))
    expect(contexts.text.slice(contexts.text.indexOf("## Context: "), contexts.text.indexOf("\n\n## Recent content"))).toBe(
      [
        everyoneNotLoaded,
        notLoaded("you only", "private/lea/contexte", personFacts(lea)),
        notLoaded("team Ventes", "ventes/contexte", "Team Ventes. Lead: Claire Morel."),
        notLoaded("team Support", "support/contexte", "Team Support. Lead: Paul Girard."),
      ].join("\n\n"),
    )
    expect(log).toHaveBeenCalledWith("[platform] context: contexts read failed", expect.anything())
    expect(contexts.text).not.toContain("statement timeout")

    // Les blocs écrits par la personne (`recent.ts`) : le bloc des contenus récents et des nouveautés est omis.
    const heading = "## Recent content"
    vi.mocked(recentBlock).mockImplementationOnce(failure("context: recent blocks"))
    const withoutRecent = await buildContext(db, lea, {}, { userAgent: null })
    expect(withoutRecent.text.startsWith(`ctx: ${withoutRecent.ctx}\n`)).toBe(true)
    expect(section(withoutRecent.text, heading)).toBeUndefined()
    expect(section(withoutRecent.text, "## Context: everyone")).toBe(`## Context: everyone (contexte)\n${orgFacts(lea.org)}\nAcme Test conçoit des opérations.`)
    // Les versions (`news.ts`) en panne : les contenus récents restent, sans borne ni nouveauté.
    vi.mocked(newsItems).mockImplementationOnce(failure("context: node_versions"))
    expect(section((await buildContext(db, lea, {}, { userAgent: null })).text, heading)?.split("\n")[0]).toBe(heading)
    expect(log).toHaveBeenCalledWith("[platform] context: news read failed", expect.anything())
    // Sans panne, le bloc est servi avec sa borne : l'omission n'est pas vide de sens.
    expect(section((await buildContext(db, lea, {}, { userAgent: null })).text, heading)?.split("\n")[0]).toMatch(/^## Recent content \(new: published since \d{4}-\d{2}-\d{2}\)$/)
    // La borne des nouveautés illisible (`ctx.ts`) : les contenus récents sans borne, le code est émis ; l'aperçu fait de même.
    vi.mocked(lastCtxAt).mockImplementationOnce(failure("lastCtxAt: ctx"))
    expect(section((await buildContext(db, lea, {}, { userAgent: null })).text, heading)?.split("\n")[0]).toBe(heading)
    vi.mocked(contextBodies).mockImplementationOnce(failure("context: context links"))
    expect(section((await previewContext(db, lea, {})).text, "## Context: everyone")).toBe(everyoneNotLoaded)
    for (const message of log.mock.calls.flat()) expect(String(message)).not.toContain("statement timeout")
    for (const call of log.mock.calls) expect(call[0]).toMatch(/^\[platform\] /)
  })
})

// Les propositions de `context` (AC2, AC4) : le guide seulement sans procédure servie ; une panne de lecture des connecteurs
// actifs ne prive que des fonctions, dite au log.
describe.skipIf(!sqlConfigured)(portable("routingHints (AC2, AC4)"), { timeout: REAL_BASE_TIMEOUT }, () => {
  it("should propose functions with or without a served procedure, the guide only without, and no function when the active connectors cannot be read", async () => {
    const ref = await seedO(oTables())
    const db = await ref.db("claire")
    const claire = ref.identityOf("claire")
    const phrase = "importe un CSV dans le tableau"
    const names = (hints: Awaited<ReturnType<typeof routingHints>>) => hints.functions.map(({ name }) => name)
    const none = Promise.resolve(new Set<string>())
    const free = await routingHints(db, claire, phrase, { served: false, used: none })
    const underProcedure = await routingHints(db, claire, phrase, { served: true, used: none })
    expect([names(free).includes("table.import"), free.help === null, names(underProcedure), underProcedure.help]).toEqual([true, false, names(free), null])
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const down = spyDb(db, { fail: (query) => (query.target === "connector_activations" ? { code: "57014" } : null) }).db
    expect(await routingHints(down, claire, phrase, { served: false, used: none })).toMatchObject({ functions: [], help: free.help })
    expect(loggedText(error)).toContain("[platform] context: open connectors read failed")
    error.mockRestore()
  })
})
