// La grille d'un tableau, portée d'oto-frontend (E05-S09 partie c2, AC-c2 ; E07-S03, AC2 à AC9) :
// `TableauDuNoeud` et son chargement, rendus comme la page de l'hôte les monte, sur des lectures construites
// en mémoire (forme de H93). L'hôte est simulé par ce qu'il prête : son lien (une ancre marquée) et sa
// navigation, espionnée (`ContexteDeLHote`) ; les adresses du tableau par `adresseDesReglages`. Les nombres
// attendus se calculent sur ces lignes. E11-S05 : le détail d'une provenance (AC-a2), la ligne à revoir (AC-a4), le vide
// nommé par l'assistant de la personne (AC-h1) ; 1.4.11 : l'icône de provenance, les liens d'une cellule de texte.
import type { AnchorHTMLAttributes, ComponentProps } from "react"
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { TableGridRows, TableGridSummary, TableHeader, TableRowRead } from "@otomata_tech/oto_platform/schemas"
import { adresseDesReglages, ContexteDeLHote, EcranDeTableauChargement, reglagesDepuisLAdresse, TableauDuNoeud, type Reglages } from "@otomata_tech/oto_platform/ui"
import { choisirDansLaListe, libellesDesChoix } from "../../helpers/liste-de-choix"

const naviguer = vi.fn()

beforeEach(() => naviguer.mockReset())
afterEach(cleanup)

const STATES = ["à traiter", "en cours", "à revoir", "qualifié", "écarté"]
const CHEMIN = "ventes/suivi_prospects"
const ADRESSE = `/n/${CHEMIN}`

const ENTETE: TableHeader = {
  columns: [
    { name: "ref", type: "text" },
    { name: "entreprise", type: "text" },
    { name: "email", type: "email" },
    { name: "site", type: "url" },
    { name: "montant_estime", type: "number" },
    { name: "dernier_contact", type: "date" },
    { name: "relance_le", type: "datetime" },
    { name: "actif", type: "bool" },
    { name: "statut", type: "enum", options: STATES },
  ],
  key: "ref",
  lifecycle: { column: "statut", states: STATES, working: "en cours", review: { state: "à revoir", approve: "qualifié", reject: "écarté" } },
  closed: false,
  proof: false,
}

const P001: TableRowRead = {
  key: "P-001",
  revision: 3,
  set: {
    ref: "P-001",
    entreprise: "Boulangerie des Tilleuls",
    email: "marion@valbrune.test",
    site: "https://tilleuls.test",
    montant_estime: 12000,
    dernier_contact: "2026-09-24",
    relance_le: "2026-09-30T08:00:00.000Z",
    actif: true,
    statut: "à traiter",
  },
  provenance: {
    montant_estime: { origin: "human", by: "Claire Morel", at: "2026-09-24T12:05:00.000Z", comment: "Devis signé", link: "https://valbrune.test/deliberation-12", imported: { value: 9000, at: "2026-08-01T00:00:00.000Z" } },
    email: { origin: "agent", by: "former member", at: "2026-09-24T12:05:00.000Z", link: "annuaire interne" },
    ref: { origin: "import", at: "2026-09-01T08:00:00.000Z" },
  },
}

const P002: TableRowRead = {
  key: "P-002",
  revision: 1,
  set: { ref: "P-002", site: "ftp://camping.test", actif: false, statut: "en cours" },
  verified_empty: [{ column: "email", reason: "Aucune adresse sur le site" }],
  provenance: { email: { origin: "verified_empty", by: "Léa Roux", at: "2026-09-24T09:00:00.000Z" } },
  claim: { worker: "claude-claire", by: "Claire Morel", until: "2026-09-24T12:05:00.000Z" },
}

const P003: TableRowRead = { key: "P-003", revision: 1, set: { ref: "P-003", statut: "à revoir" }, provenance: {} }

function lignes(rows: TableRowRead[], total = rows.length, count = total): { data: TableGridRows } {
  return { data: { rows, total, count } }
}

const RESUME: { data: TableGridSummary } = {
  data: {
    states: STATES.map((state) => ({ state, count: [7, 0, 3, 0, 0][STATES.indexOf(state)] })),
    sums: [{ column: "montant_estime", total: 21000 }],
    set_aside_count: 0,
  },
}

/** Le lien de l'hôte : une ancre marquée, qui transmet ce qu'on lui pose (classes et attributs du design system). */
function LienDeTest({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a data-lien-hote="" {...props}>
      {children}
    </a>
  )
}

const hrefDuTableau = (reglages: Reglages) => {
  const recherche = adresseDesReglages(reglages)
  return `${ADRESSE}${recherche ? `?${recherche}` : ""}`
}

function rendre(props: Partial<ComponentProps<typeof TableauDuNoeud>> & { parametres?: Record<string, string | string[]> } = {}) {
  const { parametres = {}, ...reste } = props
  return render(
    <ContexteDeLHote.Provider value={{ Lien: LienDeTest, chemin: ADRESSE, naviguer }}>
      <TableauDuNoeud
        chemin={CHEMIN}
        titre="Suivi des prospects"
        entete={ENTETE}
        lignes={lignes([P001, P002, P003])}
        resume={RESUME}
        reglages={reglagesDepuisLAdresse(parametres, ENTETE)}
        niveau={1}
        Lien={LienDeTest}
        hrefDuTableau={hrefDuTableau}
        adresse={ADRESSE}
        {...reste}
      />
    </ContexteDeLHote.Provider>,
  )
}

