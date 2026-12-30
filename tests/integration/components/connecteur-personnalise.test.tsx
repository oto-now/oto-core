import type { AnchorHTMLAttributes } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { ConnectorAccountForm, OrgConnector, PrivateConnectorChanges, PrivateConnectorDraft, PrivateConnectorSheet, PrivateConnectorSummary, PrivateConnectorWritten } from "@otomata_tech/oto_platform/schemas"
import { ContexteDeLHote, ContexteDeRafraichissement, EcranConnecteurs, type DonneesDesConnecteurs } from "@otomata_tech/oto_platform/ui"
import { proposalOf } from "../../../packages/plateforme/server/private-connectors/proposal"
import { simulerLesDialogues } from "../../helpers/dialogue"
import { choisirDansLaListe } from "../../helpers/liste-de-choix"
import { ordersDocument } from "../../helpers/openapi-document"

// « Connecteur personnalisé » (`connecteurs-prives.md` § Création à l'écran), au rendu : le parcours de l'équipe plateforme
// dans « Ajouter un connecteur », puis la fiche d'un connecteur existant. La proposition vient du vrai convertisseur ;
// `fetch` est simulé pour les portes, que `api-private-connectors.test.ts` éprouve.

const ICI = "/admin/connectors"
const LEA = "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c01"
const CLE = "custom_0a1b2c3d"
const ADRESSE = "https://orders.exemple.test/openapi.json"

const LU: PrivateConnectorSummary = { key: CLE, namespace: "custom_orders", label: "Orders", version: 2, savedAt: "2026-12-29T10:00:00.000Z", removedAt: null, functions: 2 }
const HOTE = [{ role: null, host: "orders.exemple.test" }]
const CHANGES: PrivateConnectorChanges = { added: ["custom_orders.get_order", "custom_orders.create_order"], removed: [], changed: [], connector: [], functions: 2, reads: 1, mode: "key", hosts: HOTE, origin: null, tokenAddress: null, application: null }
const ENREGISTRE: PrivateConnectorWritten = { kind: "saved", connector: { ...LU, version: 1 }, mode: "key", hosts: HOTE, redirectUri: null }
const FICHE: PrivateConnectorSheet = {
  ...LU,
  baseUrl: "https://orders.exemple.test/api",
  servedFunctions: [
    { name: "custom_orders.get_order", description: "Shows an order.", class: "read", method: "GET", path: "/orders/{id}" },
    { name: "custom_orders.create_order", description: "Creates an order.", class: "write", method: "POST", path: "/orders" },
  ],
  versions: [
    { version: 2, savedAt: "2026-12-29T10:00:00.000Z", restoredFrom: null, purgedAt: null },
    { version: 1, savedAt: "2026-12-28T10:00:00.000Z", restoredFrom: null, purgedAt: null },
  ],
}
const OUTIL: OrgConnector = { connector: CLE, label: "Orders", closedBy: null, accountModes: ["reel"], state: "active", activatedAt: null, activatedBy: null, functions: [{ name: "custom_orders.get_order", class: "read" }] }
const FORMULAIRE: ConnectorAccountForm = { connector: CLE, label: "Orders", ownerKinds: ["org", "team", "user"], probe: { available: false, balance: false }, fields: [{ name: "token", label: "Clé d'API", secret: true }], settings: [] }

const DONNEES: DonneesDesConnecteurs = {
  accounts: [],
  connectors: [],
  formulaires: [],
  partages: {},
  sujets: { equipes: [], personnes: [{ id: LEA, nom: "Léa Bernard" }] },
  proprietaires: { user: true, org: true, teams: [] },
  administration: { impacts: {} },
}

const fetchMock = vi.fn<typeof fetch>()
const rafraichir = vi.fn()

