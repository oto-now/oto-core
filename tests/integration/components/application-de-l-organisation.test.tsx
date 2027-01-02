import type { AnchorHTMLAttributes } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { ConnectorAccountForm, OrgConnector, OrgOauthApplication } from "@otomata_tech/oto_platform/schemas"
import { ContexteDeLHote, ContexteDeRafraichissement, EcranConnecteurs, type DonneesDesConnecteurs } from "@otomata_tech/oto_platform/ui"
import { ConnexionParConsentement } from "../../../packages/plateforme/ui/admin/connecteurs/connexion-par-consentement"
import { simulerLesDialogues } from "../../helpers/dialogue"

// L'application OAuth de l'organisation chez un tiers, à l'écran Connecteurs : ce que lit un administrateur, la saisie avec
// l'adresse de connexion, les refus, et à qui un membre s'adresse quand elle manque. `fetch` simulé pour l'API.

const ICI = "/admin/connectors"
const RETOUR = "https://acme.example.test/api/platform/connector-consent/callback"
const FORMULAIRE: ConnectorAccountForm = { connector: "crm", label: "CRM", consent: true, ownerKinds: ["user"], probe: { available: true, balance: false }, fields: [], settings: [] }

const ABSENTE: OrgOauthApplication = {
  provider: "tiers",
  label: "Tiers",
  connectors: ["crm"],
  state: "missing",
  clientId: null,
  updatedAt: null,
  sentTo: [],
  accessTo: [],
  boundTo: "liaison-1",
  login: { label: "Adresse de connexion", host: ".*", choices: null, address: null, organization: null },
  redirectUri: RETOUR,
}
const POSEE: OrgOauthApplication = { ...ABSENTE, state: "ready", clientId: "client-1", updatedAt: "2026-12-22T10:00:00.000Z", sentTo: ["acme.tiers.example"], login: { label: "Adresse de connexion", host: ".*", choices: null, address: "https://acme.tiers.example", organization: null } }

const DONNEES: DonneesDesConnecteurs = {
  accounts: [],
  connectors: [],
  formulaires: [FORMULAIRE],
  partages: {},
  sujets: { equipes: [], personnes: [] },
  proprietaires: { user: true, org: false, teams: [] },
}

const fetchMock = vi.fn<typeof fetch>()
const rafraichir = vi.fn()
const reponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const refus = (status: number, code: string, details: Record<string, unknown>) => reponse(status, { error: { code, message: "x", details } })
const envois = () => fetchMock.mock.calls.map(([url, init]) => ({ url, methode: init?.method, corps: init?.body === undefined ? undefined : JSON.parse(String(init.body)) }))

