import type { AnchorHTMLAttributes } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AccountView, ConnectorAccountForm, OrgConnector, OrgConnectorApplication } from "@otomata_tech/oto_platform/schemas"
import { ContexteDeLHote, ContexteDeRafraichissement, EcranConnecteurs, issueDuConsentement, type DonneesDesConnecteurs, type EcranConnecteursProps } from "@otomata_tech/oto_platform/ui"
import { simulerLesDialogues } from "../../helpers/dialogue"

// L'application OAuth d'un connecteur privé où chacun connecte son compte, à l'écran Connecteurs : l'îlot de
// l'administrateur (enregistrer, remplacer, ressaisir, retirer), ce qu'en lit un membre dans la fiche d'ajout et dans le
// détail d'un compte, et les refus au départ et au retour d'une connexion. `fetch` simulé pour l'API.

const ICI = "/admin/connectors"
const LEA = "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c01"
const CLE = "custom_0a1b2c3d"
const RETOUR = `https://acme.example.test/api/platform/connector-consent/private-callback/${CLE}`

const ERP: OrgConnector = { connector: CLE, label: "ERP", closedBy: null, accountModes: ["reel"], state: "active", activatedAt: null, activatedBy: null, functions: [{ name: "custom_erp.search", class: "read" }] }
const FORMULAIRE: ConnectorAccountForm = { connector: CLE, label: "ERP", consent: true, ownerKinds: ["user"], probe: { available: true, balance: false }, fields: [], settings: [], application: "ready" }
const FORMULAIRE_A_CLE: ConnectorAccountForm = { connector: CLE, label: "ERP", ownerKinds: ["org", "team", "user"], probe: { available: true, balance: false }, fields: [{ name: "api_key", label: "Clé d'API", secret: true }], settings: [] }
const COMPTE: AccountView = { id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d41", label: "ERP commun", connector: CLE, owner: { kind: "org" }, mode: "reel", status: "active", secret: { fields: ["api_key"], updatedAt: "2026-11-02T09:00:00.000Z" }, viewerLevel: "manage", description: null, lastProbe: null }

const ABSENTE: OrgConnectorApplication = {
  connector: CLE,
  label: "ERP",
  state: "missing",
  clientId: null,
  updatedAt: null,
  sentTo: "id.erp.example",
  otherAddresses: [
    { role: "authorize", host: "login.erp.example" },
    { role: "api", host: "api.erp.example" },
    { role: "identity", host: "me.erp.example" },
  ],
  boundTo: "liaison-1",
  redirectUri: RETOUR,
}
const POSEE: OrgConnectorApplication = { ...ABSENTE, state: "ready", clientId: "client-erp", updatedAt: "2026-12-22T10:00:00.000Z" }

const DONNEES: DonneesDesConnecteurs = {
  accounts: [],
  connectors: [ERP],
  formulaires: [FORMULAIRE],
  partages: {},
  sujets: { equipes: [], personnes: [{ id: LEA, nom: "Léa Bernard" }] },
  proprietaires: { user: true, org: false, teams: [] },
}
const ADMINISTRE: Partial<DonneesDesConnecteurs> = { administration: { impacts: {} }, proprietaires: { user: true, org: true, teams: [] } }

const fetchMock = vi.fn<typeof fetch>()
const rafraichir = vi.fn()

const reponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const refus = (status: number, code: string, reason?: string) => reponse(status, { error: { code, message: "x", ...(reason ? { details: { reason } } : {}) } })

function Lien({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return <a {...props}>{children}</a>
}

function ecran(donnees: Partial<DonneesDesConnecteurs>, { compte = null, consentement }: { compte?: string | null; consentement?: EcranConnecteursProps["consentement"] } = {}) {
  return (
    <ContexteDeLHote.Provider value={{ Lien, chemin: ICI, naviguer: vi.fn() }}>
      <ContexteDeRafraichissement.Provider value={rafraichir}>
        <EcranConnecteurs resultat={{ data: { ...DONNEES, ...donnees } }} moi={LEA} vue={{ filtre: "all", q: "", compte }} Lien={Lien} ici={ICI} consentement={consentement} />
      </ContexteDeRafraichissement.Provider>
    </ContexteDeLHote.Provider>
  )
}
const avecApplication = (application: OrgConnectorApplication) => ecran({ ...ADMINISTRE, applications: [application] })

const ilot = () => within(screen.getByRole("region", { name: "Application OAuth de ERP" }))
const identifiant = () => ilot().getByLabelText("Identifiant de l'application (client_id)")
const secret = () => ilot().getByLabelText("Secret de l'application (client_secret)")
const saisir = (champ: HTMLElement, value: string) => fireEvent.change(champ, { target: { value } })
const enregistrer = () => fireEvent.click(ilot().getByRole("button", { name: "Enregistrer" }))

const envois = () => fetchMock.mock.calls.map(([url, init]) => ({ url, methode: init?.method, corps: init?.body === undefined ? undefined : JSON.parse(String(init.body)) }))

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

describe("the OAuth application of a private connector, for an administrator", () => {
  it("should say, before any account exists, what to do, the return address to declare, where the secret goes and what the other addresses receive, then send both values with the binding shown", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { application: POSEE } }))
    const { rerender } = render(avecApplication(ABSENTE))
    expect(ilot().getByText("À enregistrer")).toBeInTheDocument()
    expect(ilot().getByText(/^Personne ne peut encore connecter son compte ERP/)).toBeInTheDocument()
    const gestes = within(ilot().getByRole("list", { name: "Connecter ERP, dans l'ordre" })).getAllByRole("listitem")
    expect(gestes.map((geste) => geste.querySelector("strong")?.textContent)).toEqual(["Chez ERP, créez une application OAuth.", "Ici, saisissez son identifiant et son secret.", "Chacun connecte ensuite son compte"])
    expect(ilot().getByText(RETOUR)).toBeInTheDocument()
    expect(ilot().getByText("id.erp.example").closest("p")).toHaveTextContent("Le secret sera envoyé à id.erp.example, et nulle part ailleurs.")
    expect(within(ilot().getByRole("list", { name: "Les autres adresses de ERP" })).getAllByRole("listitem").map((ligne) => ligne.textContent)).toEqual([
      "login.erp.example : la page où chacun donne son accord ; elle reçoit l'identifiant de l'application.",
      "api.erp.example : reçoit le jeton d'accès de chaque personne connectée.",
      "me.erp.example : reçoit aussi ce jeton, pour lire le nom du compte connecté.",
    ])
    expect(secret()).toHaveAttribute("type", "password")

    saisir(identifiant(), " client-erp ")
    saisir(secret(), "s3cret")
    secret().focus()
    enregistrer()
    await waitFor(() => expect(rafraichir).toHaveBeenCalledOnce())
    expect(envois()).toEqual([{ url: `/api/platform/admin/connector-applications/${CLE}`, methode: "POST", corps: { client_id: "client-erp", client_secret: "s3cret", bound_to: "liaison-1" } }])
    expect(screen.queryByDisplayValue("s3cret")).toBeNull()
    expect(ilot().getByText("Application enregistrée.")).toBeInTheDocument()

    rerender(avecApplication(POSEE))
    expect(ilot().getByText("Application enregistrée le 22 décembre 2026. Identifiant : client-erp. Le secret ne se relit pas.")).toBeInTheDocument()
    expect(ilot().queryByLabelText("Secret de l'application (client_secret)")).toBeNull()
    expect(screen.getByRole("heading", { name: "Application OAuth de ERP" })).toHaveFocus()
  })

  it("should send nothing for an empty field or a value with a space, said under the field", async () => {
    render(avecApplication(ABSENTE))
    saisir(identifiant(), "client erp")
    enregistrer()
    expect(await ilot().findByText("Ni espace ni retour à la ligne dans cette valeur.")).toBeInTheDocument()
    expect(ilot().getByText("Ce champ est vide.")).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("should save nothing when an address changed meanwhile: say it, empty the secret, read the page again, and send the next entry with the new binding", async () => {
    fetchMock.mockResolvedValueOnce(refus(409, "conflict", "definition_changed")).mockResolvedValueOnce(reponse(200, { data: { application: POSEE } }))
    const { rerender } = render(avecApplication(ABSENTE))
    saisir(identifiant(), "client-erp")
    saisir(secret(), "s3cret")
    enregistrer()
    expect(await ilot().findByRole("alert")).toHaveTextContent("Les adresses de ERP ont changé entre-temps : rien n'a été enregistré.Vérifiez où part le secret, puis saisissez-le de nouveau.")
    expect(rafraichir).toHaveBeenCalledOnce()
    expect(secret()).toHaveValue("")

    rerender(avecApplication({ ...ABSENTE, sentTo: "autre.example", boundTo: "liaison-2" }))
    expect(ilot().getByRole("alert")).toBeInTheDocument()
    expect(ilot().getByText("autre.example")).toBeInTheDocument()
    saisir(identifiant(), "client-erp")
    saisir(secret(), "s3cret")
    enregistrer()
    await waitFor(() => expect(envois()[1]?.corps).toEqual({ client_id: "client-erp", client_secret: "s3cret", bound_to: "liaison-2" }))
    await waitFor(() => expect(ilot().queryByRole("alert")).toBeNull())
  })

  it("should never keep a secret typed under one address once the page shows another", () => {
    const { rerender } = render(avecApplication(ABSENTE))
    saisir(secret(), "s3cret")
    rerender(avecApplication(ABSENTE))
    expect(secret()).toHaveValue("s3cret")
    rerender(avecApplication({ ...ABSENTE, sentTo: "autre.example", boundTo: "liaison-2" }))
    expect(secret()).toHaveValue("")
  })

  it("should keep the entry on any other refusal, said in its own words", async () => {
    fetchMock.mockResolvedValue(refus(403, "forbidden"))
    render(avecApplication(ABSENTE))
    saisir(identifiant(), "client-erp")
    saisir(secret(), "s3cret")
    enregistrer()
    expect(await ilot().findByRole("alert")).toHaveTextContent("Seul un administrateur de l'organisation enregistre ou retire cette application.")
    expect(secret()).toHaveValue("s3cret")
    expect(rafraichir).not.toHaveBeenCalled()
  })

  it("should replace a registered application behind a button, « Annuler » giving the focus back to it", () => {
    render(avecApplication(POSEE))
    const bouton = ilot().getByRole("button", { name: "Remplacer l'application de ERP" })
    expect(bouton).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(bouton)
    expect(identifiant()).toHaveValue("client-erp")
    expect(secret()).toHaveValue("")
    fireEvent.click(ilot().getByRole("button", { name: "Annuler" }))
    expect(ilot().queryByLabelText("Secret de l'application (client_secret)")).toBeNull()
    expect(bouton).toHaveFocus()
  })

  it("should remove it only after the question that says what stops", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { application: ABSENTE } }))
    render(avecApplication(POSEE))
    fireEvent.click(ilot().getByRole("button", { name: "Retirer l'application de ERP" }))
    expect(ilot().getByText("Retirer l'application de ERP ? Plus personne ne pourra s'y connecter, et les comptes déjà connectés cesseront de servir.")).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(ilot().getByRole("button", { name: "Retirer l'application" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledOnce())
    expect(envois()).toEqual([{ url: `/api/platform/admin/connector-applications/${CLE}`, methode: "DELETE", corps: undefined }])
  })

  it("should show the application a connector back to a key still keeps only to remove it: no entry, no return address, no destination", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { application: null } }))
    render(avecApplication({ ...POSEE, state: "unused", sentTo: null, otherAddresses: [], redirectUri: null }))
    expect(ilot().getByText("Inutilisée")).toBeInTheDocument()
    expect(ilot().getByText(/^ERP se connecte maintenant par une clé : cette application, enregistrée le .+, ne sert plus\. Son secret reste gardé, chiffré, jusqu'à ce que vous la retiriez\. Identifiant : client-erp\.$/)).toBeInTheDocument()
    expect([ilot().queryByRole("textbox"), ilot().queryByLabelText("Secret de l'application (client_secret)"), ilot().queryByText(/Adresse de retour|sera envoyé/), ilot().queryByRole("button", { name: /Remplacer/ })]).toEqual([null, null, null, null])
    fireEvent.click(ilot().getByRole("button", { name: "Retirer l'application de ERP" }))
    expect(ilot().getByText(/Rien ne change pour les clés en service/)).toBeInTheDocument()
    fireEvent.click(ilot().getByRole("button", { name: "Retirer l'application" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledOnce())
    expect(envois()).toEqual([{ url: `/api/platform/admin/connector-applications/${CLE}`, methode: "DELETE", corps: undefined }])
  })

  it("should no longer say « enregistrée » once the application just entered is removed", async () => {
    fetchMock.mockImplementation(async (_url, init) => reponse(200, { data: { application: init?.method === "DELETE" ? ABSENTE : POSEE } }))
    const { rerender } = render(avecApplication(ABSENTE))
    saisir(identifiant(), "client-erp")
    saisir(secret(), "s3cret")
    enregistrer()
    await waitFor(() => expect(rafraichir).toHaveBeenCalledOnce())
    rerender(avecApplication(POSEE))
    expect(ilot().getByText("Application enregistrée.")).toBeInTheDocument()
    rerender(avecApplication(ABSENTE))
    expect(ilot().getByText("À enregistrer")).toBeInTheDocument()
    expect(ilot().queryByText("Application enregistrée.")).toBeNull()
  })

  it("should ask to enter it again once an address changed, its client proposed, and say an unknown public address instead of inventing a return address", () => {
    render(avecApplication({ ...POSEE, state: "stale", redirectUri: null }))
    expect(ilot().getByText("Une adresse de ERP a changé depuis l'enregistrement.")).toBeInTheDocument()
    expect(ilot().getByText("L'application n'est plus envoyée, et personne ne peut se connecter : vérifiez les adresses ci-dessous, puis saisissez de nouveau son identifiant et son secret.")).toBeInTheDocument()
    expect(identifiant()).toHaveValue("client-erp")
    expect(ilot().queryByRole("button", { name: /^Retirer/ })).toBeNull()
    expect(ilot().getByText("L'adresse publique de cette organisation n'est pas réglée : l'adresse de retour à déclarer chez ERP n'est pas connue. Demandez à qui gère l'application.")).toBeInTheDocument()
    expect(ilot().queryByRole("button", { name: /^Copier/ })).toBeNull()
  })
})