const table = () => screen.getByRole("table", { name: /^Suivi des prospects —/ })
/** La cellule d'une ligne, par sa clé (première cellule) et le nom de sa colonne. */
const cellule = (ligne: string, colonne: string) => {
  const rang = ENTETE.columns.findIndex((une) => une.name === colonne)
  const rangee = within(table())
    .getAllByRole("row")
    .find((une) => une.querySelector("td")?.textContent?.startsWith(ligne))
  if (!rangee) throw new Error(`ligne ${ligne} absente`)
  const td = rangee.querySelectorAll("td")[rang]
  if (!(td instanceof HTMLElement)) throw new Error(`cellule ${colonne} absente de ${ligne}`)
  return td
}
/** Les paramètres de la dernière adresse ouverte par l'hôte. */
const derniereAdresse = () => new URL(String(naviguer.mock.lastCall?.[0]), "http://hote.test")

describe("TableauDuNoeud, columns and cells (AC2, AC18)", () => {
  it("should show the declared columns once, by their label in sentence case, the key first as the primary cell, each value in the format of its type, never null", () => {
    rendre()
    expect(table()).toHaveAccessibleName("Suivi des prospects — 3 lignes")
    expect(within(table()).getAllByRole("columnheader").map((entete) => entete.querySelector(".oto-th-sort")?.firstChild?.textContent)).toEqual([
      "Ref",
      "Entreprise",
      "Email",
      "Site",
      "Montant estime",
      "Dernier contact",
      "Relance le",
      "Actif",
      "Statut",
    ])
    expect(within(table()).getAllByRole("row").slice(1).map((rangee) => rangee.querySelector("td[data-primary]")?.textContent?.slice(0, 5))).toEqual(["P-001", "P-002", "P-003"])
    expect(cellule("P-001", "montant_estime")).toHaveTextContent("12 000")
    expect(cellule("P-001", "montant_estime")).toHaveAttribute("data-numeric")
    expect(cellule("P-001", "dernier_contact")).toHaveTextContent("24 septembre 2026")
    expect(cellule("P-001", "relance_le")).toHaveTextContent("30 septembre 2026 à 10:00")
    expect([cellule("P-001", "actif").textContent, cellule("P-002", "actif").textContent]).toEqual(["Oui", "Non"])
    const site = within(cellule("P-001", "site")).getByRole("link", { name: "https://tilleuls.test" })
    expect([site.getAttribute("href"), site.getAttribute("target"), site.getAttribute("rel")]).toEqual(["https://tilleuls.test", "_blank", "noopener noreferrer"])
    expect(within(cellule("P-002", "site")).queryByRole("link")).toBeNull()
    expect(cellule("P-003", "entreprise")).toHaveTextContent("—")
    expect(cellule("P-002", "email")).toHaveTextContent("vérifié vide")
    expect(cellule("P-002", "ref")).toHaveTextContent("en cours · claude-claire jusqu'à 14:05")
    const corps = table().querySelector("tbody")
    expect(corps?.textContent).not.toContain("null")
    // Aucune cellule ne s'édite à l'écran : les champs des filtres vivent dans leur panneau, fermé.
    expect(corps?.querySelectorAll("input, textarea, select")).toHaveLength(0)
    // La table défile dans son cadre, bord à bord dans l'îlot du tableau, jamais la page (AC18).
    expect(table().parentElement).toHaveClass("oto-table-wrap")
    // Jamais en cartes dans une fenêtre étroite : en-têtes, tri et filtres restent (fiche D97 B).
    expect(table()).toHaveAttribute("data-responsive", "scroll")
    expect(table().closest(".oto-island-body")).toHaveAttribute("data-flush")
    expect(screen.getByRole("region", { name: "Suivi des prospects" })).toContainElement(table())
  })
})