function Lien({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return <a {...props}>{children}</a>
}

const ecran = (donnees: Partial<DonneesDesConnecteurs>) => (
  <ContexteDeLHote.Provider value={{ Lien, chemin: ICI, naviguer: vi.fn() }}>
    <ContexteDeRafraichissement.Provider value={rafraichir}>
      <EcranConnecteurs resultat={{ data: { ...DONNEES, ...donnees } }} moi={LEA} vue={{ filtre: "all", q: "", compte: null }} Lien={Lien} ici={ICI} consentement={undefined} />
    </ContexteDeRafraichissement.Provider>
  </ContexteDeLHote.Provider>
)

const reponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
/** La prochaine réponse d'une porte. */
const repondre = (data: unknown) => fetchMock.mockResolvedValueOnce(reponse(200, { data }))
const refuser = (status: number, error: { code: string; message: string; details?: unknown }) => fetchMock.mockResolvedValueOnce(reponse(status, { error }))
const envois = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), methode: init?.method, corps: init?.body === undefined ? undefined : JSON.parse(String(init.body)) }))
const brouillonEnvoye = (): PrivateConnectorDraft => envois().at(-1)?.corps.draft

const cliquer = (nom: string | RegExp) => fireEvent.click(screen.getByRole("button", { name: nom }))
/** Un bouton du pied de la fenêtre, où il se porte après le rendu de l'étape. */
const presser = async (nom: string) => fireEvent.click(await screen.findByRole("button", { name: nom }))
const saisir = (nom: string | RegExp, valeur: string) => fireEvent.change(screen.getByLabelText(nom), { target: { value: valeur } })
const caseDe = (nom: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name: nom })
const carteDe = (nom: RegExp) => {
  const carte = caseDe(nom).closest("li")
  if (!carte) throw new Error("carte introuvable")
  return within(carte)
}

function ouvrirLaCreation(donnees: Partial<DonneesDesConnecteurs> = {}) {
  const rendu = render(ecran({ personnalises: [], ...donnees }))
  cliquer("Ajouter un connecteur")
  cliquer(/^Connecteur personnalisé/)
  return rendu
}

/** Jusqu'au choix des fonctions, par l'adresse du document. */
async function lireLeDocument(donnees?: Partial<DonneesDesConnecteurs>) {
  const rendu = ouvrirLaCreation(donnees)
  repondre({ proposal: proposalOf(ordersDocument(), null) })
  saisir(/Adresse de la description/, ADRESSE)
  await presser("Lire la description")
  await screen.findByRole("heading", { name: "Orders : choisir les fonctions" })
  return rendu
}