describe("a private connector whose OAuth application is not ready, for whoever would connect", () => {
  const ouvrirLaFiche = () => {
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    fireEvent.click(fenetre.getByRole("button", { name: /^ERP/ }))
    return fenetre
  }
  const sous = (application: ConnectorAccountForm["application"]) => ({ formulaires: [{ ...FORMULAIRE, application }] })
  const BOUTON = { name: "Connecter mon compte ERP" }

  it("should offer the connection only once the application is ready; before, tell a member who registers it, and give them nothing to enter", () => {
    render(ecran({ ...sous("missing"), applications: [] }))
    expect(screen.queryByRole("region", { name: /^Application OAuth/ })).toBeNull()
    const membre = ouvrirLaFiche()
    expect(membre.getByText("La connexion à ERP n'est pas encore prête. Un administrateur doit d'abord enregistrer son application OAuth.")).toBeInTheDocument()
    expect([membre.queryByRole("textbox"), membre.queryByLabelText("Secret de l'application (client_secret)"), membre.queryByRole("list", { name: "Connecter ERP, dans l'ordre" })]).toEqual([null, null, null])
    expect(membre.queryByRole("button", BOUTON)).toBeNull()
    expect(membre.getByRole("button", { name: "Annuler" })).toBeInTheDocument()
    cleanup()

    render(ecran(sous("ready")))
    expect(ouvrirLaFiche().getByRole("button", BOUTON)).toBeInTheDocument()
  })

  // L'administrateur : la saisie dans la fiche même.
  const donnees = (application: OrgConnectorApplication) => ecran({ ...ADMINISTRE, ...sous(application.state as "missing" | "stale" | "ready"), applications: [application] })
  const champs = (fenetre: ReturnType<typeof ouvrirLaFiche>) => ({ id: fenetre.getByLabelText("Identifiant de l'application (client_id)"), secret: fenetre.getByLabelText("Secret de l'application (client_secret)") })
  const remplir = (fenetre: ReturnType<typeof ouvrirLaFiche>) => {
    saisir(champs(fenetre).id, "client-erp")
    saisir(champs(fenetre).secret, "s3cret")
  }

  it("should let an administrator enter it in the add sheet itself, then go on to the connection without closing or choosing the tool again", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { application: POSEE } }))
    const { rerender } = render(donnees(ABSENTE))
    const fiche = ouvrirLaFiche()
    expect(fiche.getByRole("list", { name: "Connecter ERP, dans l'ordre" })).toHaveTextContent("Connectez ensuite votre compte")
    expect(fiche.getByText(RETOUR)).toBeInTheDocument()
    // Où part le secret se lit avant de le saisir.
    expect(fiche.getByText("id.erp.example").compareDocumentPosition(champs(fiche).secret) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(fiche.queryByRole("button", BOUTON)).toBeNull()
    remplir(fiche)
    fireEvent.click(fiche.getByRole("button", { name: "Enregistrer" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledOnce())
    expect(envois()).toEqual([{ url: `/api/platform/admin/connector-applications/${CLE}`, methode: "POST", corps: { client_id: "client-erp", client_secret: "s3cret", bound_to: "liaison-1" } }])
    expect(screen.queryByDisplayValue("s3cret")).toBeNull()
    expect(fiche.getByRole("status")).toHaveTextContent("Application enregistrée.")
    expect(fiche.getByRole("heading", { name: "ERP" })).toHaveFocus()

    rerender(donnees(POSEE))
    expect(fiche.getByRole("button", BOUTON)).toBeInTheDocument()
    expect(fiche.getByRole("status")).toHaveTextContent("Application enregistrée.")
    expect(fiche.getByRole("heading", { name: "ERP" })).toHaveFocus()
  })

  it("should save nothing from the sheet when an address changed meanwhile: empty the entry, show the new destination, send the new binding", async () => {
    fetchMock.mockResolvedValueOnce(refus(409, "conflict", "definition_changed")).mockResolvedValueOnce(reponse(200, { data: { application: POSEE } }))
    const { rerender } = render(donnees(ABSENTE))
    const fiche = ouvrirLaFiche()
    remplir(fiche)
    fireEvent.click(fiche.getByRole("button", { name: "Enregistrer" }))
    expect(await fiche.findByRole("alert")).toHaveTextContent("Les adresses de ERP ont changé entre-temps : rien n'a été enregistré.")
    expect(champs(fiche).secret).toHaveValue("")
    expect(rafraichir).toHaveBeenCalledOnce()

    rerender(donnees({ ...ABSENTE, sentTo: "autre.example", boundTo: "liaison-2" }))
    expect(fiche.getByText("autre.example")).toBeInTheDocument()
    remplir(fiche)
    fireEvent.click(fiche.getByRole("button", { name: "Enregistrer" }))
    await waitFor(() => expect(envois()[1]?.corps).toEqual({ client_id: "client-erp", client_secret: "s3cret", bound_to: "liaison-2" }))
  })

  it("should forget the secret typed in the sheet when the tool is left or the window closed", () => {
    render(donnees({ ...ABSENTE, state: "stale" }))
    const fiche = ouvrirLaFiche()
    saisir(champs(fiche).secret, "s3cret")
    fireEvent.click(fiche.getByRole("button", { name: "Tous les outils" }))
    fireEvent.click(fiche.getByRole("button", { name: /^ERP/ }))
    expect(champs(fiche).secret).toHaveValue("")
    saisir(champs(fiche).secret, "s3cret")
    fireEvent.click(fiche.getByRole("button", { name: "Annuler" }))
    fireEvent.click(fiche.getByRole("button", { name: /^ERP/ }))
    expect(champs(fiche).secret).toHaveValue("")
    saisir(champs(fiche).secret, "s3cret")
    fireEvent.click(fiche.getByRole("button", { name: /^Fermer/ }))
    expect(champs(ouvrirLaFiche()).secret).toHaveValue("")
  })

  it("should say the refusal of a departure when the application was removed meanwhile", async () => {
    fetchMock.mockResolvedValue(refus(403, "not_enabled", "application_missing"))
    render(ecran({}))
    const fenetre = ouvrirLaFiche()
    fireEvent.click(fenetre.getByRole("button", BOUTON))
    expect(await fenetre.findByRole("alert")).toHaveTextContent("La connexion à cet outil n'est pas encore prête. Un administrateur doit d'abord enregistrer son application OAuth.")
  })

  it("should say each reason of a failed return", () => {
    const dit = (reason: string) => {
      render(ecran({}, { consentement: issueDuConsentement({ consent: "failed", reason }) }))
      const texte = screen.getByRole("alert").textContent
      cleanup()
      return texte
    }
    expect(["application_missing", "application_stale", "application_changed", "definition_changed"].map(dit)).toEqual([
      "La connexion à cet outil n'est pas encore prête. Un administrateur doit d'abord enregistrer son application OAuth.",
      "La connexion à cet outil est suspendue. Un administrateur doit enregistrer de nouveau son application OAuth.",
      "L'application OAuth de cet outil a été remplacée pendant la connexion ; rien n'a été rangé. Recommencez.",
      "Une adresse de cet outil a changé pendant la connexion ; rien n'a été rangé. Recommencez.",
    ])
  })
})