describe("TableauDuNoeud, provenance (AC3)", () => {
  it("should show a text that is not of the type of its date column as it is stored, and format the others", () => {
    const dates = (key: string, dernier_contact: string, relance_le: string): TableRowRead => ({ key, revision: 1, set: { ref: key, dernier_contact, relance_le, statut: "fait" }, provenance: {} })
    rendre({ lignes: lignes([dates("A", "04/09/2026", "24/09/2026"), dates("B", "2026-13", "04/09/2026 14:30"), dates("C", "2026-09-04", "2026-09-24T14:30:00+02:00")]) })
    for (const texte of ["04/09/2026", "24/09/2026", "2026-13", "04/09/2026 14:30", "4 septembre 2026", "24 septembre 2026 à 14:30"]) expect(screen.getByText(texte), texte).toBeInTheDocument()
    expect(screen.queryByText(/avril|1 septembre/)).toBeNull()
  })

  // 1.4.11 : une icône « info » après la valeur ouvre le détail dans un panneau posé par-dessus le tableau, au lieu du repli.
  it("should open the provenance of a cell from its info button, over the table: who, when, comment, proof, imported value", () => {
    rendre()
    const montant = cellule("P-001", "montant_estime")
    expect(montant).toHaveTextContent(/^12 000$/)
    const bouton = within(montant).getByRole("button", { name: "Provenance de « Montant estime »" })
    expect(bouton).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(bouton)
    const panneau = screen.getByRole("dialog", { name: "Provenance de « Montant estime »" })
    expect(table()).not.toContainElement(panneau)
    const detail = within(panneau)
    expect(detail.getByText("Décidé par Claire Morel")).toBeInTheDocument()
    expect(detail.getByText("le 24 septembre 2026 à 14:05")).toBeInTheDocument()
    expect(detail.getByText("Commentaire : Devis signé")).toBeInTheDocument()
    expect(detail.getByRole("link", { name: "https://valbrune.test/deliberation-12" })).toHaveAttribute("rel", "noopener noreferrer")
    expect(detail.getByText("Valeur importée à l'origine : 9 000 (le 1 août 2026)")).toBeInTheDocument()
    fireEvent.click(within(cellule("P-001", "email")).getByRole("button", { name: "Provenance de « Email »" }))
    const email = within(screen.getByRole("dialog", { name: "Provenance de « Email »" }))
    expect(email.getByText("Rempli par l'assistant de un ancien membre")).toBeInTheDocument()
    // Une preuve hors http(s) se lit en texte, jamais en lien.
    expect(email.getByText(/annuaire interne/)).toBeInTheDocument()
    expect(email.queryByRole("link")).toBeNull()
    expect(within(cellule("P-001", "entreprise")).queryByRole("button")).toBeNull()
  })

  it("should keep the value in ink and the detail in grey, its link underlined (E11-S05, AC-a2)", () => {
    rendre()
    const montant = cellule("P-001", "montant_estime")
    expect(montant.querySelector(".oto-cell-info > .text-ink")).toHaveTextContent(/^12 000$/)
    fireEvent.click(within(montant).getByRole("button", { name: "Provenance de « Montant estime »" }))
    const panneau = within(screen.getByRole("dialog", { name: "Provenance de « Montant estime »" }))
    // Le gris est celui de la légende du design system (`oto-caption`), que le lien de texte (`oto-link`, souligné) reprend.
    expect(panneau.getByText("Décidé par Claire Morel").parentElement).toHaveClass("oto-caption")
    const lien = panneau.getByRole("link", { name: "https://valbrune.test/deliberation-12" })
    expect(lien).toHaveClass("oto-link")
    expect(panneau.getByText("Décidé par Claire Morel").parentElement).toContainElement(lien)
  })
})

describe("TableauDuNoeud, text cells (1.4.11)", () => {
  it("should follow the links written in a text cell to their node, and show a web address in a url column shortened", () => {
    const longue = "https://valbrune.test/deliberations/2026/conseil-municipal/seance-du-12-septembre-compte-rendu.pdf"
    const ligne: TableRowRead = { key: "P-009", revision: 1, set: { ref: "P-009", entreprise: String.raw`Voir [[ventes/devis\|Le devis]] et [[ventes/suivi]]`, site: longue }, provenance: {} }
    rendre({ lignes: lignes([ligne]), prefixeDesPages: "/n/" })
    const entreprise = within(cellule("P-009", "entreprise"))
    expect(entreprise.getByRole("link", { name: "Le devis" })).toHaveAttribute("href", "/n/ventes/devis")
    expect(entreprise.getByRole("link", { name: "suivi" })).toHaveAttribute("href", "/n/ventes/suivi")
    const site = within(cellule("P-009", "site")).getByRole("link")
    expect(site).toHaveAttribute("href", longue)
    expect(site.textContent?.length).toBeLessThan(longue.length)
    expect(site).toHaveAttribute("title", longue)
  })

  it("should read the links of a text cell as written when the host gives no page address", () => {
    const ligne: TableRowRead = { key: "P-009", revision: 1, set: { ref: "P-009", entreprise: "[[ventes/devis]]" }, provenance: {} }
    rendre({ lignes: lignes([ligne]) })
    expect(within(cellule("P-009", "entreprise")).queryByRole("link")).toBeNull()
    expect(cellule("P-009", "entreprise")).toHaveTextContent("[[ventes/devis]]")
  })
})

describe("TableauDuNoeud, rows in review (E11-S05, AC-a4)", () => {
  const etats = () =>
    within(table())
      .getAllByRole("row")
      .slice(1)
      .map((rangee) => rangee.getAttribute("data-state"))

  it("should mark the row whose state is the review state of the header, and no other", () => {
    rendre()
    expect(etats()).toEqual([null, null, "review"])
    cleanup()

    // Sans revue déclarée, aucune ligne n'est marquée.
    rendre({ entete: { ...ENTETE, lifecycle: { column: "statut", states: STATES, working: "en cours" } } })
    expect(etats()).toEqual([null, null, null])
  })
})

