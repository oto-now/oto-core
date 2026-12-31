import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AccountView, AgreementView, ConnectorAccountForm, ShownProvider } from "@otomata_tech/oto_platform/schemas"
import { ContexteDeRafraichissement, EcranConnexionDUnConnecteur } from "@otomata_tech/oto_platform/ui"

// La page de connexion d'un connecteur, à l'étape de la clé d'un compte existant (`account_key`) : l'adresse d'une clé
// refusée par le tiers ou jamais posée. Le formulaire est celui du détail du compte ; enregistrée, la clé laisse la
// personne revenir à son assistant, sans relire la page. `fetch` simulé pour l'API.

const COMPTE: AccountView = {
  id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d41",
  label: "Crm Ventes",
  connector: "crm",
  owner: { kind: "team", teamName: "Ventes" },
  mode: "reel",
  status: "active",
  secret: { fields: ["api_key"], updatedAt: "2026-11-02T09:00:00.000Z" },
  settings: {},
  mark: { reason: "credential_rejected", at: "2026-11-24T09:00:00.000Z" },
  viewerLevel: "manage",
  description: null,
  lastProbe: null,
}
const FORMULAIRE: ConnectorAccountForm = {
  connector: "crm",
  label: "Crm Pro",
  ownerKinds: ["org", "team"],
  probe: { available: false, balance: false },
  fields: [{ name: "api_key", label: "Clé d'API", secret: true }],
  settings: [],
}

const fetchMock = vi.fn<typeof fetch>()
const rafraichir = vi.fn()

const reponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

beforeEach(() => {
  fetchMock.mockReset()
  rafraichir.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("EcranConnexionDUnConnecteur, the activation by an administrator", () => {
  const activer = async (provider?: ShownProvider) => {
    fetchMock.mockResolvedValue(reponse(200, { data: {} }))
    render(
      <ContexteDeRafraichissement.Provider value={rafraichir}>
        <EcranConnexionDUnConnecteur outil="crm" resultat={{ data: { kind: "activate", connector: "crm", label: "Crm Pro", space: "me", ...(provider ? { provider } : {}) } }} reessayer="/connect/crm?space=me" />
      </ContexteDeRafraichissement.Provider>,
    )
    const textes = provider ? [provider.title.fr, provider.description.fr, provider.authorization.fr].map((texte) => screen.getByText(texte).textContent) : []
    fireEvent.click(screen.getByRole("button", { name: "Activer Crm Pro" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    return { textes, corps: JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) }
  }

  it("should name the provider above the button, which then sends back the digest of what was shown", async () => {
    const provider = {
      title: { fr: "Cet outil passe par un prestataire d'essai", en: "This tool goes through a test provider" },
      description: { fr: "Relais, Allemagne. Il relie votre compte.", en: "Relais, Germany. It links your account." },
      authorization: { fr: "En ouvrant cet outil, vous acceptez ce prestataire d'essai.", en: "By opening this tool, you accept this test provider." },
      digest: "b".repeat(64),
    }
    expect(await activer(provider)).toEqual({ textes: [provider.title.fr, provider.description.fr, provider.authorization.fr], corps: { providerDigest: provider.digest } })
  })

  it("should confirm nothing for a connector without a provider", async () => {
    expect(await activer()).toEqual({ textes: [], corps: {} })
  })
})

describe("EcranConnexionDUnConnecteur, the key of an existing account", () => {
  it("should show the key form of the account, send its new key, and invite back to the assistant", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { account: { id: COMPTE.id } } }))
    render(
      <ContexteDeRafraichissement.Provider value={rafraichir}>
        <EcranConnexionDUnConnecteur
          outil="crm"
          resultat={{ data: { kind: "account_key", connector: "crm", label: "Crm Pro", space: "team:ventes", account: COMPTE, form: FORMULAIRE } }}
          reessayer="/connect/crm?space=team%3Aventes&account_id=6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d41"
        />
      </ContexteDeRafraichissement.Provider>,
    )
    expect(screen.getByText("Collez la clé de Crm Pro du compte « Crm Ventes » ; elle remplace l'ancienne, part chiffrée, et ne se réaffiche jamais.")).toBeInTheDocument()
    const formulaire = within(screen.getByRole("form", { name: "Clé et réglages de Crm Ventes" }))
    expect(formulaire.getByLabelText("Clé d'API")).toHaveAttribute("type", "password")
    fireEvent.change(formulaire.getByLabelText("Clé d'API"), { target: { value: "n3uve" } })
    fireEvent.click(formulaire.getByRole("button", { name: "Enregistrer" }))
    expect(await screen.findByText("La clé de « Crm Ventes » est enregistrée.")).toBeInTheDocument()
    expect(screen.getByText("Vous pouvez revenir à votre assistant IA et lui demander de reprendre.")).toBeInTheDocument()
    const [url, init] = fetchMock.mock.calls[0]
    expect([url, init?.method, JSON.parse(String(init?.body))]).toEqual([`/api/platform/admin/accounts/${COMPTE.id}/secret`, "POST", { secret: { api_key: "n3uve" } }])
    expect(screen.queryByDisplayValue("n3uve")).toBeNull()
    await waitFor(() => expect(rafraichir).not.toHaveBeenCalled())
  })
})