beforeAll(simulerLesDialogues)
beforeEach(() => {
  fetchMock.mockReset()
  rafraichir.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("The custom connector, created on the screen", () => {
  it.each([{ personnalises: null }, {}])("should not offer it to an administrator outside the platform team (%o)", (donnees) => {
    render(ecran({ connectors: [OUTIL], formulaires: [FORMULAIRE], ...donnees }))
    expect(screen.queryByRole("region", { name: "Connecteurs personnalisés" })).toBeNull()
    cliquer("Ajouter un connecteur")
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: /^Orders/ })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Connecteur personnalisé/ })).toBeNull()
  })

  it("should check the reads and leave the writes unchecked, say what is left out and why, then send only what is checked, as edited", async () => {
    await lireLeDocument()
    expect(envois()).toEqual([{ url: "/api/platform/admin/private-connectors/proposal", methode: "POST", corps: { url: ADRESSE } }])
    expect([/list_orders/, /get_order/, /create_order/, /delete_order/].map((nom) => caseDe(nom).checked)).toEqual([true, true, false, false])
    expect(carteDe(/list_orders/).getAllByText("Lit").length).toBeGreaterThan(0)
    expect(carteDe(/create_order/).getAllByText("Écrit").length).toBeGreaterThan(0)
    expect(screen.getByText("Une opération du document n'est pas proposée")).toBeInTheDocument()
    expect(screen.getByText("Elle envoie un fichier ou un formulaire, pas du JSON.")).toBeInTheDocument()

    fireEvent.click(caseDe(/list_orders/))
    fireEvent.click(caseDe(/create_order/))
    const carte = carteDe(/create_order/)
    fireEvent.change(carte.getByLabelText(/^Description/), { target: { value: "Creates one order for a customer." } })
    choisirDansLaListe(carte.getByRole("combobox", { name: /Ce qu'elle fait/ }), "Écrit, avec votre accord")
    saisir("Nom affiché", "Commandes")
    repondre({ verdict: { problems: [], changes: CHANGES } })
    await presser("Contrôler")
    await screen.findByRole("heading", { name: "Commandes : tout est en ordre" })

    const envoi = envois().at(-1)
    expect(envoi).toMatchObject({ url: "/api/platform/admin/private-connectors/check", methode: "POST", corps: { base: null, draft: { label: "Commandes" } } })
    const fonctions = brouillonEnvoye().functions
    expect(fonctions).toHaveLength(2)
    expect(fonctions.map(({ name }) => String(name))).toEqual([expect.stringMatching(/create_order$/), expect.stringMatching(/get_order$/)])
    expect(fonctions[0]).toMatchObject({ description: "Creates one order for a customer.", class: "sensitive" })
  })

  it("should go from the document to the key of the connector: the summary, the save of the same draft, then the existing sheet of the tool", async () => {
    const { rerender } = await lireLeDocument()
    repondre({ verdict: { problems: [], changes: CHANGES } })
    await presser("Contrôler")
    await screen.findByRole("heading", { name: "Orders : tout est en ordre" })
    expect(screen.getByRole("dialog")).toHaveTextContent("2 fonctions en tout, dont 1 qui écrit.")
    expect(screen.getByText("custom_orders.get_order")).toBeInTheDocument()
    expect(screen.getByText("orders.exemple.test")).toBeInTheDocument()
    const controle = brouillonEnvoye()

    repondre({ written: ENREGISTRE })
    await presser("Enregistrer")
    await screen.findByText("Version 1 enregistrée et servie.")
    expect(envois().at(-1)).toEqual({ url: "/api/platform/admin/private-connectors/save", methode: "POST", corps: { draft: controle, base: null } })
    expect(rafraichir).toHaveBeenCalled()
    // La page relue apporte l'outil : « Se connecter » mène à sa fiche, celle de tout connecteur.
    rerender(ecran({ personnalises: [LU], connectors: [OUTIL], formulaires: [FORMULAIRE] }))
    await presser("Se connecter")
    expect(screen.getByLabelText(/Clé d'API/)).toBeInTheDocument()
  })

  it("should give the return address of an OAuth connector and lead to the island where its application is registered", async () => {
    const { rerender } = await lireLeDocument()
    repondre({ verdict: { problems: [], changes: { ...CHANGES, mode: "consent" } } })
    await presser("Contrôler")
    await screen.findByRole("heading", { name: "Orders : tout est en ordre" })
    const retour = "https://demo.example.test/api/platform/connector-consent/callback"
    repondre({ written: { ...ENREGISTRE, mode: "consent", hosts: [{ role: "token", host: "id.exemple.test" }], redirectUri: retour } })
    await presser("Enregistrer")
    await screen.findByText("id.exemple.test reçoit le secret de l'application")
    expect(screen.getByText(retour)).toBeInTheDocument()
    rerender(
      ecran({
        personnalises: [LU],
        connectors: [OUTIL],
        formulaires: [{ ...FORMULAIRE, consent: true, fields: [], application: "missing" }],
        applications: [{ connector: CLE, label: "Orders", state: "missing", clientId: null, updatedAt: null, sentTo: "id.exemple.test", otherAddresses: [], boundTo: "liaison", redirectUri: retour }],
      })
    )
    await presser("Enregistrer l'application OAuth")
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getByRole("heading", { name: "Application OAuth de Orders" })).toHaveFocus()
  })

  it("should show every problem at its place, in French, on the function it is about even when others are unchecked before it", async () => {
    await lireLeDocument()
    fireEvent.click(caseDe(/list_orders/))
    repondre({
      verdict: {
        problems: [
          { code: "custom_api_example_invalid", path: "functions.0.examples.0", message: "the example does not match" },
          { code: "private_connector_address_internal", path: "connector.base_url", message: "internal" },
          { code: "un_code_inconnu", path: "connector.x", message: "unknown" },
        ],
        changes: null,
      },
    })
    await presser("Contrôler")
    await screen.findByText("3 points à corriger avant d'enregistrer.")
    expect(screen.getByRole("heading", { name: "Orders : choisir les fonctions" })).toHaveFocus()
    expect(carteDe(/get_order/).getAllByText(/L'exemple ne correspond pas/).length).toBeGreaterThan(0)
    expect(carteDe(/list_orders/).queryByText(/L'exemple ne correspond pas/)).toBeNull()
    expect(screen.getByLabelText(/^Adresse de l'outil/)).toHaveAccessibleDescription(/ne mène pas à un serveur public/)
    expect(screen.getByText("Cette partie ne suit pas le format des connecteurs.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull()
  })

  it("should send nothing without a function, nor with an example it cannot read, and say which", async () => {
    await lireLeDocument()
    fireEvent.change(carteDe(/get_order/).getByLabelText(/^Exemple d'appel/), { target: { value: "{ id: " } })
    await presser("Contrôler")
    expect(carteDe(/get_order/).getAllByText("L'exemple n'est pas un objet JSON lisible.").length).toBeGreaterThan(0)
    cliquer("Tout décocher : Lectures")
    await presser("Contrôler")
    expect(screen.getByText("Cochez au moins une fonction.")).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("should come back to the choice with the problems when the save judges the draft again and refuses it, and keep the draft on a conflict", async () => {
    await lireLeDocument()
    repondre({ verdict: { problems: [], changes: CHANGES } })
    await presser("Contrôler")
    await screen.findByRole("heading", { name: "Orders : tout est en ordre" })
    refuser(409, { code: "conflict", message: "already served" })
    await presser("Enregistrer")
    await screen.findByText(/Un connecteur personnalisé porte déjà ce nom technique/)
    repondre({ written: { kind: "refused", problems: [{ code: "private_connector_namespace_taken", path: "connector.name", message: "taken" }] } })
    await presser("Enregistrer")
    await screen.findByText("1 point à corriger avant d'enregistrer.")
    expect(screen.getByLabelText(/^Nom technique/)).toHaveAccessibleDescription(/déjà pris/)
  })

  it("should read a file or a pasted text in place of the address, and say in French why a document is refused", async () => {
    ouvrirLaCreation()
    await presser("Lire la description")
    expect(screen.getByText("Donnez l'adresse du document, ou choisissez son fichier.")).toBeInTheDocument()
    saisir("Texte du document (JSON)", "openapi: 3.0.3")
    refuser(400, { code: "invalid_arguments", message: "not JSON", details: { reason: "document_not_json" } })
    await presser("Lire la description")
    await screen.findByText(/Un document YAML se convertit d'abord en JSON/)
    expect(envois()[0].corps).toEqual({ text: "openapi: 3.0.3" })

    cliquer("Ne pas l'utiliser")
    const texte = JSON.stringify(ordersDocument())
    // jsdom n'a pas `File.text()`, que tout navigateur visé a.
    const fichier = Object.assign(new File([texte], "orders.json", { type: "application/json" }), { text: async () => texte })
    fireEvent.change(screen.getByLabelText(/Choisir le fichier/), { target: { files: [fichier] } })
    await screen.findByText("Document retenu : orders.json")
    repondre({ proposal: proposalOf(ordersDocument(), null) })
    await presser("Lire la description")
    await screen.findByRole("heading", { name: "Orders : choisir les fonctions" })
    expect(envois()[1].corps).toEqual({ text: texte })
  })

  it("should render the texts of the document as text, never as markup nor as a link", async () => {
    const document = ordersDocument()
    document.paths["/orders"].get.summary = "<img src=x> [Lists](https://autre.exemple.test) the orders."
    ouvrirLaCreation()
    repondre({ proposal: proposalOf(document, null) })
    saisir(/Adresse de la description/, ADRESSE)
    await presser("Lire la description")
    await screen.findByRole("heading", { name: "Orders : choisir les fonctions" })
    const fenetre = screen.getByRole("dialog")
    expect(fenetre).toHaveTextContent("<img src=x>")
    expect(fenetre.querySelector("img")).toBeNull()
    expect(within(fenetre).queryByRole("link")).toBeNull()
  })

  it("should point to the assistant when there is no document", () => {
    ouvrirLaCreation()
    expect(screen.getByText(/Demandez à votre assistant de créer le connecteur/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Copier la demande à votre assistant" })).toBeInTheDocument()
  })
})

describe("An existing custom connector", () => {
  async function ouvrirLaFiche() {
    render(ecran({ personnalises: [LU], connectors: [OUTIL], formulaires: [FORMULAIRE] }))
    repondre({ connector: FICHE })
    cliquer("Gérer Orders")
    return within(await screen.findByRole("dialog", { name: "Orders" }))
  }

  it("should show its functions and its versions, the served one first, and offer no removal", async () => {
    const fiche = await ouvrirLaFiche()
    expect(envois()[0]).toMatchObject({ url: "/api/platform/admin/private-connectors/custom_orders", methode: "GET" })
    expect(fiche.getByText("custom_orders.create_order")).toBeInTheDocument()
    expect(fiche.getByText(/^Version 2, servie/)).toBeInTheDocument()
    expect(fiche.queryByRole("button", { name: "Revenir à la version 2" })).toBeNull()
    expect(fiche.queryByRole("button", { name: /retirer|supprimer/i })).toBeNull()
  })

  it("should restore a version after its summary and the agreement, from the version on the screen", async () => {
    const fiche = await ouvrirLaFiche()
    repondre({ verdict: { problems: [], changes: { ...CHANGES, added: [], removed: ["custom_orders.create_order"], functions: 1, origin: { from: HOTE, to: [{ role: null, host: "v1.exemple.test" }], accounts: 2, modeChanged: false } } } })
    await presser("Revenir à la version 1")
    await fiche.findByText("Revenir à la version 1 ?")
    expect(fiche.getByText(/2 comptes ne serviront plus tant qu'ils ne seront pas reconnectés/)).toBeInTheDocument()
    expect(envois().at(-1)).toMatchObject({ url: "/api/platform/admin/private-connectors/custom_orders/restore-check", corps: { version: 1, base: 2 } })

    refuser(409, { code: "conflict", message: "another version" })
    await presser("Revenir à la version 1")
    await fiche.findByText(/Ce connecteur a changé entre-temps/)
    repondre({ written: { ...ENREGISTRE, connector: { ...LU, version: 3 } } })
    await presser("Revenir à la version 1")
    await screen.findByText("Version 3 enregistrée et servie.")
    expect(envois().at(-1)).toMatchObject({ url: "/api/platform/admin/private-connectors/custom_orders/restore", methode: "POST", corps: { version: 1, base: 2 } })
    expect(rafraichir).toHaveBeenCalled()
  })

  it("should import a new version for the same connector: its namespace is sent and cannot be changed", async () => {
    await ouvrirLaFiche()
    await presser("Importer une nouvelle version")
    const proposition = proposalOf(ordersDocument(), null)
    repondre({ proposal: { ...proposition, base: 2, draft: { ...proposition.draft, namespace: "custom_orders" } } })
    saisir(/Adresse de la description/, ADRESSE)
    await presser("Lire la description")
    await screen.findByRole("heading", { name: "Orders : choisir les fonctions" })
    expect(envois().at(-1)?.corps).toEqual({ url: ADRESSE, namespace: "custom_orders" })
    expect(screen.getByLabelText(/^Nom technique/)).toHaveAttribute("readonly")
    repondre({ verdict: { problems: [], changes: { ...CHANGES, added: [] } } })
    await presser("Contrôler")
    await waitFor(() => expect(envois().at(-1)?.corps.base).toBe(2))
  })
})