describe("TableauDuNoeud, sort (AC4)", () => {
  it("should sort a column by its header button through the host, the sorted one the other way, and say an ignored setting", () => {
    rendre({ parametres: { sort: "montant_estime", f: "couleur:contains:bleu" } })
    const montant = screen.getByRole("columnheader", { name: /Montant estime/ })
    expect(montant).toHaveAttribute("aria-sort", "ascending")
    expect(screen.getByRole("columnheader", { name: /Entreprise/ })).toHaveAttribute("aria-sort", "none")
    fireEvent.click(screen.getByRole("button", { name: "Trier sur Montant estime" }))
    expect(naviguer).toHaveBeenLastCalledWith(`${ADRESSE}?sort=-montant_estime`)
    fireEvent.click(screen.getByRole("button", { name: "Trier sur Entreprise" }))
    expect(naviguer).toHaveBeenLastCalledWith(`${ADRESSE}?sort=entreprise`)
    expect(screen.getByText("Un réglage de l'adresse n'a pas été compris : il est ignoré.")).toBeInTheDocument()
    cleanup()
    rendre({ parametres: { sort: "-montant_estime" } })
    expect(screen.getByRole("columnheader", { name: /Montant estime/ })).toHaveAttribute("aria-sort", "descending")
    expect(screen.queryByText(/n'a pas été compris/)).toBeNull()
  })
})

describe("TableauDuNoeud, search (AC5)", () => {
  it("should search from the toolbar through the host, keeping the sort and the filters, cut to 100 characters, and count the rows found", () => {
    rendre({ parametres: { q: "valbrune", sort: "ref", f: "statut:eq:à traiter", n: "40" }, lignes: lignes([P001], 1, 10) })
    const champ = screen.getByRole("searchbox", { name: "Chercher dans 10 lignes" })
    const recherche = screen.getByRole("search")
    expect(champ).toHaveValue("valbrune")
    expect(recherche).toContainElement(champ)
    fireEvent.change(champ, { target: { value: " tilleuls " } })
    fireEvent.submit(recherche)
    expect([...derniereAdresse().searchParams]).toEqual([
      ["q", "tilleuls"],
      ["sort", "ref"],
      ["f", "statut:eq:à traiter"],
    ])
    fireEvent.change(champ, { target: { value: "x".repeat(150) } })
    fireEvent.submit(recherche)
    expect(derniereAdresse().searchParams.get("q")).toHaveLength(100)
    expect(table()).toHaveAccessibleName("Suivi des prospects — 10 lignes · 1 ligne correspond")
  })
})

describe("TableauDuNoeud, column filters (AC6)", () => {
  const panneau = (colonne: string) => within(screen.getByRole("form", { name: `Filtrer sur ${colonne}` }))
  const ouvrir = (colonne: string) => fireEvent.click(screen.getByRole("button", { name: `Filtrer sur ${colonne}` }))

  it("should offer the operations of each type in the panel of each header, marked when a filter is set", () => {
    rendre({ parametres: { q: "tilleuls", sort: "ref", f: ["montant_estime:gte:10000", "statut:eq:à traiter"] } })
    expect(screen.getByRole("button", { name: "Filtrer sur Montant estime" })).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByRole("button", { name: "Filtrer sur Entreprise" })).toHaveAttribute("aria-pressed", "false")
    ouvrir("Entreprise")
    expect(panneau("Entreprise").getByLabelText("Contient")).toHaveAttribute("name", "contains")
    ouvrir("Statut")
    expect(libellesDesChoix(panneau("Statut").getByLabelText("Égal à"))).toEqual(["Peu importe", ...STATES])
    ouvrir("Actif")
    expect(libellesDesChoix(panneau("Actif").getByLabelText("Égal à"))).toEqual(["Peu importe", "Oui", "Non"])
    for (const [colonne, type] of [["Montant estime", "number"], ["Dernier contact", "date"], ["Relance le", "datetime-local"]]) {
      ouvrir(colonne)
      expect([panneau(colonne).getByLabelText("Au moins").getAttribute("type"), panneau(colonne).getByLabelText("Au plus").getAttribute("type")]).toEqual([type, type])
    }
    expect(panneau("Montant estime").getByLabelText("Au moins")).toHaveValue(10000)
    ouvrir("Email")
    expect(panneau("Email").getAllByRole("radio").map((radio) => radio.getAttribute("value"))).toEqual(["", "empty", "not_empty"])
    expect(screen.getByRole("link", { name: "Retirer les filtres" })).toHaveAttribute("href", `${ADRESSE}?q=tilleuls&sort=ref`)
  })

  // Les opérateurs de H95 (E11-S07, AC-b4) : `tests/unit/ui-tableau-adresse.test.ts` ; leur câblage, et true ou false pour un
  // booléen, ici.
  it("should apply a filter through the host keeping the other settings, remove it, and move the focus in and out of the panel", () => {
    rendre({ parametres: { q: "tilleuls", sort: "ref", f: ["montant_estime:gte:10000", "statut:eq:à traiter"] } })
    const bouton = screen.getByRole("button", { name: "Filtrer sur Montant estime" })
    fireEvent.click(bouton)
    const auMoins = panneau("Montant estime").getByLabelText("Au moins")
    expect(document.activeElement).toBe(auMoins)
    fireEvent.change(auMoins, { target: { value: "15000" } })
    fireEvent.click(panneau("Montant estime").getByRole("radio", { name: "Rempli" }))
    fireEvent.click(panneau("Montant estime").getByRole("button", { name: "Filtrer" }))
    expect([...derniereAdresse().searchParams]).toEqual([
      ["q", "tilleuls"],
      ["sort", "ref"],
      ["f", "statut:eq:à traiter"],
      ["f", "montant_estime:gte:15000"],
      ["f", "montant_estime:not_empty:"],
    ])
    expect(screen.queryByRole("form", { name: "Filtrer sur Montant estime" })).toBeNull()
    expect(document.activeElement).toBe(bouton)

    fireEvent.click(bouton)
    fireEvent.click(panneau("Montant estime").getByRole("button", { name: "Retirer le filtre de Montant estime" }))
    expect([...derniereAdresse().searchParams]).toEqual([
      ["q", "tilleuls"],
      ["sort", "ref"],
      ["f", "statut:eq:à traiter"],
    ])

    fireEvent.click(bouton)
    fireEvent.keyDown(panneau("Montant estime").getByLabelText("Au moins"), { key: "Escape" })
    expect(screen.queryByRole("form", { name: "Filtrer sur Montant estime" })).toBeNull()
    expect(document.activeElement).toBe(bouton)
    expect(naviguer).toHaveBeenCalledTimes(2)

    // Un booléen s'écrit true ou false dans l'adresse.
    ouvrir("Actif")
    choisirDansLaListe(panneau("Actif").getByLabelText("Égal à"), "Oui")
    fireEvent.click(panneau("Actif").getByRole("button", { name: "Filtrer" }))
    expect(derniereAdresse().searchParams.getAll("f")).toEqual(["montant_estime:gte:10000", "statut:eq:à traiter", "actif:eq:true"])
  })
})

describe("TableauDuNoeud, dates at their precision", () => {
  const panneau = (colonne: string) => within(screen.getByRole("form", { name: `Filtrer sur ${colonne}` }))
  const ouvrir = (colonne: string) => fireEvent.click(screen.getByRole("button", { name: `Filtrer sur ${colonne}` }))

  it("should show a month, a year and a day as such, in a date and in a datetime column, to the edges of the year", () => {
    const formes: [string, string][] = [["2026-09", "septembre 2026"], ["2026", "2026"], ["2026-01", "janvier 2026"], ["2026-12", "décembre 2026"], ["2026-01-01", "1 janvier 2026"]]
    rendre({ lignes: lignes(formes.map(([forme]) => ({ key: `F ${forme}.`, revision: 1, set: { ref: `F ${forme}.`, dernier_contact: forme, relance_le: forme } }))) })
    for (const [forme, lue] of formes) {
      expect([cellule(`F ${forme}.`, "dernier_contact").textContent, cellule(`F ${forme}.`, "relance_le").textContent?.replace("1er", "1")], forme).toEqual([lue, lue])
    }
  })

  it("should say in the foot the rows a bound cannot place, one sentence per column and bound, in the singular and the plural, and nothing without them", () => {
    const pied = () => screen.queryAllByText(/écartée/).map((phrase) => phrase.textContent)
    rendre()
    expect(pied()).toEqual([])
    cleanup()
    const left_out = [
      { column: "dernier_contact", bound: "2026-09-04", count: 1, keys: ["P-001"] },
      { column: "relance_le", bound: "2026-09-30T10:00:00+02:00", count: 12, keys: ["P-002"] },
    ]
    // Le pied reste quand le filtre vide la table.
    rendre({ lignes: { data: { rows: [], total: 0, count: 13, left_out } }, parametres: { f: "dernier_contact:lte:2026-09-04" } })
    expect(pied()).toEqual([
      "1 ligne écartée : sa date dans « Dernier contact » n'est pas assez précise pour être comparée à « 4 septembre 2026 ».",
      "12 lignes écartées : leur date dans « Relance le » n'est pas assez précise pour être comparée à « 30 septembre 2026 à 10:00 ».",
    ])
  })

  it("should show a bound of the address its field cannot hold, keep it when the other field is filled, and replace it by what is typed", () => {
    rendre({ parametres: { f: ["dernier_contact:gte:2026-09", "relance_le:lte:2026-09-24", "relance_le:gte:2026-09-01T10:00"] } })
    ouvrir("Dernier contact")
    const auMoins = panneau("Dernier contact").getByLabelText("Au moins")
    expect(auMoins).toHaveAttribute("type", "date")
    expect(auMoins).toHaveValue("")
    expect(auMoins).toHaveAccessibleDescription("Posé : septembre 2026. Laissez vide pour le garder.")
    fireEvent.change(panneau("Dernier contact").getByLabelText("Au plus"), { target: { value: "2026-10-15" } })
    fireEvent.click(panneau("Dernier contact").getByRole("button", { name: "Filtrer" }))
    expect(derniereAdresse().searchParams.getAll("f")).toEqual(["relance_le:lte:2026-09-24", "relance_le:gte:2026-09-01T10:00", "dernier_contact:gte:2026-09", "dernier_contact:lte:2026-10-15"])

    ouvrir("Dernier contact")
    fireEvent.change(panneau("Dernier contact").getByLabelText("Au moins"), { target: { value: "2026-09-10" } })
    fireEvent.click(panneau("Dernier contact").getByRole("button", { name: "Filtrer" }))
    expect(derniereAdresse().searchParams.getAll("f")).toContain("dernier_contact:gte:2026-09-10")
    expect(derniereAdresse().searchParams.getAll("f")).not.toContain("dernier_contact:gte:2026-09")

    ouvrir("Relance le")
    expect(panneau("Relance le").getByLabelText("Au plus")).toHaveAccessibleDescription("Posé : 24 septembre 2026. Laissez vide pour le garder.")
    expect(panneau("Relance le").getByLabelText("Au moins")).toHaveValue("2026-09-01T10:00")
    expect(panneau("Relance le").getByLabelText("Au moins")).not.toHaveAccessibleDescription()
  })

  it("should keep the panel open on a time that happens twice or does not exist, say it on its field with the focus, then apply the corrected time", () => {
    const deuxFois = (heure: string) => `${heure} existe deux fois le 25 octobre 2026 : choisissez une heure avant 02:00 ou à partir de 03:00.`
    const absente = (heure: string) => `${heure} n'existe pas le 29 mars 2026 : l'horloge passe de 02:00 à 03:00.`
    const cas: [string, string | null][] = [
      ["2026-10-25T01:59", null],
      ["2026-10-25T02:00", deuxFois("02:00")],
      ["2026-10-25T02:30", deuxFois("02:30")],
      ["2026-10-25T02:59", deuxFois("02:59")],
      ["2026-10-25T03:00", null],
      ["2026-03-29T01:59", null],
      ["2026-03-29T02:00", absente("02:00")],
      ["2026-03-29T02:30", absente("02:30")],
      ["2026-03-29T02:59", absente("02:59")],
      ["2026-03-29T03:00", null],
    ]
    for (const [saisie, erreur] of cas) {
      naviguer.mockReset()
      rendre({ parametres: { f: ["relance_le:gte:2026-09", "montant_estime:gte:5"] } })
      ouvrir("Relance le")
      const auPlus = panneau("Relance le").getByLabelText("Au plus")
      fireEvent.change(auPlus, { target: { value: saisie } })
      fireEvent.click(panneau("Relance le").getByRole("button", { name: "Filtrer" }))
      if (erreur !== null) {
        expect(naviguer, saisie).not.toHaveBeenCalled()
        expect(auPlus, saisie).toBeInvalid()
        expect(auPlus, saisie).toHaveAccessibleDescription(erreur)
        expect(auPlus, saisie).toHaveValue(saisie)
        expect(document.activeElement, saisie).toBe(auPlus)
        expect(panneau("Relance le").getByLabelText("Au moins"), saisie).not.toBeInvalid()
        fireEvent.change(auPlus, { target: { value: "2026-10-25T03:00" } })
        fireEvent.click(panneau("Relance le").getByRole("button", { name: "Filtrer" }))
      }
      // La borne d'un mois déjà posée reste, celle d'une autre colonne aussi.
      expect(derniereAdresse().searchParams.getAll("f"), saisie).toEqual(["montant_estime:gte:5", "relance_le:gte:2026-09", `relance_le:lte:${erreur === null ? saisie : "2026-10-25T03:00"}`])
      expect(screen.queryByRole("form", { name: "Filtrer sur Relance le" }), saisie).toBeNull()
      cleanup()
    }
  })

  it("should forget the error of a time given up when the panel opens again", () => {
    rendre()
    ouvrir("Relance le")
    fireEvent.change(panneau("Relance le").getByLabelText("Au moins"), { target: { value: "2026-10-25T02:30" } })
    fireEvent.click(panneau("Relance le").getByRole("button", { name: "Filtrer" }))
    expect(panneau("Relance le").getByLabelText("Au moins")).toBeInvalid()
    ouvrir("Relance le")
    expect(screen.queryByRole("form", { name: "Filtrer sur Relance le" })).toBeNull()
    ouvrir("Relance le")
    expect(panneau("Relance le").getByLabelText("Au moins")).not.toBeInvalid()
  })

  it("should say that a time of the address that happens twice or does not exist is ignored", () => {
    for (const heure of ["2026-10-25T02:30", "2026-03-29T02:30"]) {
      rendre({ parametres: { f: `relance_le:gte:${heure}` } })
      expect(screen.getByText("Un réglage de l'adresse n'a pas été compris : il est ignoré."), heure).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Filtrer sur Relance le" }), heure).toHaveAttribute("aria-pressed", "false")
      cleanup()
    }
  })
})

describe("TableauDuNoeud, focus after a gesture (AC-x3)", () => {
  it("should give the focus back to the search field its search remounts, and to the island when a filter empties the table", () => {
    const ecran = (parametres: Record<string, string>, lu: { data: TableGridRows }) => (
      <ContexteDeLHote.Provider value={{ Lien: LienDeTest, chemin: ADRESSE, naviguer }}>
        <TableauDuNoeud chemin={CHEMIN} titre="Suivi des prospects" entete={ENTETE} lignes={lu} resume={RESUME} reglages={reglagesDepuisLAdresse(parametres, ENTETE)} niveau={1} Lien={LienDeTest} hrefDuTableau={hrefDuTableau} adresse={ADRESSE} />
      </ContexteDeLHote.Provider>
    )
    const vue = render(ecran({}, lignes([P001, P002, P003])))
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "tilleuls" } })
    fireEvent.submit(screen.getByRole("search"))
    // L'hôte relit la page à l'adresse de la recherche : le champ, remonté par sa clé, reprend le focus.
    vue.rerender(ecran({ q: "tilleuls" }, lignes([P001], 1, 3)))
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Chercher dans 3 lignes" }))

    const bouton = screen.getByRole("button", { name: "Filtrer sur Statut" })
    fireEvent.click(bouton)
    choisirDansLaListe(within(screen.getByRole("form", { name: "Filtrer sur Statut" })).getByLabelText("Égal à"), "écarté")
    fireEvent.click(within(screen.getByRole("form", { name: "Filtrer sur Statut" })).getByRole("button", { name: "Filtrer" }))
    expect(document.activeElement).toBe(bouton)
    // Le filtre ne garde aucune ligne : la table et son bouton partent, le focus va à l'îlot du tableau.
    vue.rerender(ecran({ q: "tilleuls", f: "statut:eq:écarté" }, lignes([], 0, 3)))
    expect(screen.queryByRole("table")).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Suivi des prospects" }))
  })

  it("should leave the focus alone on a later reading when the gesture opened a panel without navigating", () => {
    const ecran = () => (
      <ContexteDeLHote.Provider value={{ Lien: LienDeTest, chemin: ADRESSE, naviguer }}>
        <TableauDuNoeud chemin={CHEMIN} titre="Suivi des prospects" entete={ENTETE} lignes={lignes([P001, P002, P003])} resume={RESUME} reglages={reglagesDepuisLAdresse({}, ENTETE)} niveau={1} Lien={LienDeTest} hrefDuTableau={hrefDuTableau} adresse={ADRESSE} />
      </ContexteDeLHote.Provider>
    )
    const vue = render(ecran())
    const bouton = screen.getByRole("button", { name: "Filtrer sur Statut" })
    fireEvent.click(bouton)
    fireEvent.keyDown(within(screen.getByRole("form", { name: "Filtrer sur Statut" })).getByLabelText("Égal à"), { key: "Escape" })
    bouton.blur()
    // Une relecture venue d'ailleurs (une décision de revue) : aucun geste de la grille ne l'a demandée.
    vue.rerender(ecran())
    expect(naviguer).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
  })
})