describe("the detail of an account a private connector no longer serves", () => {
  const detail = (compte: Partial<AccountView>, formulaire: ConnectorAccountForm) => {
    render(ecran({ accounts: [{ ...COMPTE, ...compte }], formulaires: [formulaire] }, { compte: COMPTE.id }))
    return within(screen.getByRole("dialog", { name: COMPTE.label }))
  }

  it("should leave an account with a key only its deactivation once each person connects their own", () => {
    const vu = detail({ outdated: "mode" }, FORMULAIRE)
    expect(vu.getByText("Cet outil se connecte maintenant avec le compte de chacun : connectez le vôtre, puis désactivez celui-ci.")).toBeInTheDocument()
    expect(vu.getAllByRole("button").map((bouton) => bouton.getAttribute("aria-label") ?? bouton.textContent)).toContain("Désactiver ERP commun")
    for (const name of [/^Tester/, /^Modifier le nom/, /^Remplacer la clé/, /connecter$/i]) expect(vu.queryByRole("button", { name })).toBeNull()
    expect(vu.queryByText(/clé posée le/)).toBeNull()
  })

  it("should offer neither a test nor a reconnection while the application is missing", () => {
    const vu = detail({ owner: { kind: "user", userId: LEA, userName: "Léa Bernard" } }, { ...FORMULAIRE, application: "missing" })
    expect(vu.getByText("Un administrateur doit d'abord enregistrer l'application OAuth de cet outil.")).toBeInTheDocument()
    for (const name of [/^Tester/, /connecter$/i]) expect(vu.queryByRole("button", { name })).toBeNull()
  })

  it("should ask for the whole key again when an address changed, never offering to keep the old one", () => {
    const vu = detail({ outdated: "origin" }, FORMULAIRE_A_CLE)
    const saisie = within(vu.getByRole("form", { name: "Clé et réglages de ERP commun" }))
    expect(saisie.getByLabelText("Clé d'API")).toHaveAccessibleDescription("Non posé.")
    expect(saisie.queryByRole("checkbox")).toBeNull()
  })
})