describe("EcranConnexionDUnConnecteur, a private connector whose OAuth application is not ready", () => {
  const URL_DE_L_ECRAN = "https://acme.example.test/admin/connectors"
  const etape = (state: "missing" | "stale", administrators: { name: string }[]) => ({
    data: { kind: "authorize" as const, gesture: "oauth" as const, connector: "custom_0a1b2c3d", label: "ERP", space: "me", application: { state, url: URL_DE_L_ECRAN, administrators } },
  })

  it("should offer no button, and say what is missing, whom to ask, and where an administrator registers it", () => {
    const { rerender } = render(<EcranConnexionDUnConnecteur outil="custom_erp" resultat={etape("missing", [{ name: "Ada Martin" }, { name: "Paul Durand" }])} reessayer="/connect/custom_0a1b2c3d" />)
    expect(screen.getByText("La connexion à ERP n'est pas encore prête. Un administrateur doit d'abord enregistrer son application OAuth.")).toBeInTheDocument()
    expect(screen.getByText("À demander à : Ada Martin, Paul Durand.")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Ouvrez l'écran Connecteurs" })).toHaveAttribute("href", URL_DE_L_ECRAN)
    expect(screen.getAllByRole("button").map((bouton) => bouton.getAttribute("aria-label"))).toEqual(["Copier le lien de l'écran Connecteurs"])

    rerender(<EcranConnexionDUnConnecteur outil="custom_erp" resultat={etape("stale", [])} reessayer="/connect/custom_0a1b2c3d" />)
    expect(screen.getByText("La connexion à ERP est suspendue. Un administrateur doit enregistrer de nouveau son application OAuth.")).toBeInTheDocument()
    expect(screen.queryByText(/À demander à/)).toBeNull()
  })
})

describe("EcranConnexionDUnConnecteur, a connector with several accesses", () => {
  // Servis dans l'ordre de la déclaration, la clé d'abord : l'écran les range soi d'abord.
  const ACCES = [
    { name: "key", label: "Key of the organization", gesture: "key" as const, owner: "org" as const },
    { name: "oauth", label: "Sign-in of a person", gesture: "oauth" as const, owner: "user" as const },
  ]

  it("should make the person choose the way to connect when the link names none, each said and ranged as on the Connectors screen, never by its declared label, a link to the same page", () => {
    render(<EcranConnexionDUnConnecteur outil="fod" resultat={{ data: { kind: "choose_access", connector: "fod", label: "Fod", accesses: ACCES } }} reessayer="/connect/fod" />)
    expect(screen.getByText("Fod se connecte de plusieurs façons. Choisissez la vôtre :")).toBeInTheDocument()
    const liste = within(screen.getByRole("list", { name: "Les façons de se connecter" }))
    expect(liste.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Avec mon compte Fod",
      "Avec une clé, pour l'organisation",
    ])
    expect(liste.getAllByRole("link").map((lien) => lien.getAttribute("href"))).toEqual(["/connect/fod?access=oauth", "/connect/fod?access=key"])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("should offer the other accesses beside the gesture of the access the link names", () => {
    render(
      <EcranConnexionDUnConnecteur
        outil="fod"
        resultat={{ data: { kind: "ask_admin", connector: "fod", label: "Fod", space: "org", url: "https://acme.example.test/connect/fod?space=org&access=key", administrators: [{ name: "Ada Martin" }], others: [ACCES[1]] } }}
        reessayer="/connect/fod?access=key"
      />,
    )
    expect(screen.getByText("Ou connectez-vous autrement :")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Avec mon compte Fod" })).toHaveAttribute("href", "/connect/fod?access=oauth")
  })

  it("should keep in each access link the space the link names", () => {
    render(
      <EcranConnexionDUnConnecteur
        outil="fod"
        resultat={{ data: { kind: "choose_access", connector: "fod", label: "Fod", accesses: ACCES.map((acces) => ({ ...acces, space: "team:ventes" })) } }}
        reessayer="/connect/fod?space=team%3Aventes"
      />,
    )
    const liste = within(screen.getByRole("list", { name: "Les façons de se connecter" }))
    expect(liste.getAllByRole("link").map((lien) => lien.getAttribute("href"))).toEqual([
      "/connect/fod?access=oauth&space=team%3Aventes",
      "/connect/fod?access=key&space=team%3Aventes",
    ])
  })
})

describe("EcranConnexionDUnConnecteur, the text to accept before leaving for the third party", () => {
  const TEXTE: AgreementView = {
    version: "v1",
    locale: "en",
    title: "Relier votre compte",
    text: "Première ligne.\nSeconde ligne.",
    checks: [{ id: "mien", label: "C'est mon compte" }, { id: "lu", label: "J'ai lu" }],
    button: "Relier",
  }
  const ICI = "/connect/reseau?space=me"
  const etape = (terms?: AgreementView) => ({ data: { kind: "authorize" as const, gesture: "hosted_link" as const, connector: "reseau", label: "Réseau Pro", space: "me", ...(terms ? { terms } : {}) } })
  const bouton = () => screen.getByRole("button", { name: "Relier" })
  const toutCocher = () => TEXTE.checks.forEach(({ label }) => fireEvent.click(screen.getByRole("checkbox", { name: label })))

  it("should show the text and its boxes, keep the button closed until every box is ticked, and send the version with them", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign })
    fetchMock.mockResolvedValue(reponse(200, { data: { url: "https://link.example.test/auth/abc" } }))
    render(<EcranConnexionDUnConnecteur outil="reseau" resultat={etape(TEXTE)} reessayer={ICI} />)
    expect(screen.getByText(/Première ligne\.\s+Seconde ligne\./)).toBeInTheDocument()
    expect(bouton()).toBeDisabled()
    fireEvent.click(screen.getByRole("checkbox", { name: "C'est mon compte" }))
    expect(bouton()).toBeDisabled()
    fireEvent.click(screen.getByRole("checkbox", { name: "J'ai lu" }))
    expect(bouton()).toBeEnabled()
    fireEvent.click(bouton())
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://link.example.test/auth/abc"))
    const [url, init] = fetchMock.mock.calls[0]
    expect([url, JSON.parse(String(init?.body))]).toEqual(["/api/platform/hosted-link", { connector: "reseau", return_to: ICI, terms: { version: "v1", locale: "en", checks: ["mien", "lu"] } }])
  })

  it("should turn the address of the service's terms alone into a link, its domain beside it, every word unchanged", () => {
    const url = "https://exemple.test/conditions?langue=fr"
    const text = `Lisez (${url}).\nJamais https://exemple.test/ailleurs.`
    const { container } = render(<EcranConnexionDUnConnecteur outil="reseau" resultat={etape({ ...TEXTE, text, terms: { url, domain: "exemple.test" } })} reessayer={ICI} />)
    const paragraph = container.querySelector("p[lang]")
    expect([...(paragraph?.querySelectorAll("a") ?? [])].map((link) => [link.getAttribute("href"), link.textContent, link.target, link.rel])).toEqual(
      [[url, url, "_blank", "noopener noreferrer"]],
    )
    expect(paragraph?.textContent).toBe(text.replace(url, `${url} [exemple.test]`))
  })

  it("should show the title and the button of the host, no box ticked in advance, and close the button again when one is unticked", () => {
    render(<EcranConnexionDUnConnecteur outil="reseau" resultat={etape(TEXTE)} reessayer={ICI} />)
    expect(screen.getByRole("heading", { name: "Relier votre compte" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Connecter mon compte Réseau Pro" })).toBeNull()
    const relier = screen.getByRole("button", { name: "Relier" })
    const cases = screen.getAllByRole("checkbox")
    expect(cases.map((une) => (une as HTMLInputElement).checked)).toEqual([false, false])
    expect(relier).toBeDisabled()
    fireEvent.click(relier)
    expect(fetchMock).not.toHaveBeenCalled()
    for (const une of cases) fireEvent.click(une)
    expect(relier).toBeEnabled()
    fireEvent.click(cases[0])
    expect(relier).toBeDisabled()
  })

  it("should show the host's note of a linked account between the text and the checks", () => {
    const note = "Comptes ordinaires seulement."
    render(<EcranConnexionDUnConnecteur outil="reseau" resultat={etape({ ...TEXTE, details: { note } })} reessayer={ICI} />)
    const montree = screen.getByText(note)
    expect(screen.getAllByRole("checkbox")).toHaveLength(TEXTE.checks.length)
    expect(montree.compareDocumentPosition(screen.getAllByRole("checkbox")[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText("Ce qui est lu")).toBeNull()
  })

  it("should take the agreement of an account already connected in place, saying it keeps serving, and leave for no third party", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign })
    const branche = { data: { ...etape(TEXTE).data, connected: true as const } }
    fetchMock.mockResolvedValueOnce(reponse(403, { error: { code: "forbidden", message: "…", details: { reason: "terms_required", url: "https://acme.example.test/connect/reseau" } } }))
    fetchMock.mockResolvedValueOnce(reponse(200, { data: { version: "v1" } }))
    render(<EcranConnexionDUnConnecteur outil="reseau" resultat={branche} reessayer={ICI} />)
    expect(screen.getByText("Votre compte Réseau Pro est déjà connecté et continue de servir. Lisez ce texte et acceptez-le : vous n'aurez rien à reconnecter.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Relier|Connecter/ })).toBeNull()
    const accepter = screen.getByRole("button", { name: "Accepter" })
    expect(accepter).toBeDisabled()
    for (const une of screen.getAllByRole("checkbox")) {
      expect(une).not.toBeChecked()
      fireEvent.click(une)
    }
    fireEvent.click(accepter)
    expect(await screen.findByText("Ce texte vient de changer. Rechargez la page pour lire le nouveau.")).toBeInTheDocument()
    fireEvent.click(accepter)
    expect(await screen.findByText("Votre accord est enregistré.")).toBeInTheDocument()
    expect(screen.getByText("Votre compte Réseau Pro reste connecté.")).toBeInTheDocument()
    const [url, init] = fetchMock.mock.calls[1]
    expect([url, JSON.parse(String(init?.body))]).toEqual(["/api/platform/hosted-link/terms", { connector: "reseau", terms: { version: "v1", locale: "en", checks: ["mien", "lu"] } }])
    expect(assign).not.toHaveBeenCalled()
  })

  it("should show the shares of an account already shared apart, with a box of their own that the agreement does not need", async () => {
    const partages = [{ account: "Mon réseau", subject: "team" as const, name: "Ventes", level: "read" as const }, { account: "Mon réseau", subject: "org" as const, name: null, level: "write" as const }]
    const branche = { data: { ...etape(TEXTE).data, connected: true as const, shares: partages } }
    fetchMock.mockImplementation(async () => reponse(200, { data: { version: "v1" } }))
    const accepter = () => fireEvent.click(screen.getByRole("button", { name: "Accepter" }))
    const envoye = (rang: number) => JSON.parse(String(fetchMock.mock.calls[rang][1]?.body))
    render(<EcranConnexionDUnConnecteur outil="reseau" resultat={branche} reessayer={ICI} />)
    const liste = within(screen.getByRole("list", { name: "Ses partages en place" }))
    expect(liste.getAllByRole("listitem").map((un) => un.textContent)).toEqual([expect.stringMatching(/^Mon réseau · Équipe Ventes · /), expect.stringMatching(/^Mon réseau · Toute l'organisation · /)])
    const confirmation = () => screen.getByRole("checkbox", { name: "Je confirme ces partages." })
    expect(confirmation()).not.toBeChecked()
    toutCocher()
    accepter()
    expect(await screen.findByText("Votre accord est enregistré.")).toBeInTheDocument()
    expect(envoye(0)).toEqual({ connector: "reseau", terms: { version: "v1", locale: "en", checks: ["mien", "lu"] } })
    cleanup()
    render(<EcranConnexionDUnConnecteur outil="reseau" resultat={branche} reessayer={ICI} />)
    // La case des partages ne remplace aucune case du texte.
    fireEvent.click(confirmation())
    expect(screen.getByRole("button", { name: "Accepter" })).toBeDisabled()
    toutCocher()
    accepter()
    expect(await screen.findByText("Votre accord est enregistré.")).toBeInTheDocument()
    expect(envoye(1)).toMatchObject({ confirm_shares: true })
    cleanup()
    render(<EcranConnexionDUnConnecteur outil="reseau" resultat={{ data: { ...etape(TEXTE).data, connected: true as const } }} reessayer={ICI} />)
    expect(screen.queryByRole("checkbox", { name: "Je confirme ces partages." })).toBeNull()
  })

  it("should show the key form only once every box is ticked, and send the agreement with the key", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { account: { id: COMPTE.id } } }))
    render(<EcranConnexionDUnConnecteur outil="crm" resultat={{ data: { kind: "account_key", connector: "crm", label: "Crm Pro", space: "org", account: COMPTE, form: FORMULAIRE, terms: TEXTE } }} reessayer="/connect/crm" />)
    expect(screen.queryByLabelText("Clé d'API")).toBeNull()
    fireEvent.click(screen.getByRole("checkbox", { name: "J'ai lu" }))
    expect(screen.queryByLabelText("Clé d'API")).toBeNull()
    fireEvent.click(screen.getByRole("checkbox", { name: "C'est mon compte" }))
    fireEvent.change(screen.getByLabelText("Clé d'API"), { target: { value: "n3uve" } })
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }))
    expect(await screen.findByText("La clé de « Crm Ventes » est enregistrée.")).toBeInTheDocument()
    const [url, init] = fetchMock.mock.calls[0]
    expect([url, JSON.parse(String(init?.body))]).toEqual([`/api/platform/admin/accounts/${COMPTE.id}/secret`, { secret: { api_key: "n3uve" }, terms: { version: "v1", locale: "en", checks: ["lu", "mien"] } }])
  })

  it("should go to the page of the text when the departure asks for it, and show no text without one", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign })
    const page = "https://acme.example.test/connect/reseau?space=me"
    fetchMock.mockResolvedValue(reponse(403, { error: { code: "forbidden", message: "…", details: { reason: "terms_required", url: page } } }))
    render(<EcranConnexionDUnConnecteur outil="reseau" resultat={etape()} reessayer={ICI} />)
    expect(screen.queryByRole("checkbox")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Connecter mon compte Réseau Pro" }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith(page))
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("should say at the return that the text was missing", () => {
    render(<EcranConnexionDUnConnecteur outil="reseau" issue={{ issue: "failed", raison: "terms_required" }} reessayer={ICI} />)
    expect(screen.getByText("Un texte est à accepter avant de connecter ce compte ; rien n'a été rangé. Recommencez.")).toBeInTheDocument()
  })
})