describe("TableauDuNoeud, load more (AC7)", () => {
  it("should show 20 rows of 57 with « Charger plus » to n=40, « Affinez… » instead at 200, and neither once every row is shown", () => {
    const ligne = (rang: number): TableRowRead => ({ key: `P-${rang}`, revision: 1, set: { ref: `P-${rang}` } })
    const vingt = Array.from({ length: 20 }, (_, rang) => ligne(rang))
    rendre({ lignes: lignes(vingt, 57) })
    expect(screen.getByText("20 lignes affichées sur 57")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Charger plus" })).toHaveAttribute("href", `${ADRESSE}?n=40`)
    cleanup()
    rendre({ lignes: lignes(vingt, 250), parametres: { n: "200" } })
    expect(screen.queryByRole("link", { name: "Charger plus" })).toBeNull()
    expect(screen.getByText("Affinez la recherche ou les filtres pour voir les autres lignes.")).toBeInTheDocument()
    // La fin : toutes les lignes qui répondent sont affichées, à 20 comme à 200.
    for (const [rangees, n] of [[[P001, P002, P003], "20"], [Array.from({ length: 200 }, (_, rang) => ligne(rang)), "200"]] as const) {
      cleanup()
      rendre({ lignes: lignes([...rangees]), parametres: { n } })
      expect(screen.getByText(`${rangees.length} lignes affichées sur ${rangees.length}`)).toBeInTheDocument()
      expect(screen.queryByRole("link", { name: "Charger plus" })).toBeNull()
      expect(screen.queryByText(/^Affinez/)).toBeNull()
    }
  })
})

describe("TableauDuNoeud, summary (AC8)", () => {
  it("should count each declared state and sum each number column named by its label, and say a failed summary without breaking the grid", () => {
    rendre()
    const parEtat = RESUME.data.states?.map((etat) => `${etat.state} ${etat.count}`).join(" · ")
    expect(screen.getByText(`Par Statut : ${parEtat}`)).toHaveTextContent("Par Statut : à traiter 7 · en cours 0 · à revoir 3 · qualifié 0 · écarté 0")
    expect(screen.getByText(/^Montant estime : total/)).toHaveTextContent("Montant estime : total 21 000")
    cleanup()
    rendre({ resume: { error: "Une erreur est survenue. Réessayez." }, parametres: { sort: "ref" } })
    // Le seul échec de lecture du paquet (M49, HN-M37b-3) : la phrase du résumé en titre, le message dessous.
    expect(screen.getByRole("alert")).toHaveTextContent("Le résumé n'a pas pu être calculé.Une erreur est survenue. Réessayez.")
    expect(screen.getByRole("alert")).toHaveClass("oto-alert")
    expect(within(screen.getByRole("alert")).getByRole("link", { name: "Réessayer" })).toHaveAttribute("href", `${ADRESSE}?sort=ref`)
    expect(table()).toBeInTheDocument()
  })
})

describe("TableauDuNoeud, rows set aside by the queue", () => {
  const P004: TableRowRead = { key: "P-004", revision: 5, set: { ref: "P-004", statut: "à traiter" }, unwritten_claims: 4, set_aside: "4 claim(s) without a write (limit 3)" }
  const P005: TableRowRead = { ...P002, key: "P-005", set: { ref: "P-005", statut: "en cours" }, unwritten_claims: 3 }
  const resume = (set_aside_count: number | null) => ({ data: { ...RESUME.data, set_aside_count } })
  const compte = () => screen.queryByRole("link", { name: /^Mises de côté/ })

  it("should say in the key cell how many times the row was served, in place of a lease, and nothing for a row still held", () => {
    rendre({ lignes: lignes([P003, P004, P005]), resume: resume(1) })
    expect(cellule("P-004", "ref")).toHaveTextContent(/^P-004mise de côté · prise 4 fois sans rien y écrire$/)
    expect(cellule("P-004", "entreprise")).toHaveTextContent(/^—$/)
    expect(cellule("P-005", "ref")).toHaveTextContent(/^P-005en cours · claude-claire jusqu'à 14:05$/)
    expect(cellule("P-003", "ref")).toHaveTextContent(/^P-003$/)
    // Rien ne remet une ligne en file depuis l'écran.
    expect(screen.queryByRole("button", { name: /file|remettre|côté/i })).toBeNull()
  })

  it("should count them in the foot with a link that filters on them, then shows every row, keeping the other settings", () => {
    const parametres = { q: "tilleuls", sort: "-ref", f: "statut:eq:à traiter" }
    const autres = "q=tilleuls&sort=-ref&f=statut%3Aeq%3A%C3%A0+traiter"
    rendre({ resume: resume(2), parametres: { ...parametres, n: "40" } })
    expect(compte()).toHaveAccessibleName("Mises de côté : 2")
    expect(compte()).not.toHaveAttribute("data-selected")
    expect(compte()).toHaveAttribute("href", `${ADRESSE}?${autres}&set_aside=1`)
    cleanup()

    rendre({ resume: resume(2), lignes: lignes([P004], 30, 40), parametres: { ...parametres, set_aside: "1" } })
    expect(compte()).toHaveAccessibleName("Mises de côté : 2 (filtre actif)")
    expect(compte()).toHaveAttribute("data-selected")
    expect(compte()).toHaveAttribute("href", `${ADRESSE}?${autres}`)
    expect(screen.getByRole("link", { name: "Charger plus" })).toHaveAttribute("href", `${ADRESSE}?${autres}&set_aside=1&n=40`)
    fireEvent.click(screen.getByRole("button", { name: "Trier sur Entreprise" }))
    expect(derniereAdresse().searchParams.get("set_aside")).toBe("1")
  })

  it("should show no count at zero or without a queue, and still offer to remove the filter", () => {
    for (const nombre of [0, null]) {
      rendre({ resume: resume(nombre) })
      expect(screen.queryByText(/Mises de côté/)).toBeNull()
      cleanup()
    }
    rendre({ resume: resume(0), lignes: lignes([], 0, 10), parametres: { sort: "ref", set_aside: "1" } })
    expect(screen.getAllByRole("link", { name: "Retirer les filtres" }).map((lien) => lien.getAttribute("href"))).toEqual([`${ADRESSE}?sort=ref`, `${ADRESSE}?sort=ref`])
  })
})

describe("TableauDuNoeud, column labels (#225)", () => {
  it("should show the declared label of a column wherever the column appears, and its name in sentence case without one", () => {
    const libelles: Record<string, string> = { montant_estime: "Montant estimé", statut: "État" }
    const entete: TableHeader = { ...ENTETE, columns: ENTETE.columns.map((colonne) => (libelles[colonne.name] ? { ...colonne, label: libelles[colonne.name] } : colonne)) }
    rendre({ entete, reglages: reglagesDepuisLAdresse({}, entete) })
    expect(within(table()).getAllByRole("columnheader").map((th) => th.querySelector(".oto-th-sort")?.firstChild?.textContent)).toEqual([
      "Ref",
      "Entreprise",
      "Email",
      "Site",
      "Montant estimé",
      "Dernier contact",
      "Relance le",
      "Actif",
      "État",
    ])
    expect(screen.getByRole("button", { name: "Filtrer sur Montant estimé" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Filtrer sur Entreprise" })).toBeInTheDocument()
    expect(within(cellule("P-001", "montant_estime")).getByRole("button", { name: "Provenance de « Montant estimé »" })).toBeInTheDocument()
    expect(screen.getByText(/^Montant estimé : total/)).toHaveTextContent("Montant estimé : total 21 000")
    expect(screen.getByText(/^Par État :/)).toBeInTheDocument()
  })
})

describe("TableauDuNoeud, four states (AC9)", () => {
  it("should show the loading rows, a failed read with « Réessayer » and the toolbar, an empty table, and no match with the gesture that clears it", () => {
    render(<EcranDeTableauChargement />)
    const chargement = screen.getByRole("status")
    expect([chargement.getAttribute("aria-busy"), chargement.textContent, chargement.querySelectorAll(".oto-skeleton[data-shape='row']").length]).toEqual(["true", "Chargement des lignes…", 8])
    cleanup()
    rendre({ lignes: { error: "Une erreur est survenue. Réessayez." }, parametres: { sort: "ref", q: "tilleuls" } })
    expect(screen.getByRole("alert")).toHaveTextContent("Chargement impossibleUne erreur est survenue. Réessayez.")
    expect(within(screen.getByRole("alert")).getByRole("link", { name: "Réessayer" })).toHaveAttribute("href", `${ADRESSE}?q=tilleuls&sort=ref`)
    expect(screen.getByRole("searchbox", { name: "Chercher dans le tableau" })).toHaveValue("tilleuls")
    cleanup()
    // Le vide dit qui écrira les lignes (E11-S05, AC-h1) : l'assistant le plus récent, sinon « votre assistant ».
    rendre({ lignes: lignes([], 0, 0) })
    expect(screen.getByText("Ce tableau est vide")).toBeInTheDocument()
    expect(screen.getByText("C'est votre assistant IA qui pourra créer et modifier ses lignes.")).toBeInTheDocument()
    expect(screen.queryByRole("table")).toBeNull()
    cleanup()
    rendre({ lignes: lignes([], 0, 0), assistant: "Claude" })
    expect(screen.getByText("C'est Claude qui pourra créer et modifier ses lignes.")).toBeInTheDocument()
    cleanup()
    rendre({ lignes: lignes([], 0, 10), parametres: { f: "statut:eq:écarté" } })
    expect(screen.getByText("Aucune ligne pour cette recherche")).toBeInTheDocument()
    expect(screen.getAllByRole("link", { name: "Retirer les filtres" }).map((lien) => lien.getAttribute("href"))).toEqual([ADRESSE, ADRESSE])
    cleanup()
    rendre({ lignes: lignes([], 0, 10), parametres: { q: "tilleuls", f: "statut:eq:écarté", sort: "ref" } })
    expect(screen.getByRole("link", { name: "Retirer la recherche et les filtres" })).toHaveAttribute("href", `${ADRESSE}?sort=ref`)
  })
})