function Lien({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return <a {...props}>{children}</a>
}

const ecran = (application?: OrgOauthApplication) => (
  <ContexteDeLHote.Provider value={{ Lien, chemin: ICI, naviguer: vi.fn() }}>
    <ContexteDeRafraichissement.Provider value={rafraichir}>
      <EcranConnecteurs resultat={{ data: { ...DONNEES, applicationsDeLOrganisation: application ? [application] : [] } }} moi="moi" vue={{ filtre: "all", q: "", compte: null }} Lien={Lien} ici={ICI} />
    </ContexteDeRafraichissement.Provider>
  </ContexteDeLHote.Provider>
)

const ilot = () => within(screen.getByRole("region", { name: "Application OAuth de Tiers" }))
const champ = (nom: string) => ilot().getByLabelText(nom)
const saisir = (nom: string, value: string) => fireEvent.change(champ(nom), { target: { value } })
const IDENTIFIANT = "Identifiant de l'application (client_id)"
const SECRET = "Secret de l'application (client_secret)"
const ADRESSE = "Adresse de connexion"
const toutSaisir = () => {
  saisir(ADRESSE, " https://acme.tiers.example/ ")
  saisir(IDENTIFIANT, "client-1")
  saisir(SECRET, "s3cret")
}
const enregistrer = () => fireEvent.click(ilot().getByRole("button", { name: "Enregistrer" }))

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

describe("the organisation's OAuth application at a third party", () => {
  it("should show the connectors concerned, the return address and where the secret goes, then send the address with both values", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { application: POSEE } }))
    const { rerender } = render(ecran(ABSENTE))
    expect(ilot().getByText("À enregistrer")).toBeInTheDocument()
    expect(ilot().getByText("Connecteurs concernés : CRM.")).toBeInTheDocument()
    expect(ilot().getByText(RETOUR)).toBeInTheDocument()
    expect(ilot().getByText(/Le secret ne sera envoyé qu'à l'hôte de l'adresse de connexion/)).toBeInTheDocument()
    expect(champ(SECRET)).toHaveAttribute("type", "password")

    toutSaisir()
    enregistrer()
    await waitFor(() => expect(rafraichir).toHaveBeenCalledOnce())
    expect(envois()).toEqual([{ url: "/api/platform/admin/oauth-applications/tiers", methode: "POST", corps: { client_id: "client-1", client_secret: "s3cret", bound_to: "liaison-1", address: "https://acme.tiers.example" } }])
    expect(screen.queryByDisplayValue("s3cret")).toBeNull()

    rerender(ecran(POSEE))
    expect(ilot().getByText("Adresse de connexion : https://acme.tiers.example, une seule pour toute l'organisation.")).toBeInTheDocument()
    expect(ilot().getByText("acme.tiers.example")).toBeInTheDocument()
    expect(ilot().queryByLabelText(SECRET)).toBeNull()
  })

  it("should ask for the address with the client and the secret, and say a refused one under its field", async () => {
    fetchMock.mockResolvedValue(refus(400, "invalid_arguments", { reason: "address" }))
    render(ecran(ABSENTE))
    saisir(IDENTIFIANT, "client-1")
    saisir(SECRET, "s3cret")
    enregistrer()
    expect(await ilot().findByText("Ce champ est vide.")).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    saisir(ADRESSE, "https://ailleurs.example")
    enregistrer()
    expect(await ilot().findByText(/^Cette adresse n'est pas admise\./)).toBeInTheDocument()
    expect(champ(ADRESSE)).toHaveAttribute("aria-invalid", "true")
  })

  it("should say how many accounts still depend on it, and what to do, when a change is refused", async () => {
    fetchMock.mockResolvedValue(refus(409, "conflict", { reason: "application_in_use", count: 3 }))
    render(ecran(POSEE))
    fireEvent.click(ilot().getByRole("button", { name: "Remplacer l'application de Tiers" }))
    saisir(SECRET, "s3cret")
    enregistrer()
    expect(await ilot().findByRole("alert")).toHaveTextContent("(3 comptes ou autorisations). Chaque personne concernée déconnecte le sien")
  })

  it("should show nothing to a member, who reads no application", () => {
    render(ecran())
    expect(screen.queryByRole("region", { name: "Application OAuth de Tiers" })).toBeNull()
  })

  it("should name the administrators to a member whose connection the missing application refuses", async () => {
    fetchMock.mockResolvedValue(refus(409, "not_enabled", { reason: "application_missing", administrators: [{ name: "Ada Martin" }] }))
    render(<ConnexionParConsentement ressource="connector-consent" connecteur="crm" libelle="Connecter" />)
    fireEvent.click(screen.getByRole("button", { name: "Connecter" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("Demandez-le à l'un d'eux : Ada Martin.")
  })
})

describe("the OAuth application of the organisation, missing when a tool is added", () => {
  const CRM: OrgConnector = { connector: "crm", label: "CRM", closedBy: null, accountModes: ["reel"], state: "active", activatedAt: null, activatedBy: null, functions: [{ name: "crm.search", class: "read" }] }
  const ajout = (application: OrgOauthApplication, administre: boolean) => (
    <ContexteDeLHote.Provider value={{ Lien, chemin: ICI, naviguer: vi.fn() }}>
      <ContexteDeRafraichissement.Provider value={rafraichir}>
        <EcranConnecteurs resultat={{ data: { ...DONNEES, connectors: [CRM], applicationsDeLOrganisation: [application], ...(administre ? { administration: { impacts: {} } } : {}) } }} moi="moi" vue={{ filtre: "all", q: "", compte: null }} Lien={Lien} ici={ICI} />
      </ContexteDeRafraichissement.Provider>
    </ContexteDeLHote.Provider>
  )
  const ouvrirLaFiche = () => {
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    fireEvent.click(fenetre.getByRole("button", { name: /^CRM/ }))
    return fenetre
  }
  const BOUTON = { name: "Connecter mon compte CRM" }

  it("should be entered by an administrator in the sheet, which then offers the connection", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { application: POSEE } }))
    const { rerender } = render(ajout(ABSENTE, true))
    const fiche = ouvrirLaFiche()
    expect(fiche.queryByRole("button", BOUTON)).toBeNull()
    for (const [nom, value] of [[ADRESSE, "https://acme.tiers.example/"], [IDENTIFIANT, "client-1"], [SECRET, "s3cret"]]) fireEvent.change(fiche.getByLabelText(nom), { target: { value } })
    fireEvent.click(fiche.getByRole("button", { name: "Enregistrer" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledOnce())
    expect(envois()).toEqual([{ url: "/api/platform/admin/oauth-applications/tiers", methode: "POST", corps: { client_id: "client-1", client_secret: "s3cret", bound_to: "liaison-1", address: "https://acme.tiers.example" } }])
    rerender(ajout(POSEE, true))
    expect(fiche.getByRole("button", BOUTON)).toBeInTheDocument()
  })

  it("should leave a member's sheet as it was: the connection button, and no entry", () => {
    render(ajout(ABSENTE, false))
    const fiche = ouvrirLaFiche()
    expect(fiche.getByRole("button", BOUTON)).toBeInTheDocument()
    expect(fiche.queryByLabelText(SECRET)).toBeNull()
  })
})

describe("chez un tiers à régions", () => {
  const REGION = { label: "Région", host: null, choices: ["com", "eu"], address: null, organization: null }

  it("propose les régions, dit où part le secret, et envoie la région choisie", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { application: POSEE } }))
    render(ecran({ ...ABSENTE, login: REGION }))
    expect(ilot().getByText(/hôte de connexion de la région choisie/)).toBeTruthy()
    saisir(IDENTIFIANT, "client-1")
    saisir(SECRET, "s3cret")
    enregistrer()
    await waitFor(() => expect(envois()).toHaveLength(1))
    expect(envois()[0].corps).toMatchObject({ address: "com", client_id: "client-1" })
  })

  it("montre l'organisation retenue, et l'oublie après une confirmation", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { application: POSEE } }))
    render(ecran({ ...POSEE, sentTo: ["login.tiers.example"], accessTo: ["api.tiers.example"], login: { ...REGION, address: "eu", organization: "900" } }))
    expect(ilot().getByText(/api\.tiers\.example ne reçoit que le jeton d'accès/)).toBeTruthy()
    expect(ilot().getByText(/retenue au premier compte connecté : 900/)).toBeTruthy()
    fireEvent.click(ilot().getByRole("button", { name: "Oublier l'organisation Tiers retenue" }))
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole("button", { name: "Oublier l'organisation" }))
    await waitFor(() => expect(envois()).toEqual([expect.objectContaining({ url: "/api/platform/admin/oauth-applications/tiers/organization", methode: "DELETE" })]))
  })
})
