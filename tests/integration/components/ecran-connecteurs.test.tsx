import type { AnchorHTMLAttributes } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AccountView, ConnectorAccountForm, OrgConnector } from "@otomata_tech/oto_platform/schemas"
import {
  ContexteDeLHote,
  ContexteDeRafraichissement,
  EcranConnecteurs,
  EcranConnecteursChargement,
  issueDuConsentement,
  type DonneesDesConnecteurs,
  type EcranConnecteursProps,
} from "@otomata_tech/oto_platform/ui"
import { PiedDeLaFiche } from "../../../packages/plateforme/ui/admin/connecteurs/pied-de-la-fiche"
import { coucheDuDessus, simulerLesDialogues } from "../../helpers/dialogue"
import { choisirDansLaListe, libellesDesChoix } from "../../helpers/liste-de-choix"

// L'écran « Connecteurs » : un seul objet, le connecteur, une seule liste pour un administrateur et pour un membre, l'état
// vide qui apprend à s'en servir, le détail d'un connecteur dans un tiroir ouvert par l'adresse, son partage dans le
// panneau des pages, « Ajouter un connecteur », et pour un administrateur le blocage d'un outil, geste sur l'outil dans
// le catalogue et dans le détail. `fetch` simulé pour l'API, relecture et navigation fournies par des contextes de test.

const ICI = "/admin/connectors"
const LEA = "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c01"
const PAUL = "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c02"
const VENTES = "0e8e5a3c-7f10-4a5b-8d3b-2b1c4d5e6f70"
const FINANCE = "0e8e5a3c-7f10-4a5b-8d3b-2b1c4d5e6f71"

const MAIL: OrgConnector = {
  connector: "mail",
  label: "mail",
  closedBy: null,
  accountModes: ["simule"],
  state: "active",
  activatedAt: "2026-09-24T10:00:00.000Z",
  activatedBy: { userId: "user-claire", name: "Claire Morel" },
  functions: [
    { name: "mail.create_draft", class: "write" },
    { name: "mail.send_draft", class: "sensitive" },
  ],
}
const CRM: OrgConnector = {
  connector: "crm",
  label: "Crm Pro",
  closedBy: null,
  accountModes: ["reel"],
  state: "active",
  activatedAt: "2026-09-24T10:00:00.000Z",
  activatedBy: null,
  functions: [
    { name: "crm.find", class: "read" },
    { name: "crm.get", class: "read" },
    { name: "crm.update", class: "write" },
    { name: "crm.delete", class: "sensitive" },
  ],
}
const FORMULAIRE_CRM: ConnectorAccountForm = {
  connector: "crm",
  label: "Crm Pro",
  ownerKinds: ["org", "team", "user"],
  probe: { available: true, balance: false },
  fields: [{ name: "api_key", label: "Clé d'API", secret: true }],
  settings: [{ name: "region", label: "Région", type: "choice", choices: ["us", "eu"], default: "us" }],
}
const FORMULAIRE_MS: ConnectorAccountForm = { connector: "microsoft", label: "Microsoft 365", consent: true, ownerKinds: ["user"], probe: { available: false, balance: false }, fields: [], settings: [] }

/** Ce que la personne lit avant de partir chez le tiers, tel que le serveur le donne. */

const A_LEA: AccountView["owner"] = { kind: "user", userId: LEA, userName: "Léa Bernard" }
const A_PAUL: AccountView["owner"] = { kind: "user", userId: PAUL, userName: "Paul Durand" }

const BANQUE: AccountView = { id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d41", label: "Banque", connector: "crm", owner: A_LEA, mode: "reel", status: "active", secret: { fields: ["api_key"], updatedAt: "2026-11-02T09:00:00.000Z" }, settings: { region: "us" }, viewerLevel: "manage", description: null, lastProbe: null }
const AGENDA: AccountView = { id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d42", label: "Agenda de Paul", connector: "microsoft", owner: A_PAUL, mode: "reel", status: "active", secret: { fields: ["refresh_token"], updatedAt: "2026-10-16T09:00:00.000Z" }, viewerLevel: "read", description: null, lastProbe: null }
const MAIL_VENTES: AccountView = { id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d43", label: "Mail Ventes", connector: "mail", owner: { kind: "team", teamName: "Ventes" }, mode: "simule", status: "active", viewerLevel: "write", description: null, lastProbe: null }

const PARTAGES_DE_BANQUE = {
  general: null,
  rules: [
    { id: "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c01", subject: { kind: "team" as const, id: FINANCE, name: "Finance" }, level: "read" as const },
    { id: "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c02", subject: { kind: "user" as const, id: PAUL, name: "Paul Durand" }, level: "write" as const },
  ],
}

const DONNEES: DonneesDesConnecteurs = {
  accounts: [BANQUE, AGENDA, MAIL_VENTES],
  connectors: [MAIL, CRM],
  formulaires: [FORMULAIRE_CRM, FORMULAIRE_MS],
  partages: { [BANQUE.id]: PARTAGES_DE_BANQUE },
  sujets: {
    equipes: [
      { id: VENTES, nom: "Ventes" },
      { id: FINANCE, nom: "Finance" },
    ],
    personnes: [
      { id: LEA, nom: "Léa Bernard" },
      { id: PAUL, nom: "Paul Durand" },
      { id: "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c03", nom: "Nadia Finet" },
    ],
  },
  proprietaires: { user: true, org: false, teams: [] },
}
const EQUIPES = [
  { id: FINANCE, name: "Finance" },
  { id: VENTES, name: "Ventes" },
]
/** Qui administre crée pour l'organisation et pour chaque équipe. */
const ADMINISTRE: Partial<DonneesDesConnecteurs> = { administration: { impacts: {} }, proprietaires: { user: true, org: true, teams: EQUIPES } }

const fetchMock = vi.fn<typeof fetch>()
const rafraichir = vi.fn()
const naviguer = vi.fn()

function reponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

function Lien({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return <a {...props}>{children}</a>
}

type Rendu = { vue?: Partial<NonNullable<EcranConnecteursProps["vue"]>>; moi?: string; consentement?: EcranConnecteursProps["consentement"] }

function ecran(donnees: Partial<DonneesDesConnecteurs> | { error: string }, { vue, moi = LEA, consentement }: Rendu) {
  const resultat = "error" in donnees ? donnees : { data: { ...DONNEES, ...donnees } }
  return (
    <ContexteDeLHote.Provider value={{ Lien, chemin: ICI, naviguer }}>
      <ContexteDeRafraichissement.Provider value={rafraichir}>
        <EcranConnecteurs resultat={resultat} moi={moi} vue={{ filtre: "all", q: "", compte: null, ...vue }} Lien={Lien} ici={ICI} consentement={consentement} />
      </ContexteDeRafraichissement.Provider>
    </ContexteDeLHote.Provider>
  )
}

const rendre = (donnees: Partial<DonneesDesConnecteurs> | { error: string } = {}, rendu: Rendu = {}) => render(ecran(donnees, rendu))

/** Les envois partis vers l'API, dans l'ordre : l'adresse, la méthode et le corps. */
const envois = () =>
  fetchMock.mock.calls.map(([url, init]) => ({ url, methode: init?.method, corps: init?.body === undefined ? undefined : JSON.parse(String(init.body)) }))

const ligneDe = (libelle: string) => {
  const ligne = screen.getByRole("link", { name: libelle }).closest("tr")
  if (!ligne) throw new Error(`ligne « ${libelle} » introuvable`)
  return within(ligne)
}

/** Ce que fait le navigateur, et pas jsdom, d'un contrôle devenu inerte : le focus tombe sur `<body>`. */
function perdreLeFocus() {
  const relais = document.body.appendChild(document.createElement("button"))
  relais.focus()
  relais.remove()
}

const detailDe = (compte: AccountView) => within(screen.getByRole("dialog", { name: compte.label }))

/** Les groupes de fonctions du détail d'un compte, par le nom de leur ligne repliable. */
const groupesDe = (compte: AccountView) => [...screen.getByRole("dialog", { name: compte.label }).querySelectorAll("summary[aria-label]")].map((ligne) => ligne.getAttribute("aria-label"))

beforeAll(simulerLesDialogues)

beforeEach(() => {
  fetchMock.mockReset()
  rafraichir.mockReset()
  naviguer.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("EcranConnecteurs, the list", () => {
  it("should show a member one list: their own account, the one another shares with them and their team's, each with its tool, its access, its state in a word and one gesture at most", () => {
    rendre()
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Connecteurs")
    expect(screen.getByText("Les outils que votre assistant IA (Claude, ChatGPT, Mistral…) peut utiliser pour vous.")).toBeInTheDocument()

    const banque = ligneDe("Banque")
    expect(banque.getByRole("link", { name: "Banque" })).toHaveAccessibleDescription("Crm Pro")
    expect(banque.getByText("Équipe Finance +1")).toBeInTheDocument()
    expect(banque.getByText("Non testé")).toBeInTheDocument()
    expect(banque.queryByRole("button")).toBeNull()

    const agenda = ligneDe("Agenda de Paul")
    expect(agenda.getByRole("link", { name: "Agenda de Paul" })).toHaveAccessibleDescription("Microsoft 365")
    expect(agenda.getByText("Partagé par Paul Durand")).toBeInTheDocument()
    expect(agenda.getByText("Lire")).toBeInTheDocument()

    const ventes = ligneDe("Mail Ventes")
    expect(ventes.getByRole("link", { name: "Mail Ventes" })).toHaveAccessibleDescription("mail")
    expect(ventes.getByText("Équipe Ventes")).toBeInTheDocument()
    expect(ventes.getByText("Lire et modifier")).toBeInTheDocument()

    // Aucun bandeau d'explication sous la liste (retiré le 15/12).
    expect(screen.queryByText(/c'est un outil \(votre messagerie/)).toBeNull()
    expect(screen.queryByText(/Il est privé tant que vous ne le partagez pas/)).toBeNull()
    // Un seul objet : ni liste d'outils, ni « Autorisé », ni les mots du moteur.
    expect(screen.queryByRole("region", { name: "Outils de l'organisation" })).toBeNull()
    expect(screen.queryByText(/Autorisé/)).toBeNull()
    expect(screen.queryByText(/secret|activ/i)).toBeNull()
  })

  it("should say « Privé » for an own account nobody shares, and open the detail of a line by its address, the view kept", () => {
    rendre({ partages: {} }, { vue: { filtre: "mine" } })
    expect(ligneDe("Banque").getByText("Privé")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Banque" })).toHaveAttribute("href", `${ICI}?filter=mine&connector=${BANQUE.id}`)
  })

  it("should count each filter on its pill and write the chosen one in the address; the search is always there and keeps the filter", () => {
    const { unmount } = rendre()
    const filtres = within(screen.getByRole("radiogroup", { name: "Filtrer les connecteurs" }))
    expect(filtres.getAllByRole("radio").map((filtre) => filtre.textContent)).toEqual(["Tous · 3", "À moi · 1", "Partagés avec moi · 2"])
    fireEvent.click(filtres.getByRole("radio", { name: "À moi · 1" }))
    expect(naviguer).toHaveBeenCalledWith(`${ICI}?filter=mine`)
    unmount()

    // La recherche s'offre dès la première ligne, comme sur la maquette.
    rendre({ accounts: [MAIL_VENTES] }, { vue: { filtre: "shared" } })
    const champ = screen.getByRole("searchbox", { name: "Rechercher un connecteur" })
    fireEvent.change(champ, { target: { value: "mail 3" } })
    fireEvent.submit(champ)
    expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?filter=shared&q=mail+3`)
  })

  it("should say a search without answer, keep the field, and offer to clear it, the filter kept", () => {
    rendre({}, { vue: { q: "introuvable", filtre: "mine" } })
    expect(screen.getByText("Aucun connecteur ne correspond à « introuvable ».")).toBeInTheDocument()
    expect(screen.getByRole("searchbox", { name: "Rechercher un connecteur" })).toHaveValue("introuvable")
    expect(screen.getByRole("link", { name: "Effacer la recherche" })).toHaveAttribute("href", `${ICI}?filter=mine`)
  })

  it("should offer the gesture of a state to whoever may make it: the key to enter leads to the detail, the owner reconnects, the others read whom to ask", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign })
    fetchMock.mockResolvedValue(reponse(200, { data: { url: "https://login.example.test/authorize?state=s" } }))
    const sansCle: AccountView = { ...BANQUE, secret: { fields: [], updatedAt: null } }
    const monAgenda: AccountView = { ...AGENDA, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d44", label: "Mon agenda", owner: A_LEA, status: "error", viewerLevel: "manage" }
    rendre({ accounts: [sansCle, monAgenda, { ...AGENDA, status: "error" }] })

    expect(ligneDe("Banque").getByText("À terminer")).toBeInTheDocument()
    expect(ligneDe("Banque").getByRole("link", { name: "Saisir la clé de Banque" })).toHaveAttribute("href", `${ICI}?connector=${BANQUE.id}`)
    const agenda = ligneDe("Agenda de Paul")
    expect(agenda.getByText("À reconnecter")).toBeInTheDocument()
    expect(agenda.getByText("Demandez à Paul Durand de le reconnecter.")).toBeInTheDocument()
    expect(agenda.queryByRole("button")).toBeNull()

    fireEvent.click(ligneDe("Mon agenda").getByRole("button", { name: "Reconnecter Mon agenda" }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://login.example.test/authorize?state=s"))
    expect(envois()).toEqual([{ url: "/api/platform/connector-consent", methode: "POST", corps: { connector: "microsoft", return_to: ICI } }])
    // Le geste de la ligne garde sa propre action ; un clic ailleurs sur la ligne, la cellule de l'état, ouvre le détail.
    expect(naviguer).not.toHaveBeenCalled()
    fireEvent.click(agenda.getByText("À reconnecter"))
    expect(naviguer).toHaveBeenCalledWith(`${ICI}?connector=${AGENDA.id}`)
  })

  it("should teach the empty page in three steps, offer to add a connector once, and open the sheet of a tool from its logo, the same for an administrator", () => {
    for (const donnees of [{ accounts: [] }, { accounts: [], connectors: [MAIL, CRM], ...ADMINISTRE }]) {
      const { unmount } = rendre(donnees)
      expect(screen.getByRole("heading", { level: 2, name: "Votre assistant IA n'a encore accès à aucun outil" })).toBeInTheDocument()
      expect(screen.getAllByRole("listitem").slice(0, 3).map((etape) => etape.textContent)).toEqual([
        expect.stringContaining("Choisissez un outil"),
        expect.stringContaining("Connectez votre compte"),
        expect.stringContaining("Demandez à votre assistant IA"),
      ])
      expect(screen.getAllByRole("button", { name: "Ajouter un connecteur" })).toHaveLength(1)
      expect(screen.queryByRole("table")).toBeNull()
      expect(screen.queryByRole("region", { name: "Outils de l'organisation" })).toBeNull()
      unmount()
    }
    rendre({ accounts: [] })
    fireEvent.click(within(screen.getByRole("list", { name: "Quelques outils" })).getByRole("button", { name: "Crm Pro" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    expect(fenetre.getByRole("heading", { name: "Crm Pro" })).toHaveFocus()
    fireEvent.click(fenetre.getByRole("button", { name: "Tous les outils" }))
    expect(fenetre.getByRole("heading", { name: "Choisir un outil" })).toHaveFocus()
  })

  it("should say a failed read in an alert, with a way to retry, and render a busy status while loading", () => {
    const { unmount } = rendre({ error: "Une erreur est survenue. Réessayez." })
    expect(screen.getByRole("alert")).toHaveTextContent("Les connecteurs n'ont pas pu être lus.Une erreur est survenue. Réessayez.")
    expect(screen.getByRole("link", { name: "Réessayer" })).toHaveAttribute("href", ICI)
    expect(screen.queryByRole("button", { name: "Ajouter un connecteur" })).toBeNull()
    unmount()
    render(<EcranConnecteursChargement />)
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true")
  })
})

describe("EcranConnecteurs, the detail of a connector", () => {
  it("should open the account of the address in a drawer: its tool, its state, who may use it, what the assistant may do by group and its connection; the close button and Escape lead back to the list", () => {
    rendre({}, { vue: { filtre: "mine", compte: BANQUE.id } })
    const detail = detailDe(BANQUE)
    expect(detail.getByText("Crm Pro · clé posée le 2 novembre 2026")).toBeInTheDocument()
    expect(detail.getByText("Non testé")).toBeInTheDocument()
    const acces = within(detail.getByRole("heading", { name: "Qui peut s'en servir" }).closest("section") ?? document.body)
    // Le champ et la liste, comme à l'ajout : ni bouton « Partager », ni phrase « Privé », le journal en lien à droite du titre.
    expect(acces.getByRole("combobox", { name: "Ajouter une personne ou une équipe" })).toBeInTheDocument()
    expect(acces.getByText("Propriétaire").closest(".oto-pop-row")).toHaveTextContent(/Léa Bernardvous.*Propriétaire$/)
    expect(acces.getAllByRole("listitem").map((ligne) => ligne.textContent)).toEqual([expect.stringContaining("Équipe Finance"), expect.stringContaining("Paul Durand")])
    expect(acces.getByRole("button", { name: "Journal des partages de Banque" })).toBeInTheDocument()
    expect(detail.queryByRole("button", { name: /^Partager/ })).toBeNull()
    expect(detail.queryByText(/^Privé/)).toBeNull()
    // « Remplacer la clé » à côté de « Tester », dans la bande d'état.
    const etat = within(detail.getByRole("group", { name: "État" }))
    expect([etat.getByRole("button", { name: "Remplacer la clé de Banque" }), etat.getByRole("button", { name: "Tester Banque" })]).toHaveLength(2)
    // Trois groupes repliés, leur nombre de fonctions ; seules les sensibles demandent l'accord.
    expect(groupesDe(BANQUE)).toEqual([
      "Lire. 2 fonctions, afficher la liste",
      "Créer et modifier. 1 fonction, afficher la liste",
      "Avec votre accord, il vous demande avant. 1 fonction, afficher la liste",
    ])
    expect(detail.getByText("crm.delete")).toBeInTheDocument()

    fireEvent.click(detail.getByRole("button", { name: "Fermer le détail" }))
    expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?filter=mine`)
    cleanup()
    rendre({}, { vue: { compte: BANQUE.id } })
    fireEvent(screen.getByRole("dialog", { name: "Banque" }), new Event("cancel", { cancelable: true }))
    expect(naviguer).toHaveBeenLastCalledWith(ICI)
  })

  it("should open nothing for an account the person does not see", () => {
    rendre({}, { vue: { compte: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d99" } })
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("should offer nothing reserved to who manages the account under that level, and say who manages it", () => {
    rendre({ accounts: [{ ...BANQUE, owner: A_PAUL, viewerLevel: "sensitive" }], partages: {} }, { vue: { compte: BANQUE.id } })
    const detail = detailDe(BANQUE)
    expect(detail.getByText("Géré par Paul Durand.")).toBeInTheDocument()
    expect(detail.getAllByRole("listitem")[1]).toHaveTextContent(/^.*Léa Bernard.*vous.*Tout, avec accord$/)
    expect(detail.queryByRole("heading", { name: "Arrêter" })).toBeNull()
    for (const geste of [/^Partager/, /^Gérer les accès/, /la clé/, /^Désactiver/, /^Journal des partages/, /^Tester/, /^Modifier le nom/, /^Bloquer/]) expect(detail.queryByRole("button", { name: geste })).toBeNull()
    cleanup()
    rendre({ accounts: [{ ...BANQUE, owner: A_PAUL, viewerLevel: "sensitive", status: "disabled" }], partages: {} }, { vue: { compte: BANQUE.id } })
    for (const geste of [/^Réactiver/, /la clé/, /^Tester/]) expect(detailDe(BANQUE).queryByRole("button", { name: geste })).toBeNull()
  })

  it("should show the translated description of the connector above the key to replace, and nothing without it", () => {
    const description = "Des relevés, avec votre clé. Vos demandes partent chez le fournisseur."
    for (const formulaires of [[{ ...FORMULAIRE_CRM, description }], [FORMULAIRE_CRM]]) {
      rendre({ formulaires }, { vue: { compte: BANQUE.id } })
      const detail = detailDe(BANQUE)
      expect(detail.queryByText(description)).toBeNull()
      fireEvent.click(detail.getByRole("button", { name: "Remplacer la clé de Banque" }))
      const lue = detail.queryByText(description)
      if ("description" in formulaires[0]) expect(lue!.compareDocumentPosition(detail.getByLabelText("Clé d'API")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      else expect(lue).toBeNull()
      cleanup()
    }
  })

  it("should replace the key in the drawer, never prefilling a secret field, and say a refusal in the form", async () => {
    fetchMock.mockResolvedValueOnce(reponse(400, { error: { code: "invalid_arguments", message: "server text" } })).mockResolvedValueOnce(reponse(200, { data: { account: { id: BANQUE.id } } }))
    rendre({}, { vue: { compte: BANQUE.id } })
    const detail = detailDe(BANQUE)
    expect(detail.queryByRole("form")).toBeNull()
    fireEvent.click(detail.getByRole("button", { name: "Remplacer la clé de Banque" }))
    const formulaire = within(detail.getByRole("form", { name: "Clé et réglages de Banque" }))
    expect(formulaire.getByLabelText("Clé d'API")).toHaveAttribute("type", "password")
    expect(formulaire.getByLabelText("Clé d'API")).toHaveValue("")
    fireEvent.change(formulaire.getByLabelText("Clé d'API"), { target: { value: "s3cr3t" } })
    fireEvent.click(formulaire.getByRole("button", { name: "Enregistrer" }))
    expect(await formulaire.findByRole("alert")).toBeInTheDocument()
    expect(rafraichir).not.toHaveBeenCalled()

    fireEvent.click(formulaire.getByRole("button", { name: "Enregistrer" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois()[1]).toEqual({ url: `/api/platform/admin/accounts/${BANQUE.id}/secret`, methode: "POST", corps: { secret: { api_key: "s3cr3t" } } })
    expect(screen.queryByDisplayValue("s3cr3t")).toBeNull()
  })

  it("should offer the key form open when the account waits for its key", () => {
    rendre({ accounts: [{ ...BANQUE, secret: { fields: [], updatedAt: null } }] }, { vue: { compte: BANQUE.id } })
    const detail = detailDe(BANQUE)
    expect(detail.getByText("À terminer")).toBeInTheDocument()
    expect(detail.getByRole("button", { name: "Saisir la clé de Banque" })).toHaveAttribute("aria-expanded", "true")
    expect(detail.getByRole("form", { name: "Clé et réglages de Banque" })).toBeInTheDocument()
    // Sans clé, rien à tester.
    expect(detail.queryByRole("button", { name: /^Tester/ })).toBeNull()
  })

  it("should disable the account after the question, which says it can be enabled again", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { account: { id: BANQUE.id } } }))
    rendre({}, { vue: { compte: BANQUE.id } })
    const detail = detailDe(BANQUE)
    fireEvent.click(detail.getByRole("button", { name: "Désactiver Banque" }))
    const question = "Désactiver « Banque » ? Aucun assistant ne pourra plus s'en servir, dès maintenant. Vous pourrez le réactiver."
    fireEvent.click(within(detail.getByRole("group", { name: question })).getByRole("button", { name: "Désactiver" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois()).toEqual([{ url: `/api/platform/admin/accounts/${BANQUE.id}/disable`, methode: "POST", corps: {} }])
    // La relecture emporte le bouton : le focus l'attend au titre de l'état, qui reste.
    expect(detail.getByRole("group", { name: "État" })).toHaveFocus()
  })

  it("should remind the person that a text is to accept, in the list and in the detail, the account still said to serve", () => {
    rendre({ accounts: [{ ...BANQUE, termsPending: true }] }, { vue: { compte: BANQUE.id } })
    expect(ligneDe("Banque").getByText(/Un texte est à accepter\.$/)).toBeInTheDocument()
    const detail = detailDe(BANQUE)
    expect(detail.getByText("Votre compte continue de servir, et vous n'aurez rien à reconnecter.")).toBeInTheDocument()
    expect(detail.getByRole("link", { name: "Lire et accepter" })).toHaveAttribute("href", `/connect/${BANQUE.connector}?space=me`)
    expect(detail.getByRole("button", { name: /^Désactiver/ })).toBeInTheDocument()
    // Une clé se partage comme avant : seul un compte rattaché attend l'accord.
    expect(detail.queryByText(/ne se partage pas davantage/)).toBeNull()
    cleanup()
    rendre({ accounts: [{ ...BANQUE, termsPending: true, neverShared: true }] }, { vue: { compte: BANQUE.id } })
    expect(detailDe(BANQUE).queryByText(/ne se partage pas davantage/)).toBeNull()
  })

  it("should enable a disabled account again without a question, keeping its key form, and say a refusal by its reason", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { account: BANQUE } }))
    rendre({ accounts: [{ ...BANQUE, status: "disabled" }] }, { vue: { compte: BANQUE.id } })
    expect(ligneDe("Banque").getByText("Désactivé")).toBeInTheDocument()
    const detail = detailDe(BANQUE)
    expect(detail.queryByRole("button", { name: /^Désactiver/ })).toBeNull()
    expect(detail.getByRole("button", { name: "Remplacer la clé de Banque" })).toBeInTheDocument()
    fireEvent.click(detail.getByRole("button", { name: "Réactiver Banque" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois()).toEqual([{ url: `/api/platform/admin/accounts/${BANQUE.id}/enable`, methode: "POST", corps: {} }])
    expect(detail.getByRole("group", { name: "État" })).toHaveFocus()

    fetchMock.mockImplementation(async () => reponse(403, { error: { code: "not_enabled", details: { reason: "closed", administrators: [{ name: "Claire Morel" }] } } }))
    fireEvent.click(detail.getByRole("button", { name: "Réactiver Banque" }))
    expect(await detail.findByText("Cet outil a été bloqué pour l'organisation par un administrateur. Un administrateur peut le débloquer.")).toBeInTheDocument()

    // Un compte d'un service à sièges, sans siège valide de sa personne.
    fetchMock.mockImplementation(async () => reponse(403, { error: { code: "forbidden", details: { reason: "seat_required", refusal: "seat_required" } } }))
    fireEvent.click(detail.getByRole("button", { name: "Réactiver Banque" }))
    expect(await detail.findByText("Aucun siège ne vous est attribué pour ce service dans cette organisation. Demandez-en un à un administrateur.")).toBeInTheDocument()
    expect(detail.queryByText(/Une erreur est survenue/)).toBeNull()

    // Un texte à accepter d'abord : on va à sa page, rien ne se dit ici.
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign })
    const page = "https://acme.example.test/connect/banque?space=me"
    fetchMock.mockImplementation(async () => reponse(403, { error: { code: "forbidden", details: { reason: "terms_required", refusal: "terms_required", url: page } } }))
    fireEvent.click(detail.getByRole("button", { name: "Réactiver Banque" }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith(page))
    expect(detail.queryByText(/Aucun siège ne vous est attribué|Une erreur est survenue/)).toBeNull()
  })

  it("should test a connector for who manages it, say a failed test and too many tests, and offer no test under that level", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { probe: { at: "2026-11-14T09:00:00.000Z", healthy: false, code: "credential_rejected", reason: "Crm refused the key. (key_rejected)", balance: null } } }))
    const { unmount } = rendre({}, { vue: { compte: BANQUE.id } })
    const detail = detailDe(BANQUE)
    fireEvent.click(detail.getByRole("button", { name: "Tester Banque" }))
    expect(await detail.findByText("Le service a refusé la clé.")).toBeInTheDocument()
    expect(rafraichir).toHaveBeenCalledTimes(1)
    expect(envois()).toEqual([{ url: `/api/platform/admin/accounts/${BANQUE.id}/probe`, methode: "POST", corps: {} }])

    fetchMock.mockImplementation(async () => reponse(429, { error: { code: "rate_limited", details: { retry_after_s: 12 } } }))
    fireEvent.click(detail.getByRole("button", { name: "Tester Banque" }))
    expect(await detail.findByText("Trop de tests : réessayez dans 12 secondes.")).toBeInTheDocument()
    expect(rafraichir).toHaveBeenCalledTimes(1)
    unmount()

    rendre({}, { vue: { compte: AGENDA.id } })
    expect(detailDe(AGENDA).queryByRole("button", { name: /^Tester/ })).toBeNull()
  })

  it("should say the last test kept on the account: its failure with the reason of the engine, and that a tool has no automatic test", () => {
    const teste: AccountView = { ...BANQUE, lastProbe: { at: "2026-11-14T09:00:00.000Z", healthy: false, code: "unreachable", reason: "Crm is unreachable.", balance: null } }
    const { unmount } = rendre({ accounts: [teste] }, { vue: { compte: BANQUE.id } })
    expect(ligneDe("Banque").getByText("Test en échec")).toBeInTheDocument()
    // La raison se dit en français par le code du moteur ; sa phrase reste lisible, repliée.
    expect(detailDe(BANQUE).getByText("· le service est injoignable. Testé le 14 novembre 2026.")).toBeInTheDocument()
    expect(detailDe(BANQUE).getByText("Crm is unreachable.")).toBeInTheDocument()
    unmount()

    // Désactivé, l'état ne dit pas le test : sa raison reste lisible dans le détail.
    const desactive = rendre({ accounts: [{ ...teste, status: "disabled" }] }, { vue: { compte: BANQUE.id } })
    expect(ligneDe("Banque").getByText("Désactivé")).toBeInTheDocument()
    expect(detailDe(BANQUE).getByText("Crm is unreachable.")).toBeInTheDocument()
    desactive.unmount()

    rendre({ formulaires: [{ ...FORMULAIRE_CRM, probe: { available: false, balance: false } }] }, { vue: { compte: BANQUE.id } })
    const detail = detailDe(BANQUE)
    expect(detail.queryByRole("button", { name: /^Tester/ })).toBeNull()
    expect(detail.getByText("Pas de test automatique pour cet outil : essayez-le dans votre assistant IA.")).toBeInTheDocument()
  })

  it("should rename and describe a connector for who manages it, warn that the old name is forgotten, and say a name already taken", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { account: BANQUE } }))
    rendre({ accounts: [{ ...BANQUE, description: "Les relevés du compte courant" }, AGENDA] }, { vue: { compte: BANQUE.id } })
    // La description remplace le nom de l'outil sous le libellé, et se lit dans le détail.
    expect(screen.getByRole("link", { name: "Banque" })).toHaveAccessibleDescription("Les relevés du compte courant")
    const detail = detailDe(BANQUE)
    fireEvent.click(detail.getByRole("button", { name: "Modifier le nom de Banque" }))
    const formulaire = within(detail.getByRole("form", { name: "Nom et description de Banque" }))
    expect(formulaire.getByText("L'ancien nom ne sera plus reconnu par votre assistant IA.")).toBeInTheDocument()
    fireEvent.change(formulaire.getByLabelText("Nom"), { target: { value: "Banque pro" } })
    fireEvent.change(formulaire.getByLabelText("Description (facultatif)"), { target: { value: "" } })
    fireEvent.click(formulaire.getByRole("button", { name: "Enregistrer" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois()).toEqual([{ url: `/api/platform/admin/accounts/${BANQUE.id}`, methode: "PATCH", corps: { label: "Banque pro", description: null } }])
    expect(detail.getByText("Nom et description enregistrés.")).toBeInTheDocument()
    // La saisie repliée emportait le focus : il revient au bouton qui l'a ouverte.
    expect(detail.getByRole("button", { name: "Modifier le nom de Banque" })).toHaveFocus()

    fetchMock.mockImplementation(async () => reponse(409, { error: { code: "conflict", details: { reason: "label_taken" } } }))
    fireEvent.click(detail.getByRole("button", { name: "Modifier le nom de Banque" }))
    const repris = within(detail.getByRole("form", { name: "Nom et description de Banque" }))
    fireEvent.change(repris.getByLabelText("Nom"), { target: { value: "Agenda" } })
    fireEvent.click(repris.getByRole("button", { name: "Enregistrer" }))
    expect(await repris.findByText("Un connecteur du même propriétaire porte déjà ce nom.")).toBeInTheDocument()
  })

  it("should read the share journal on opening, and say each share in the words of the levels", async () => {
    fetchMock.mockResolvedValue(
      reponse(200, {
        data: {
          label: "Banque",
          events: [
            { at: "2026-10-18T09:12:00.000Z", action: "removed", subject: { kind: "user", name: "Paul Durand" }, level: "read", previous: null, by: { name: "Léa Bernard" } },
            { at: "2026-10-17T08:00:00.000Z", action: "set", subject: { kind: "team", name: "Support" }, level: "write", previous: "read", by: { name: null } },
            { at: "2026-10-16T08:00:00.000Z", action: "set", subject: { kind: "org", name: null }, level: "sensitive", previous: null, by: null },
          ],
        },
      }),
    )
    rendre({}, { vue: { compte: BANQUE.id } })
    fireEvent.click(detailDe(BANQUE).getByRole("button", { name: "Journal des partages de Banque" }))
    const journal = await screen.findByRole("list", { name: "Journal des partages de Banque" })
    expect(within(journal).getAllByRole("listitem").map((ligne) => ligne.textContent)).toEqual([
      expect.stringMatching(/^18 octobre 2026 à \d\d:12 · Léa Bernard a retiré le partage à Paul Durand \(Lire\)$/),
      expect.stringMatching(/^17 octobre 2026 à \d\d:00 · Une personne qui n'est plus membre a partagé à l'équipe Support \(Lire et modifier, avant : Lire\)$/),
      expect.stringMatching(/^16 octobre 2026 à \d\d:00 · Hors session a partagé à toute l'organisation \(Tout, avec accord\)$/),
    ])
    expect(envois()).toEqual([{ url: `/api/platform/admin/accounts/${BANQUE.id}/share-journal`, methode: "GET", corps: undefined }])
  })
})

describe("EcranConnecteurs, sharing a connector", () => {
  /** « Qui peut s'en servir » du détail de `compte` : le champ et la liste, sans dialogue. */
  const ouvrir = (compte: AccountView = BANQUE) => within(detailDe(compte).getByRole("heading", { name: "Qui peut s'en servir" }).closest("section") ?? document.body)

  it("should show the field and the shares read in the detail, with what the engine does of a personal account", () => {
    rendre({}, { vue: { compte: BANQUE.id } })
    const panneau = ouvrir()
    expect(within(panneau.getByRole("list", { name: "Personnes et équipes ajoutées" })).getAllByRole("listitem").map((ligne) => ligne.textContent)).toEqual([
      expect.stringContaining("Équipe Finance"),
      expect.stringContaining("Paul Durand"),
    ])
    expect(libellesDesChoix(panneau.getByLabelText("Accès de Paul Durand"))).toEqual(["Lire", "Lire et modifier", "Tout, avec accord", "Retirer l'accès"])
    expect(panneau.getByText("Les personnes ajoutées s'en serviront en le nommant ; la clé reste cachée.")).toBeInTheDocument()
    expect(panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" })).toBeInTheDocument()
  })

  it("should say that the assistant of the members uses a team account without naming it", () => {
    const dEquipe: AccountView = { ...MAIL_VENTES, viewerLevel: "manage" }
    rendre({ accounts: [dEquipe], partages: { [dEquipe.id]: { general: null, rules: [] } } }, { vue: { compte: dEquipe.id } })
    expect(ouvrir(dEquipe).getByText("Les membres de Ventes s'en servent sans le nommer ; la clé reste cachée.")).toBeInTheDocument()
  })

  it("should propose the teams and the people that answer a name, never the owner of a personal account nor a subject already added, and add the chosen one in read only", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { rule: {} } }))
    rendre({}, { vue: { compte: BANQUE.id } })
    const panneau = ouvrir()
    const champ = panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" })
    fireEvent.change(champ, { target: { value: "e" } })
    // « e » est dans Ventes, Finance, Léa Bernard, Nadia Finet : Finance est déjà ajoutée, Léa possède le compte.
    const proposes = panneau.getAllByRole("option")
    expect(proposes).toHaveLength(2)
    expect(proposes[0]).toHaveAccessibleName("Équipe Ventes")
    expect(proposes[1]).toHaveAccessibleName("Nadia Finet")
    fireEvent.change(champ, { target: { value: "ventes" } })
    fireEvent.click(panneau.getByRole("option", { name: "Équipe Ventes" }))

    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois()).toEqual([{ url: "/api/platform/admin/account-rules", methode: "POST", corps: { accountId: BANQUE.id, subject: { kind: "team", id: VENTES }, level: "read" } }])
    expect(panneau.getByRole("status")).toHaveTextContent("Équipe Ventes : lire.")
  })

  it("should change the level of a line, never offering the management to who does not administer, and remove an access without a further question", async () => {
    // Une réponse neuve par appel : le corps d'une `Response` ne se lit qu'une fois.
    fetchMock.mockImplementation(async () => reponse(200, { data: {} }))
    rendre({}, { vue: { compte: BANQUE.id } })
    const panneau = ouvrir()
    choisirDansLaListe(panneau.getByLabelText("Accès de Équipe Finance"), "Tout, avec accord")
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    choisirDansLaListe(panneau.getByLabelText("Accès de Paul Durand"), "Retirer l'accès")
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(2))
    expect(envois()).toEqual([
      { url: "/api/platform/admin/account-rules", methode: "POST", corps: { accountId: BANQUE.id, subject: { kind: "team", id: FINANCE }, level: "sensitive" } },
      { url: `/api/platform/admin/account-rules/${PARTAGES_DE_BANQUE.rules[1].id}`, methode: "DELETE", corps: undefined },
    ])
    await waitFor(() => expect(screen.getByRole("heading", { name: "Qui peut s'en servir" })).toHaveFocus())
  })

  it("should open the connector to the whole organisation from its link, then remove its access from its line", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: {} }))
    const { rerender } = rendre({}, { vue: { compte: BANQUE.id } })
    const panneau = ouvrir()
    // Sans accès de toute l'organisation, pas de ligne « Aucun accès » : le lien qui l'ouvre.
    expect(panneau.queryByLabelText("Accès de toute l'organisation")).toBeNull()
    fireEvent.click(panneau.getByRole("button", { name: "Ouvrir à toute l'organisation" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))

    const general = { id: "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c09", level: "read" as const }
    rerender(ecran({ partages: { [BANQUE.id]: { ...PARTAGES_DE_BANQUE, general } } }, { vue: { compte: BANQUE.id } }))
    expect(panneau.queryByRole("button", { name: "Ouvrir à toute l'organisation" })).toBeNull()
    expect(libellesDesChoix(panneau.getByLabelText("Accès de toute l'organisation"))).toEqual(["Lire", "Lire et modifier", "Tout, avec accord", "Retirer l'accès"])
    choisirDansLaListe(panneau.getByLabelText("Accès de toute l'organisation"), "Retirer l'accès")
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(2))
    expect(envois()).toEqual([
      { url: "/api/platform/admin/account-rules", methode: "POST", corps: { accountId: BANQUE.id, subject: { kind: "org" }, level: "read" } },
      { url: `/api/platform/admin/account-rules/${general.id}`, methode: "DELETE", corps: undefined },
    ])
  })

  it("should give the focus to the state of the detail when the person lowers their own management and the panel leaves with the re-read", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: {} }))
    const dePaul: AccountView = { ...BANQUE, owner: A_PAUL }
    const maRegle = { id: "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c07", subject: { kind: "user" as const, id: LEA, name: "Léa Bernard" }, level: "manage" as const }
    const { rerender } = rendre({ accounts: [dePaul], partages: { [BANQUE.id]: { general: null, rules: [maRegle] } } }, { vue: { compte: BANQUE.id } })
    const panneau = ouvrir()
    expect(libellesDesChoix(panneau.getByLabelText("Accès de Léa Bernard"))).toEqual(["Gestion", "Lire", "Lire et modifier", "Tout, avec accord", "Retirer l'accès"])
    choisirDansLaListe(panneau.getByLabelText("Accès de Léa Bernard"), "Lire")
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))

    // La relecture : elle ne gère plus le compte, ni champ ni niveaux à changer.
    rerender(ecran({ accounts: [{ ...dePaul, viewerLevel: "read" }], partages: {} }, { vue: { compte: BANQUE.id } }))
    expect(detailDe(BANQUE).queryByRole("combobox", { name: "Ajouter une personne ou une équipe" })).toBeNull()
    await waitFor(() => expect(detailDe(BANQUE).getByRole("group", { name: "État" })).toHaveFocus())
  })

  it("should say a refusal of the service and keep the level served", async () => {
    fetchMock.mockResolvedValue(reponse(403, { error: { code: "forbidden", message: "server text" } }))
    rendre({}, { vue: { compte: BANQUE.id } })
    const panneau = ouvrir()
    choisirDansLaListe(panneau.getByLabelText("Accès de Paul Durand"), "Lire")
    expect(await panneau.findByRole("alert")).toHaveTextContent("Seule une personne qui gère ce connecteur peut le partager.")
    expect(panneau.getByLabelText("Accès de Paul Durand")).toHaveTextContent("Lire et modifier")
    expect(rafraichir).not.toHaveBeenCalled()
  })
})

describe("EcranConnecteurs, the owner of a team or organisation connector", () => {
  const ouvrir = (compte: AccountView) => within(detailDe(compte).getByRole("heading", { name: "Qui peut s'en servir" }).closest("section") ?? document.body)
  const DE_VENTES: AccountView = { ...MAIL_VENTES, owner: { kind: "team", teamId: VENTES, teamName: "Ventes" }, viewerLevel: "manage" }
  const DE_L_ORGANISATION: AccountView = { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d44", label: "Crm de l'organisation", owner: { kind: "org" } }
  const regle = (id: string, subject: { kind: "team" | "user"; id: string; name: string }, level: "read" | "write" | "sensitive") => ({ id: `9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c${id}`, subject, level })
  const VENTES_SUJET = { kind: "team" as const, id: VENTES, name: "Ventes" }
  const PAUL_SUJET = { kind: "user" as const, id: PAUL, name: "Paul Durand" }
  /** Le texte de chaque ligne du panneau : le propriétaire, toute l'organisation ouverte, les ajoutés. */
  const lignes = (panneau: ReturnType<typeof within>) => panneau.getAllByText((_: string, element: Element | null) => element?.classList.contains("oto-pop-row") ?? false).map((ligne: HTMLElement) => ligne.textContent)

  beforeEach(() => {
    fetchMock.mockImplementation(async () => reponse(200, { data: {} }))
  })

  it("should show a team owner once, the level of its members on its line, whether its rule is at the default, absent or of another level; changing it poses the rule, back to the default rewrites it at that level", async () => {
    // La règle de l'équipe propriétaire à son défaut (« Tout, avec accord »), que la fiche d'ajout pose toujours : une seule ligne.
    const auDefaut = regle("11", VENTES_SUJET, "sensitive")
    rendre({ accounts: [DE_VENTES], partages: { [DE_VENTES.id]: { general: null, rules: [auDefaut] } } }, { vue: { compte: DE_VENTES.id } })
    let panneau = ouvrir(DE_VENTES)
    expect(lignes(panneau)).toEqual([expect.stringMatching(/^Équipe Ventes· Propriétaire.*Tout, avec accord/)])
    expect(panneau.queryByRole("list", { name: "Personnes et équipes ajoutées" })).toBeNull()
    expect(panneau.getByLabelText("Accès des membres de Ventes")).toHaveTextContent("Tout, avec accord")
    expect(libellesDesChoix(panneau.getByLabelText("Accès des membres de Ventes"))).toEqual(["Lire", "Lire et modifier", "Tout, avec accord"])
    expect(panneau.getByText("Les membres de Ventes s'en servent sans le nommer ; la clé reste cachée.")).toBeInTheDocument()
    // L'équipe propriétaire ne se propose pas au champ : son niveau se règle sur sa ligne.
    fireEvent.change(panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" }), { target: { value: "ventes" } })
    expect(panneau.queryByRole("option", { name: "Équipe Ventes" })).toBeNull()
    choisirDansLaListe(panneau.getByLabelText("Accès des membres de Ventes"), "Lire")
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(panneau.getByRole("status")).toHaveTextContent("Équipe Ventes : lire.")
    cleanup()

    // Sans règle : le défaut ; le même niveau ne pose rien, un autre pose la règle.
    rendre({ accounts: [DE_VENTES], partages: { [DE_VENTES.id]: { general: null, rules: [] } } }, { vue: { compte: DE_VENTES.id } })
    panneau = ouvrir(DE_VENTES)
    expect(lignes(panneau)).toEqual([expect.stringMatching(/^Équipe Ventes· Propriétaire.*Tout, avec accord/)])
    choisirDansLaListe(panneau.getByLabelText("Accès des membres de Ventes"), "Tout, avec accord")
    choisirDansLaListe(panneau.getByLabelText("Accès des membres de Ventes"), "Lire et modifier")
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(2))
    cleanup()

    // Une règle d'un autre niveau : son niveau sur la ligne, les autres ajoutés dessous ; revenir au défaut la réécrit à ce
    // niveau, sans la retirer : la règle d'une autre équipe qui viserait un de ses membres l'emporterait sur le défaut.
    const lire = regle("12", VENTES_SUJET, "read")
    rendre({ accounts: [DE_VENTES], partages: { [DE_VENTES.id]: { general: null, rules: [lire, regle("13", PAUL_SUJET, "write")] } } }, { vue: { compte: DE_VENTES.id } })
    panneau = ouvrir(DE_VENTES)
    expect(lignes(panneau)).toEqual([expect.stringMatching(/^Équipe Ventes· Propriétaire.*Lire$/), expect.stringMatching(/Paul Durand.*Lire et modifier$/)])
    choisirDansLaListe(panneau.getByLabelText("Accès des membres de Ventes"), "Tout, avec accord")
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(3))

    expect(envois()).toEqual([
      { url: "/api/platform/admin/account-rules", methode: "POST", corps: { accountId: DE_VENTES.id, subject: { kind: "team", id: VENTES }, level: "read" } },
      { url: "/api/platform/admin/account-rules", methode: "POST", corps: { accountId: DE_VENTES.id, subject: { kind: "team", id: VENTES }, level: "write" } },
      { url: "/api/platform/admin/account-rules", methode: "POST", corps: { accountId: DE_VENTES.id, subject: { kind: "team", id: VENTES }, level: "sensitive" } },
    ])
  })

  it("should warn before the management goes to the whole organisation, from either line, saying of a hosted account that only its person shares it, send nothing on cancel, and ask nothing for another subject", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: {} }))
    const general = { id: "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c23", level: "read" as const }
    const commun = "Chaque membre pourra partager ce compte avec d'autres et retirer leurs partages."
    const heberge = "Chaque membre pourra retirer les partages de ce compte ; seule la personne du compte pourra le partager."
    const cas = [
      { compte: BANQUE, ligne: "Accès de toute l'organisation", partages: { ...PARTAGES_DE_BANQUE, general }, texte: commun },
      { compte: { ...BANQUE, ownerOnlyShare: true as const }, ligne: "Accès de toute l'organisation", partages: { ...PARTAGES_DE_BANQUE, general }, texte: heberge },
      { compte: DE_L_ORGANISATION, ligne: "Accès des membres de l'organisation", partages: { general: null, rules: PARTAGES_DE_BANQUE.rules }, texte: commun },
    ]
    for (const { compte, ligne, partages, texte } of cas) {
      fetchMock.mockClear()
      rafraichir.mockClear()
      rendre({ ...ADMINISTRE, accounts: [compte], partages: { [compte.id]: partages } }, { vue: { compte: compte.id } })
      const panneau = ouvrir(compte)
      panneau.getByLabelText(ligne).focus()
      choisirDansLaListe(panneau.getByLabelText(ligne), "Gestion")
      const question = async () => within(await screen.findByRole("alertdialog", { name: "Partager ce compte ?" }))
      expect((await question()).getByText(texte)).toBeInTheDocument()
      expect(envois()).toEqual([])
      perdreLeFocus()
      fireEvent.click((await question()).getByRole("button", { name: "Annuler" }))
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
      await waitFor(() => expect(panneau.getByLabelText(ligne)).toHaveFocus())
      expect(envois()).toEqual([])
      await waitFor(() => expect(panneau.getByLabelText(ligne)).toHaveTextContent(/^Lire$/))

      choisirDansLaListe(panneau.getByLabelText(ligne), "Gestion")
      fireEvent.click((await question()).getByRole("button", { name: "Partager" }))
      await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
      choisirDansLaListe(panneau.getByLabelText("Accès de Équipe Finance"), "Gestion")
      await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(2))
      expect(screen.queryByRole("alertdialog")).toBeNull()
      expect(envois().map(({ corps }) => corps)).toEqual([
        { accountId: compte.id, subject: { kind: "org" }, level: "manage" },
        { accountId: compte.id, subject: { kind: "team", id: FINANCE }, level: "manage" },
      ])
      cleanup()
    }
  })

  it("should merge the line of the whole organisation into the owner's for an organisation connector, its rule read as the level of the members", async () => {
    const redondante = { id: "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c21", level: "read" as const }
    rendre({ ...ADMINISTRE, accounts: [DE_L_ORGANISATION], partages: { [DE_L_ORGANISATION.id]: { general: redondante, rules: [] } } }, { vue: { compte: DE_L_ORGANISATION.id } })
    let panneau = ouvrir(DE_L_ORGANISATION)
    expect(lignes(panneau)).toEqual([expect.stringMatching(/^Toute l'organisation· Propriétaire.*Lire$/)])
    expect(panneau.queryByLabelText("Accès de toute l'organisation")).toBeNull()
    expect(panneau.queryByRole("button", { name: "Ouvrir à toute l'organisation" })).toBeNull()
    // Un administrateur accorde aussi la gestion ; jamais « Retirer l'accès » sur la ligne du propriétaire.
    expect(libellesDesChoix(panneau.getByLabelText("Accès des membres de l'organisation"))).toEqual(["Lire", "Lire et modifier", "Tout, avec accord", "Gestion"])
    choisirDansLaListe(panneau.getByLabelText("Accès des membres de l'organisation"), "Lire et modifier")
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    cleanup()

    // Sans règle : « Lire », le défaut de l'organisation propriétaire ; une règle d'un autre niveau revient au défaut en partant.
    rendre({ ...ADMINISTRE, accounts: [DE_L_ORGANISATION], partages: { [DE_L_ORGANISATION.id]: { general: null, rules: [] } } }, { vue: { compte: DE_L_ORGANISATION.id } })
    expect(ouvrir(DE_L_ORGANISATION).getByLabelText("Accès des membres de l'organisation")).toHaveTextContent("Lire")
    cleanup()
    const ecrire = { id: "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c22", level: "write" as const }
    rendre({ ...ADMINISTRE, accounts: [DE_L_ORGANISATION], partages: { [DE_L_ORGANISATION.id]: { general: ecrire, rules: [] } } }, { vue: { compte: DE_L_ORGANISATION.id } })
    panneau = ouvrir(DE_L_ORGANISATION)
    expect(lignes(panneau)).toEqual([expect.stringMatching(/^Toute l'organisation· Propriétaire.*Lire et modifier$/)])
    choisirDansLaListe(panneau.getByLabelText("Accès des membres de l'organisation"), "Lire")
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(2))

    expect(envois()).toEqual([
      { url: "/api/platform/admin/account-rules", methode: "POST", corps: { accountId: DE_L_ORGANISATION.id, subject: { kind: "org" }, level: "write" } },
      { url: `/api/platform/admin/account-rules/${ecrire.id}`, methode: "DELETE", corps: undefined },
    ])
  })

  it("should keep a personal connector shared to two teams as it was: its person owner, « vous » for her, then one line per team, nothing twice", () => {
    const partages = { general: null, rules: [regle("31", { kind: "team", id: FINANCE, name: "Finance" }, "read"), regle("32", VENTES_SUJET, "read")] }
    rendre({ partages: { [BANQUE.id]: partages } }, { vue: { compte: BANQUE.id } })
    const panneau = ouvrir(BANQUE)
    expect(lignes(panneau)).toEqual([expect.stringMatching(/Léa Bernardvous.*Propriétaire$/), expect.stringMatching(/^Équipe Finance.*Lire$/), expect.stringMatching(/^Équipe Ventes.*Lire$/)])
    expect(panneau.queryByLabelText(/^Accès des membres/)).toBeNull()
    expect(panneau.getByText("Les personnes ajoutées s'en serviront en le nommant ; la clé reste cachée.")).toBeInTheDocument()
  })

  it("should say under the name who added a team or organisation connector and when, by first name with the avatar of the members list, a person who left without avatar, and nothing when unknown or for a personal connector", () => {
    const le15 = "2026-12-15T10:00:00.000Z"
    type Dit = { texte: string; avatar: string | null; soi: boolean } | null
    const cas: [AccountView, Dit][] = [
      [{ ...DE_VENTES, createdAt: le15, createdBy: { userId: PAUL, name: "Paul Durand" } }, { texte: "Ajouté par Paul le 15 décembre 2026", avatar: "Paul Durand", soi: false }],
      [{ ...DE_L_ORGANISATION, createdAt: le15, createdBy: { userId: LEA, name: "Léa Bernard" } }, { texte: "Ajouté par vous le 15 décembre 2026", avatar: "Léa Bernard", soi: true }],
      [{ ...DE_VENTES, createdAt: le15, createdBy: { userId: PAUL, name: null } }, { texte: "Ajouté par une personne qui n'est plus membre le 15 décembre 2026", avatar: null, soi: false }],
      [{ ...DE_VENTES, createdAt: le15, createdBy: null }, null],
      [{ ...BANQUE, createdAt: le15, createdBy: { userId: LEA, name: "Léa Bernard" } }, null],
    ]
    const dits = cas.map(([compte]): Dit => {
      rendre({ accounts: [compte], partages: {} }, { vue: { compte: compte.id } })
      const ligne = detailDe(compte).queryByText(/^Ajouté par/)
      // Le texte de la ligne, sans les initiales de l'avatar, que le lecteur d'écran ne lit pas (`aria-hidden`).
      const texte = Array.from(ligne?.childNodes ?? []).filter((noeud) => noeud.nodeType === Node.TEXT_NODE).map((noeud) => noeud.textContent).join("").replace(/\s+/g, " ").trim()
      const avatar = ligne?.querySelector(".oto-avatar") ?? null
      const dit = ligne ? { texte, avatar: avatar?.getAttribute("title") ?? null, soi: avatar?.hasAttribute("data-self") ?? false } : null
      cleanup()
      return dit
    })
    expect(dits).toEqual(cas.map(([, attendu]) => attendu))
    // Jamais d'adresse : l'annuaire ne sert que le nom.
    expect(dits.some((dit) => dit?.texte.includes("@"))).toBe(false)
  })
})

describe("EcranConnecteurs, adding a connector", () => {
  const MS: OrgConnector = { ...CRM, connector: "microsoft", label: "Microsoft 365", functions: [] }
  const CREE = "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d60"
  // Une clé de test composée à l'exécution : aucun faux secret en littéral.
  const CLE = ["cle", "de", "test"].join("-")
  const SAINE = { healthy: true, code: null, reason: null, balance: null }

  /** Les réponses de l'API par méthode et ressource ; une route inattendue lève. */
  const parRoute = (routes: Record<string, () => Response>) =>
    fetchMock.mockImplementation(async (url, init) => {
      const route = `${init?.method ?? "GET"} ${String(url).replace("/api/platform/", "")}`
      if (!Object.hasOwn(routes, route)) throw new Error(`route inattendue : ${route}`)
      return routes[route]()
    })

  const ouvrirLaFenetre = () => {
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    return within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
  }

  /** Le nom d'une carte : son texte sans sa tuile, cachée aux lecteurs d'écran, ni ce qu'elle dit dessous. */
  const nomDe = (carte: HTMLElement) => {
    const copie = carte.cloneNode(true)
    if (!(copie instanceof HTMLElement)) return null
    copie.querySelectorAll('[aria-hidden="true"], .oto-caption, [role="img"]').forEach((cache) => cache.remove())
    return copie.textContent
  }

  /** Les noms des cartes ouvertes du catalogue, dans l'ordre, sans les gestes de gouvernance. */
  const cartes = (fenetre: ReturnType<typeof within>) =>
    within(fenetre.getAllByRole("list")[0])
      .getAllByRole("button")
      .filter((bouton) => !/^Bloquer/.test(bouton.getAttribute("aria-label") ?? ""))
      .map(nomDe)

  /** La carte d'un outil, par le début de son nom : la carte dit aussi ses fonctions. */
  const carte = (fenetre: ReturnType<typeof within>, nom: string) => fenetre.getByRole("button", { name: new RegExp(`^${nom}`) })

  it("should show a member the tools they may add for themselves, never how a tool connects, and connect an account at the third party", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign })
    fetchMock.mockResolvedValue(reponse(200, { data: { url: "https://login.example.test/authorize?state=s" } }))
    rendre({ connectors: [MAIL, CRM, MS] })
    const fenetre = ouvrirLaFenetre()
    // « mail », sans formulaire, ne se crée que pour l'organisation ou une équipe : un membre ne le voit pas.
    expect(cartes(fenetre)).toEqual(["Crm Pro", "Microsoft 365"])
    fireEvent.click(fenetre.getByRole("button", { name: "Microsoft 365" }))
    expect(fenetre.getByRole("heading", { name: "Microsoft 365" })).toHaveFocus()
    expect(fenetre.queryByRole("form")).toBeNull()
    fireEvent.click(fenetre.getByRole("button", { name: "Connecter mon compte Microsoft 365" }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://login.example.test/authorize?state=s"))
    expect(envois()).toEqual([{ url: "/api/platform/connector-consent", methode: "POST", corps: { connector: "microsoft", return_to: ICI } }])
    fireEvent.click(fenetre.getByRole("button", { name: "Tous les outils" }))
    expect(fenetre.getByRole("heading", { name: "Choisir un outil" })).toHaveFocus()
  })

  it("should lead to the page of the text from the sheet of a tool whose text the person has not accepted, whatever the way it connects, and take nothing there", () => {
    const aAccepter = (formulaire: ConnectorAccountForm) => ({ ...formulaire, agreement: true as const })
    rendre({ connectors: [CRM, MS], formulaires: [aAccepter(FORMULAIRE_CRM), aAccepter(FORMULAIRE_MS)] })
    const fenetre = ouvrirLaFenetre()
    for (const nom of ["Microsoft 365", "Crm Pro"]) {
      fireEvent.click(carte(fenetre, nom))
      expect(fenetre.getByRole("link", { name: "Continuer" })).toHaveAttribute("href", `/connect/${nom === "Crm Pro" ? "crm" : "microsoft"}?space=me`)
      expect(fenetre.queryByRole("textbox")).toBeNull()
      expect(fenetre.queryByRole("button", { name: /^Connecter mon compte/ })).toBeNull()
      fireEvent.click(fenetre.getByRole("button", { name: "Tous les outils" }))
    }
  })

  it("should say each named refusal of the departure to the third party, never the generic sentence", async () => {
    const refus = [
      { erreur: { code: "upstream_error" }, phrase: "Le service tiers n'a pas pu terminer la connexion. Réessayez plus tard." },
      { erreur: { code: "not_enabled" }, phrase: "La connexion à ce service n'est pas configurée sur cette application." },
      {
        erreur: { code: "not_enabled", details: { reason: "host_closed" } },
        phrase: "Ce service n'est pas ouvert à votre organisation sur cette application. Demandez-le à l'équipe qui la gère.",
      },
      {
        erreur: { code: "not_enabled", details: { reason: "closed", administrators: [{ name: "Claire Morel" }] } },
        phrase: "Cet outil a été bloqué pour l'organisation par un administrateur. Un administrateur peut le débloquer : Claire Morel.",
      },
      {
        erreur: { code: "forbidden", details: { reason: "seat_required", refusal: "seat_required", administrators: [{ name: "Claire Morel" }, { name: "Ada Martin" }] } },
        phrase: "Aucun siège ne vous est attribué pour ce service dans cette organisation. Demandez-en un à un administrateur : Claire Morel, Ada Martin.",
      },
      {
        erreur: { code: "forbidden", details: { reason: "seat_required" } },
        phrase: "Aucun siège ne vous est attribué pour ce service dans cette organisation. Demandez-en un à un administrateur.",
      },
    ]
    for (const { erreur, phrase } of refus) {
      fetchMock.mockResolvedValue(reponse(erreur.code === "upstream_error" ? 502 : 403, { error: erreur }))
      const { unmount } = rendre({ connectors: [MAIL, CRM, MS] })
      const fenetre = ouvrirLaFenetre()
      fireEvent.click(fenetre.getByRole("button", { name: "Microsoft 365" }))
      fireEvent.click(fenetre.getByRole("button", { name: "Connecter mon compte Microsoft 365" }))
      expect(await fenetre.findByText(phrase)).toBeInTheDocument()
      expect(fenetre.queryByText(/Une erreur est survenue/)).toBeNull()
      unmount()
    }
  })

  it("should say so to a member who can add nothing, and put a tool blocked by an administrator at the bottom, greyed, saying by whom and whom to ask", () => {
    const { unmount } = rendre({ connectors: [MAIL] })
    expect(ouvrirLaFenetre().getByText("Aucun outil à ajouter pour l'instant. Un administrateur peut ajouter un connecteur et le partager avec vous.")).toBeInTheDocument()
    unmount()
    rendre({ connectors: [{ ...CRM, state: "inactive", closedBy: { userId: "user-claire", name: "Claire Morel" } }, MS] })
    const fenetre = ouvrirLaFenetre()
    expect(cartes(fenetre)).toEqual(["Microsoft 365"])
    const bloques = within(fenetre.getByRole("region", { name: "Bloqués pour l'organisation" }))
    expect(bloques.getByText("Bloqué par Claire Morel. Demandez à un administrateur si vous en avez besoin.")).toBeInTheDocument()
    expect(bloques.queryByRole("button")).toBeNull()
    expect(fenetre.queryByRole("button", { name: /^Bloquer/ })).toBeNull()
  })

  it("should say a search of the catalogue without answer, and where to ask for a missing tool", () => {
    rendre()
    const fenetre = ouvrirLaFenetre()
    fireEvent.change(fenetre.getByRole("searchbox", { name: "Rechercher un outil" }), { target: { value: "introuvable" } })
    expect(fenetre.getByRole("status")).toHaveTextContent("Aucun outil ne correspond à « introuvable ».Un outil manque ? Dites-le à un administrateur de l'organisation.")
  })

  it("should carry the buttons of the sheet in the fixed foot of the window, whatever the way the tool connects", () => {
    rendre({ connectors: [CRM, MS] })
    const fenetre = ouvrirLaFenetre()
    for (const [outil, bouton] of [["Crm Pro", "Ajouter le connecteur"], ["Microsoft 365", "Connecter mon compte Microsoft 365"]]) {
      fireEvent.click(carte(fenetre, outil))
      expect(fenetre.getByRole("button", { name: bouton }).closest("footer")).toHaveClass("oto-dialog-foot")
      fireEvent.click(fenetre.getByRole("button", { name: "Tous les outils" }))
      expect(fenetre.queryByRole("button", { name: bouton })).toBeNull()
    }
  })

  it("should keep the buttons of the sheet under it out of the window", () => {
    render(
      <section aria-label="Fiche">
        <PiedDeLaFiche>
          <button type="button">Ajouter</button>
        </PiedDeLaFiche>
      </section>,
    )
    expect(within(screen.getByRole("region", { name: "Fiche" })).getByRole("button", { name: "Ajouter" })).toBeInTheDocument()
  })

  it("should let a member add a key connector: the key tested once complete, then the account, its key, its description and its test, the key never shown again", async () => {
    parRoute({
      "POST admin/connectors/crm/probe": () => reponse(200, { data: { probe: SAINE } }),
      "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "Crm Pro" } } }),
      [`POST admin/accounts/${CREE}/secret`]: () => reponse(200, { data: { account: { id: CREE } } }),
      [`POST admin/accounts/${CREE}/probe`]: () => reponse(200, { data: { probe: { ...SAINE, at: "2026-11-14T09:00:00.000Z" } } }),
    })
    rendre({ accounts: [AGENDA] })
    const fenetre = ouvrirLaFenetre()
    fireEvent.click(carte(fenetre, "Crm Pro"))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Crm Pro" }))
    // Plus de choix du propriétaire : sans partage, le connecteur est à lui, et le nom proposé le dit.
    expect(formulaire.queryByLabelText("Propriétaire")).toBeNull()
    expect(formulaire.getByLabelText("Nom")).toHaveValue("Crm Pro de Léa")
    expect(formulaire.getByText("C'est ce nom que vous direz à votre assistant IA.")).toBeInTheDocument()
    expect(formulaire.getByRole("heading", { name: "Ce que votre assistant IA pourra faire" })).toBeInTheDocument()
    const cle = formulaire.getByLabelText("Clé d'API")
    // Sans clé, la sortie d'un champ ne teste rien.
    fireEvent.blur(cle)
    expect(envois()).toEqual([])
    // Une frappe ne teste rien : la clé part à la sortie du champ.
    fireEvent.change(cle, { target: { value: CLE } })
    expect(envois()).toEqual([])
    // « Ajouter » aussitôt sorti du champ, le test encore en cours : la même clé ne part pas deux fois.
    fireEvent.blur(cle)
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?connector=${CREE}`))
    expect(envois()).toEqual([
      { url: "/api/platform/admin/connectors/crm/probe", methode: "POST", corps: { fields: { api_key: CLE }, settings: { region: "us" } } },
      { url: "/api/platform/admin/accounts", methode: "POST", corps: { connector: "crm", owner_kind: "user", label: "Crm Pro de Léa", mode: "reel" } },
      { url: `/api/platform/admin/accounts/${CREE}/secret`, methode: "POST", corps: { secret: { api_key: CLE }, settings: { region: "us" } } },
      { url: `/api/platform/admin/accounts/${CREE}/probe`, methode: "POST", corps: {} },
    ])
    expect(rafraichir).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("dialog", { name: "Ajouter un connecteur" })).toBeNull()
    expect(screen.queryByDisplayValue(CLE)).toBeNull()
  })

  it("should ask « Ajouter quand même ? » after a failed test, create only from that question and only for the key that failed, and show the name to change when it is already taken, the entry kept", async () => {
    const creation = vi.fn(() => reponse(409, { error: { code: "conflict", details: { reason: "label_taken" } } }))
    const sonde = vi.fn(() => reponse(200, { data: { probe: { healthy: false, code: "credential_rejected", reason: "Crm refused the key. (key_rejected)", balance: null } } }))
    parRoute({ "POST admin/connectors/crm/probe": sonde, "POST admin/accounts": creation })
    rendre({ accounts: [AGENDA] })
    const fenetre = ouvrirLaFenetre()
    fireEvent.click(carte(fenetre, "Crm Pro"))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Crm Pro" }))
    fireEvent.change(formulaire.getByLabelText("Clé d'API"), { target: { value: CLE } })
    // « Ajouter » sans être sorti du champ : la clé se teste d'abord, et son échec pose la question au lieu de créer.
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    const question = within(await formulaire.findByRole("group", { name: "Ajouter quand même ?" }))
    expect(formulaire.getByText("Crm refused the key. (key_rejected)")).toBeInTheDocument()
    // « Ajouter » de nouveau, un double clic par exemple : toujours rien de créé, et la même clé ne se reteste pas.
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(screen.getByRole("button", { name: "Ajouter le connecteur" })).toBeEnabled())
    expect([sonde.mock.calls.length, creation.mock.calls.length]).toEqual([1, 0])
    // Une autre clé, saisie sans sortir du champ : « Ajouter quand même » la teste, et ne crée rien sur son échec.
    fireEvent.change(formulaire.getByLabelText("Clé d'API"), { target: { value: `${CLE}-2` } })
    fireEvent.click(question.getByRole("button", { name: "Ajouter quand même" }))
    await waitFor(() => expect(sonde).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole("button", { name: "Ajouter le connecteur" })).toBeEnabled())
    expect(creation).not.toHaveBeenCalled()
    fireEvent.click(within(formulaire.getByRole("group", { name: "Ajouter quand même ?" })).getByRole("button", { name: "Ajouter quand même" }))
    expect(await formulaire.findByText("Un connecteur du même propriétaire porte déjà ce nom.")).toBeInTheDocument()
    await waitFor(() => expect(formulaire.getByLabelText("Nom")).toHaveFocus())
    expect([sonde.mock.calls.length, creation.mock.calls.length]).toEqual([2, 1])
    expect(formulaire.getByLabelText("Clé d'API")).toHaveValue(`${CLE}-2`)
    expect(naviguer).not.toHaveBeenCalled()
  })

  it("should say what is left to finish when a step fails after the account is created, with its reason, then open the detail", async () => {
    parRoute({
      "POST admin/connectors/crm/probe": () => reponse(200, { data: { probe: SAINE } }),
      "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "Crm Pro" } } }),
      [`POST admin/accounts/${CREE}/secret`]: () => reponse(400, { error: { code: "invalid_arguments" } }),
    })
    rendre()
    const fenetre = ouvrirLaFenetre()
    fireEvent.click(carte(fenetre, "Crm Pro"))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Crm Pro" }))
    fireEvent.change(formulaire.getByLabelText("Clé d'API"), { target: { value: CLE } })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    expect(await fenetre.findByText("« Crm Pro » est ajouté, mais il reste à terminer.")).toHaveFocus()
    expect(fenetre.getByText("Sa clé n'est pas posée : Certaines valeurs sont invalides.")).toBeInTheDocument()
    // La clé n'est pas posée : le compte ne se teste pas, et la saisie de la clé a quitté le document.
    expect(envois().map((envoi) => envoi.url)).not.toContain(`/api/platform/admin/accounts/${CREE}/probe`)
    expect(screen.queryByDisplayValue(CLE)).toBeNull()
    expect(naviguer).not.toHaveBeenCalled()
    fireEvent.click(fenetre.getByRole("button", { name: "Ouvrir le connecteur" }))
    expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?connector=${CREE}`)
  })

  it("should not test the key of a tool without a probe, and say it", async () => {
    parRoute({
      "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "Crm Pro" } } }),
      [`POST admin/accounts/${CREE}/secret`]: () => reponse(200, { data: { account: { id: CREE } } }),
    })
    rendre({ formulaires: [{ ...FORMULAIRE_CRM, probe: { available: false, balance: false } }] })
    const fenetre = ouvrirLaFenetre()
    fireEvent.click(carte(fenetre, "Crm Pro"))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Crm Pro" }))
    expect(formulaire.getByText("Pas de test automatique pour cet outil : essayez-le dans votre assistant IA.")).toBeInTheDocument()
    fireEvent.change(formulaire.getByLabelText("Clé d'API"), { target: { value: CLE } })
    fireEvent.blur(formulaire.getByLabelText("Clé d'API"))
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(naviguer).toHaveBeenCalledTimes(1))
    expect(envois().map((envoi) => envoi.url)).toEqual(["/api/platform/admin/accounts", `/api/platform/admin/accounts/${CREE}/secret`])
  })

  it("should not test before the addition a key that a test would spend, say why, test the account once added, and keep « Tester » on it", async () => {
    parRoute({
      "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "Crm Pro" } } }),
      [`POST admin/accounts/${CREE}/secret`]: () => reponse(200, { data: { account: { id: CREE } } }),
      [`POST admin/accounts/${CREE}/probe`]: () => reponse(200, { data: { probe: { ...SAINE, at: "2026-11-14T09:00:00.000Z" } } }),
    })
    const formulaires: ConnectorAccountForm[] = [{ ...FORMULAIRE_CRM, probe: { available: true, balance: false, accountOnly: true } }]
    const { unmount } = rendre({ formulaires })
    const fenetre = ouvrirLaFenetre()
    fireEvent.click(carte(fenetre, "Crm Pro"))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Crm Pro" }))
    expect(formulaire.getByText("Pas de test avant l'ajout : il pourrait rendre inutilisable le jeton que vous saisissez. Le connecteur se teste une fois ajouté.")).toBeInTheDocument()
    fireEvent.change(formulaire.getByLabelText("Clé d'API"), { target: { value: CLE } })
    fireEvent.blur(formulaire.getByLabelText("Clé d'API"))
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(naviguer).toHaveBeenCalledTimes(1))
    expect(envois().map((envoi) => envoi.url)).toEqual(["/api/platform/admin/accounts", `/api/platform/admin/accounts/${CREE}/secret`, `/api/platform/admin/accounts/${CREE}/probe`])
    unmount()
    rendre({ formulaires }, { vue: { compte: BANQUE.id } })
    expect(screen.getByRole("button", { name: "Tester Banque" })).toBeInTheDocument()
  })

  it("should let an administrator give the connector of a tool without a form to a team by sharing it to that team alone, never to themselves", async () => {
    // « mail » n'a pas de formulaire : son compte se crée au mode que le connecteur admet, simulé, pour l'organisation ou une équipe.
    parRoute({ "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "mail · Finance" } } }), "POST admin/account-rules": () => reponse(201, { data: { rule: {} } }) })
    rendre({ connectors: [MAIL, CRM, MS], ...ADMINISTRE })
    const fenetre = ouvrirLaFenetre()
    expect(cartes(fenetre)).toEqual(["Crm Pro", "mail", "Microsoft 365"])
    fireEvent.click(carte(fenetre, "mail"))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter mail" }))
    // Il ne se porte pas par une personne : il part ouvert à toute l'organisation, sans ligne « Propriétaire ».
    expect(formulaire.queryByText("Propriétaire")).toBeNull()
    expect(formulaire.getByLabelText("Nom")).toHaveValue("mail de l'organisation")
    choisirDansLaListe(formulaire.getByLabelText("Accès de toute l'organisation"), "Retirer l'accès")
    fireEvent.change(formulaire.getByRole("combobox", { name: "Ajouter une personne ou une équipe" }), { target: { value: "finance" } })
    fireEvent.click(formulaire.getByRole("option", { name: "Équipe Finance" }))
    expect(formulaire.getByLabelText("Nom")).toHaveValue("mail · Finance")
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?connector=${CREE}`))
    expect(envois().map((envoi) => envoi.corps)).toEqual([
      { connector: "mail", owner_kind: "team", team_id: FINANCE, label: "mail · Finance", mode: "simule" },
      { accountId: CREE, subject: { kind: "team", id: FINANCE }, level: "read" },
    ])
  })

  it("should let a team lead give a connector to the team they lead, its line carrying the level, never the organisation", async () => {
    parRoute({ "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "mail · Finance" } } }), "POST admin/account-rules": () => reponse(201, { data: { rule: {} } }) })
    rendre({ connectors: [MAIL, CRM], proprietaires: { user: true, org: false, teams: [{ id: FINANCE, name: "Finance" }] } })
    const fenetre = ouvrirLaFenetre()
    expect(cartes(fenetre)).toEqual(["Crm Pro", "mail"])

    // « mail » ne se porte que par une équipe ou l'organisation : l'équipe qu'il dirige, d'emblée, avec son niveau.
    fireEvent.click(carte(fenetre, "mail"))
    const pourLEquipe = within(fenetre.getByRole("form", { name: "Ajouter mail" }))
    expect(pourLEquipe.queryByText("Propriétaire")).toBeNull()
    expect(pourLEquipe.getByLabelText("Accès de Équipe Finance")).toHaveTextContent("Lire")
    expect(pourLEquipe.getByText("C'est ce nom que l'équipe dira à son assistant.")).toBeInTheDocument()
    expect(pourLEquipe.getByText("Les membres de Finance s'en serviront sans le nommer ; il reste si vous partez.")).toBeInTheDocument()
    expect(pourLEquipe.getByRole("button", { name: "Ouvrir à toute l'organisation" })).toHaveAttribute("aria-disabled", "true")
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?connector=${CREE}`))
    expect(envois().map((envoi) => envoi.corps)).toEqual([
      { connector: "mail", owner_kind: "team", team_id: FINANCE, label: "mail · Finance", mode: "simule" },
      { accountId: CREE, subject: { kind: "team", id: FINANCE }, level: "read" },
    ])
  })

  it("should decide the owner by the share: the organisation opened by an administrator, the one team they endow, and theirs for two teams; the proposed name follows until the person types one", async () => {
    parRoute({
      "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "Ma compta" } } }),
      [`POST admin/accounts/${CREE}/secret`]: () => reponse(200, { data: { account: { id: CREE } } }),
      "POST admin/account-rules": () => reponse(201, { data: { rule: {} } }),
    })
    // L'organisation porte déjà deux connecteurs Crm Pro : le suivant prend le rang 3.
    const DE_L_ORGANISATION = [
      { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d81", label: "Crm Pro · Mortier & Co", owner: { kind: "org" as const } },
      { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d82", label: "Crm Pro · Filiale", owner: { kind: "org" as const } },
    ]
    rendre({ ...ADMINISTRE, accounts: [AGENDA, ...DE_L_ORGANISATION], organisation: "Mortier & Co", formulaires: [{ ...FORMULAIRE_CRM, fields: [], probe: { available: false, balance: false } }] })
    const fenetre = ouvrirLaFenetre()
    fireEvent.click(carte(fenetre, "Crm Pro"))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Crm Pro" }))
    const panneau = within(formulaire.getByRole("region", { name: "Qui pourra s'en servir" }))
    const nom = formulaire.getByLabelText("Nom")
    const ajouter = (cherche: string, option: string) => {
      fireEvent.change(panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" }), { target: { value: cherche } })
      fireEvent.click(panneau.getByRole("option", { name: option }))
    }
    expect(panneau.getByText("Propriétaire").closest(".oto-pop-row")).toHaveTextContent(/Léa Bernardvous.*Propriétaire$/)

    ajouter("toute", "Toute l'organisation")
    expect(panneau.queryByText("Propriétaire")).toBeNull()
    expect(nom).toHaveValue("Crm Pro · Mortier & Co (3)")
    expect(formulaire.getByText("L'organisation en a déjà 2. Remplacez « (3) » par ce qui les distingue, par exemple « Crm Pro · Filiale ABC ».")).toBeInTheDocument()
    expect(panneau.getByText("Les membres de l'organisation s'en serviront sans le nommer ; il reste si vous partez.")).toBeInTheDocument()

    choisirDansLaListe(panneau.getByLabelText("Accès de toute l'organisation"), "Retirer l'accès")
    ajouter("ventes", "Équipe Ventes")
    expect(nom).toHaveValue("Crm Pro · Ventes")
    expect(panneau.getByText("Les membres de Ventes s'en serviront sans le nommer ; il reste si vous partez.")).toBeInTheDocument()

    // Deux équipes : le moteur n'admet qu'une équipe propriétaire ; le connecteur reste le sien, partagé aux deux.
    ajouter("finance", "Équipe Finance")
    expect(nom).toHaveValue("Crm Pro de Léa")
    expect(panneau.getByText("Le connecteur reste le vôtre : les membres de Ventes et de Finance s'en serviront en le nommant ; il cessera de servir si vous quittez l'organisation.")).toBeInTheDocument()

    fireEvent.change(nom, { target: { value: "Ma compta" } })
    choisirDansLaListe(panneau.getByLabelText("Accès de Équipe Finance"), "Retirer l'accès")
    expect(nom).toHaveValue("Ma compta")
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?connector=${CREE}`))
    expect(envois().filter(({ url }) => !String(url).endsWith("/secret")).map(({ corps }) => corps)).toEqual([
      { connector: "crm", owner_kind: "team", team_id: VENTES, label: "Ma compta", mode: "reel" },
      { accountId: CREE, subject: { kind: "team", id: VENTES }, level: "read" },
    ])
  })

  it("should always pose the rule of the owner team, at its default too, and that of the owner organisation only above its default", async () => {
    const regles = async (partager: (panneau: ReturnType<typeof within>) => void) => {
      fetchMock.mockReset()
      naviguer.mockReset()
      parRoute({
        "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "Crm Pro" } } }),
        [`POST admin/accounts/${CREE}/secret`]: () => reponse(200, { data: { account: { id: CREE } } }),
        "POST admin/account-rules": () => reponse(201, { data: { rule: {} } }),
      })
      rendre({ ...ADMINISTRE, formulaires: [{ ...FORMULAIRE_CRM, fields: [], probe: { available: false, balance: false } }] })
      fireEvent.click(carte(ouvrirLaFenetre(), "Crm Pro"))
      const formulaire = within(screen.getByRole("form", { name: "Ajouter Crm Pro" }))
      partager(within(formulaire.getByRole("region", { name: "Qui pourra s'en servir" })))
      fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
      await waitFor(() => expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?connector=${CREE}`))
      const poses = envois()
        .filter(({ url }) => String(url).endsWith("account-rules"))
        .map(({ corps }) => corps)
      cleanup()
      return poses
    }
    const ajouterDans = (panneau: ReturnType<typeof within>, cherche: string, option: string) => {
      fireEvent.change(panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" }), { target: { value: cherche } })
      fireEvent.click(panneau.getByRole("option", { name: option }))
    }
    const cas = {
      // L'équipe propriétaire à « Tout, avec accord », son défaut : sa règle part quand même. Sans elle, un membre d'une
      // autre équipe à qui le connecteur est partagé n'aurait que le niveau de cette autre équipe (`accountLevelOf`).
      equipeAuDefaut: await regles((panneau) => {
        ajouterDans(panneau, "ventes", "Équipe Ventes")
        choisirDansLaListe(panneau.getByLabelText("Accès de Équipe Ventes"), "Tout, avec accord")
      }),
      // L'organisation propriétaire à « Lire », son défaut : aucune règle ; une personne ajoutée garde la sienne.
      organisationAuDefaut: await regles((panneau) => {
        ajouterDans(panneau, "toute", "Toute l'organisation")
        ajouterDans(panneau, "nadia", "Nadia Finet")
      }),
      organisationAuDessus: await regles((panneau) => {
        ajouterDans(panneau, "toute", "Toute l'organisation")
        choisirDansLaListe(panneau.getByLabelText("Accès de toute l'organisation"), "Lire et modifier")
      }),
    }
    expect(cas).toEqual({
      equipeAuDefaut: [{ accountId: CREE, subject: { kind: "team", id: VENTES }, level: "sensitive" }],
      organisationAuDefaut: [{ accountId: CREE, subject: { kind: "user", id: "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c03" }, level: "read" }],
      organisationAuDessus: [{ accountId: CREE, subject: { kind: "org" }, level: "write" }],
    })
  })

  it("should warn before posing the management of the whole organisation chosen in the sheet, create nothing on cancel and give the focus back, then ask once", async () => {
    parRoute({
      "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "Crm Pro" } } }),
      [`POST admin/accounts/${CREE}/secret`]: () => reponse(200, { data: { account: { id: CREE } } }),
      "POST admin/account-rules": () => reponse(201, { data: { rule: {} } }),
    })
    rendre({ ...ADMINISTRE, formulaires: [{ ...FORMULAIRE_CRM, fields: [], probe: { available: false, balance: false } }] })
    fireEvent.click(carte(ouvrirLaFenetre(), "Crm Pro"))
    const panneau = within(within(screen.getByRole("form", { name: "Ajouter Crm Pro" })).getByRole("region", { name: "Qui pourra s'en servir" }))
    fireEvent.click(panneau.getByRole("button", { name: "Ouvrir à toute l'organisation" }))
    choisirDansLaListe(panneau.getByLabelText("Accès de toute l'organisation"), "Gestion")
    const ajouter = screen.getByRole("button", { name: "Ajouter le connecteur" })
    ajouter.focus()
    fireEvent.click(ajouter)
    const question = within(await screen.findByRole("alertdialog", { name: "Partager ce compte ?" }))
    expect(question.getByText("Chaque membre pourra partager ce compte avec d'autres et retirer leurs partages.")).toBeInTheDocument()
    expect(envois()).toEqual([])
    perdreLeFocus()
    fireEvent.click(question.getByRole("button", { name: "Annuler" }))
    await waitFor(() => expect(ajouter).toHaveFocus())
    expect(screen.getByRole("form", { name: "Ajouter Crm Pro" })).toBeInTheDocument()
    expect(envois()).toEqual([])
    expect(naviguer).not.toHaveBeenCalled()

    fireEvent.click(ajouter)
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "Partager ce compte ?" })).getByRole("button", { name: "Partager" }))
    await waitFor(() => expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?connector=${CREE}`))
    expect(screen.queryByRole("alertdialog")).toBeNull()
    expect(envois().filter(({ url }) => String(url).endsWith("account-rules"))).toHaveLength(1)
  })

  it("should share a key connector from its sheet: the subjects added with their level and the whole organisation, posed after its creation", async () => {
    parRoute({
      "POST admin/accounts": () => reponse(201, { data: { account: { id: CREE, label: "Crm Pro" } } }),
      [`POST admin/accounts/${CREE}/secret`]: () => reponse(200, { data: { account: { id: CREE } } }),
      "POST admin/account-rules": () => reponse(201, { data: { rule: {} } }),
    })
    rendre({ accounts: [AGENDA], formulaires: [{ ...FORMULAIRE_CRM, fields: [], probe: { available: false, balance: false } }] })
    const fenetre = ouvrirLaFenetre()
    fireEvent.click(carte(fenetre, "Crm Pro"))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Crm Pro" }))
    const panneau = within(formulaire.getByRole("region", { name: "Qui pourra s'en servir" }))
    // Le propriétaire en tête : la personne, jamais proposée à elle-même ; « vous » sur la ligne de son nom.
    expect(panneau.getByText("Propriétaire").closest(".oto-pop-row")).toHaveTextContent(/Léa Bernardvous.*Propriétaire$/)
    expect(panneau.getByText("Vous pourrez le partager plus tard.")).toBeInTheDocument()
    // Un membre ne donne pas le connecteur à toute l'organisation : le lien reste grisé, et l'infobulle dit pourquoi.
    const lien = panneau.getByRole("button", { name: "Ouvrir à toute l'organisation" })
    expect(lien).toHaveAttribute("aria-disabled", "true")
    fireEvent.focus(lien)
    expect(screen.getByRole("tooltip")).toHaveTextContent("Seul un administrateur peut le donner à toute l'organisation")
    fireEvent.click(lien)
    expect(panneau.queryByLabelText("Accès de toute l'organisation")).toBeNull()
    // Le champ propose aussi l'organisation et les équipes ; ce qu'il ne peut pas donner, grisé, sa raison lue et dite au clavier.
    const champ = panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" })
    fireEvent.change(champ, { target: { value: "toute" } })
    const organisation = panneau.getByRole("option", { name: "Toute l'organisation" })
    expect(organisation).toHaveAttribute("aria-disabled", "true")
    expect(organisation).toHaveAccessibleDescription("Seul un administrateur peut le donner à toute l'organisation")
    fireEvent.change(champ, { target: { value: "ventes" } })
    const ventes = panneau.getByRole("option", { name: "Équipe Ventes" })
    expect(ventes).toHaveAccessibleDescription("Seul le responsable de l'équipe ou un administrateur peut le donner à l'équipe")
    fireEvent.keyDown(champ, { key: "ArrowDown" })
    expect(within(ventes).getByText("Seul le responsable de l'équipe ou un administrateur peut le donner à l'équipe")).not.toHaveClass("oto-sr-only")
    fireEvent.keyDown(champ, { key: "Enter" })
    fireEvent.click(ventes)
    expect(panneau.queryByLabelText("Accès de Équipe Ventes")).toBeNull()
    fireEvent.change(champ, { target: { value: "nadia" } })
    fireEvent.click(panneau.getByRole("option", { name: "Nadia Finet" }))
    choisirDansLaListe(panneau.getByLabelText("Accès de Nadia Finet"), "Lire et modifier")
    // Partagé à une personne : le connecteur reste le sien, nommé.
    expect(panneau.getByText("Propriétaire")).toBeInTheDocument()
    expect(formulaire.getByLabelText("Nom")).toHaveValue("Crm Pro de Léa")
    expect(panneau.getByText("Nadia s'en servira en le nommant.")).toBeInTheDocument()
    expect(envois()).toEqual([])
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?connector=${CREE}`))
    expect(envois().filter(({ url }) => String(url).endsWith("admin/accounts")).map(({ corps }) => corps.owner_kind)).toEqual(["user"])
    expect(envois().filter(({ url }) => String(url).endsWith("account-rules")).map(({ corps }) => corps)).toEqual([
      { accountId: CREE, subject: { kind: "user", id: "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c03" }, level: "write" },
    ])
  })

  it("should say the outcome of a return from the third party, never the text of the address", () => {
    const { unmount } = rendre({}, { consentement: issueDuConsentement({ consent: "connected", account: "Votre compte est suspendu, appelez le 01 23 45 67 89" }) })
    expect(screen.getByRole("status")).toHaveTextContent("Le compte est connecté.")
    expect(document.body.textContent).not.toContain("appelez")
    unmount()
    rendre({}, { consentement: issueDuConsentement({ hosted: "failed", reason: "expired" }) })
    expect(screen.getByRole("alert")).toHaveTextContent("Cette demande de connexion a expiré. Recommencez.")
    cleanup()
    // Sans siège valide d'un service à sièges, au retour du branchement.
    rendre({}, { consentement: issueDuConsentement({ hosted: "failed", reason: "seat_required" }) })
    expect(screen.getByRole("alert")).toHaveTextContent("Aucun siège ne vous est attribué pour ce service dans cette organisation. Demandez-en un à un administrateur.")
    expect(document.body.textContent).not.toContain("Une erreur est survenue")
    expect(issueDuConsentement({ q: "x" })).toBeUndefined()
  })
})

describe("EcranConnecteurs, several connectors of one tool", () => {
  const BANQUE_2: AccountView = { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d45", label: "Banque 2" }
  const SAIN = { at: "2026-11-14T09:00:00.000Z", healthy: true, code: null, reason: null, balance: null }

  it("should keep the card of a tool the person already uses open, count hers that passed a test, and ask a name and a description only for a further one", async () => {
    const CREE = "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d61"
    fetchMock.mockImplementation(async (url, init) => {
      const route = `${init?.method} ${String(url).replace("/api/platform/", "")}`
      if (route === "POST admin/accounts") return reponse(201, { data: { account: { id: CREE, label: "Crm Pro 4" } } })
      return reponse(200, { data: { account: { id: CREE } } })
    })
    // « Agenda de Paul » ne compte pas, ni « Banque 3 », jamais testée : « Connecté » attend un test réussi à soi.
    const BANQUE_3: AccountView = { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d47", label: "Banque 3" }
    rendre({ accounts: [{ ...BANQUE, lastProbe: SAIN }, { ...BANQUE_2, lastProbe: SAIN }, BANQUE_3, AGENDA], formulaires: [{ ...FORMULAIRE_CRM, probe: { available: false, balance: false } }] })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    const crm = fenetre.getByRole("button", { name: /^Crm Pro/ })
    expect(within(crm).getByRole("img", { name: "Connecté : 2 connecteurs à vous" })).toBeInTheDocument()
    fireEvent.click(crm)
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Crm Pro" }))
    expect(formulaire.getByLabelText("Nom")).toHaveValue("Crm Pro de Léa (4)")
    expect(formulaire.getByText("Vous en avez déjà 3. Remplacez « (4) » par ce qui les distingue, par exemple « Crm Pro · Filiale ABC ».")).toBeInTheDocument()
    fireEvent.change(formulaire.getByLabelText("Clé d'API"), { target: { value: ["cle", "de", "test"].join("-") } })
    fireEvent.change(formulaire.getByLabelText("Description (facultatif)"), { target: { value: "Les comptes de la SCI" } })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(naviguer).toHaveBeenLastCalledWith(`${ICI}?connector=${CREE}`))
    expect(envois().map(({ url, methode, corps }) => [methode, url, methode === "POST" && String(url).endsWith("/secret") ? "…" : corps])).toEqual([
      ["POST", "/api/platform/admin/accounts", { connector: "crm", owner_kind: "user", label: "Crm Pro de Léa (4)", mode: "reel" }],
      ["POST", `/api/platform/admin/accounts/${CREE}/secret`, "…"],
      ["PATCH", `/api/platform/admin/accounts/${CREE}`, { description: "Les comptes de la SCI" }],
    ])
  })

  it("should ask no description for the first connector of a tool", () => {
    rendre({ accounts: [AGENDA] })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    fireEvent.click(fenetre.getByRole("button", { name: /^Crm Pro/ }))
    expect(fenetre.queryByLabelText("Description (facultatif)")).toBeNull()
  })

  it("should say the ceiling of connectors of a tool for one person with its way out, from the refusal of the service", async () => {
    fetchMock.mockImplementation(async () => reponse(403, { error: { code: "forbidden", details: { reason: "limit", limit: "accounts_per_owner_max", max: 2 } } }))
    rendre({ accounts: [BANQUE, BANQUE_2], formulaires: [{ ...FORMULAIRE_CRM, probe: { available: false, balance: false } }] })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    fireEvent.click(fenetre.getByRole("button", { name: /^Crm Pro/ }))
    fireEvent.click(fenetre.getByRole("button", { name: "Ajouter le connecteur" }))
    expect(await fenetre.findByRole("alert")).toHaveTextContent("Vous avez déjà 2 connecteurs Crm Pro actifs, le maximum. Désactivez-en un pour en ajouter un autre, ou demandez à un administrateur.")
  })

  describe("at the ceiling of connectors of a tool for one owner (accounts_per_owner_max)", () => {
    const LIMITES = { members: null, teams: null, connectors: null, hostSeats: {}, raiseUrl: "/billing", accountsPerOwnerMax: 2 }
    const SANS_TEST = { ...FORMULAIRE_CRM, probe: { available: false, balance: false } }
    const DE_L_ORGANISATION: AccountView = { ...BANQUE_2, owner: { kind: "org" } }

    function ouvrirLaFiche(donnees: Partial<DonneesDesConnecteurs>) {
      rendre({ formulaires: [SANS_TEST], limites: LIMITES, ...donnees })
      fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
      const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
      fireEvent.click(fenetre.getByRole("button", { name: /^Crm Pro/ }))
      return fenetre
    }

    /** Vrai quand la fiche laisse ajouter ; l'écran est retiré ensuite. */
    function ajoutOuvert(donnees: Partial<DonneesDesConnecteurs>): boolean {
      const bouton = ouvrirLaFiche(donnees).getByRole<HTMLButtonElement>("button", { name: "Ajouter le connecteur" })
      const ouvert = !bouton.disabled
      cleanup()
      return ouvert
    }

    it("should disable the creation and say the limit before anything is sent, a member sent to an administrator", () => {
      const fenetre = ouvrirLaFiche({ accounts: [BANQUE, BANQUE_2] })
      expect(fenetre.getByRole("button", { name: "Ajouter le connecteur" })).toBeDisabled()
      expect(fenetre.getByRole("button", { name: "Ajouter le connecteur" })).toHaveAccessibleDescription("Limite de connecteurs atteinte : désactivez-en un pour en ajouter un autre.")
      expect(fenetre.getByText("Limite de connecteurs atteinte")).toBeInTheDocument()
      expect(
        fenetre.getByText("2 connecteurs sur 2 inclus dans votre offre, pour un même outil et un même propriétaire, désactivés non compris. Pour en ajouter, adressez-vous à un administrateur de l'organisation."),
      ).toBeInTheDocument()
      expect(fenetre.queryByRole("link", { name: "Voir les offres" })).toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it("should count what the service counts: the same tool and owner, neither a disabled account nor one its connector set aside", () => {
      const avec = (seconde: Partial<AccountView>) => ajoutOuvert({ accounts: [BANQUE, { ...BANQUE_2, ...seconde }] })
      expect({
        disabled: avec({ status: "disabled" }),
        setAside: avec({ outdated: "mode" }),
        otherAddress: avec({ outdated: "origin" }),
        inError: avec({ status: "error" }),
        otherTool: avec({ connector: "mail" }),
        otherPerson: avec({ owner: A_PAUL }),
        organisation: avec({ owner: { kind: "org" } }),
        noLimit: ajoutOuvert({ accounts: [BANQUE, BANQUE_2], limites: { ...LIMITES, accountsPerOwnerMax: undefined } }),
        notRead: ajoutOuvert({ accounts: [BANQUE, BANQUE_2], limites: undefined }),
        zero: ajoutOuvert({ accounts: [AGENDA], limites: { ...LIMITES, accountsPerOwnerMax: 0 } }),
      }).toEqual({ disabled: true, setAside: true, otherAddress: false, inError: false, otherTool: true, otherPerson: true, organisation: true, noLimit: true, notRead: true, zero: false })
    })

    it("should follow the owner the sharing decides, and lead an administrator to the offers", () => {
      const fenetre = ouvrirLaFiche({ ...ADMINISTRE, accounts: [DE_L_ORGANISATION], limites: { ...LIMITES, accountsPerOwnerMax: 1 } })
      expect(fenetre.getByRole("button", { name: "Ajouter le connecteur" })).toBeEnabled()
      expect(fenetre.getByRole("button", { name: "Ajouter le connecteur" })).not.toHaveAccessibleDescription()
      fireEvent.click(fenetre.getByRole("button", { name: "Ouvrir à toute l'organisation" }))
      expect(fenetre.getByRole("button", { name: "Ajouter le connecteur" })).toHaveAccessibleDescription("Limite de connecteurs atteinte : désactivez-en un pour en ajouter un autre.")
      expect(fenetre.getByRole("button", { name: "Ajouter le connecteur" })).toBeDisabled()
      expect(fenetre.getByRole("link", { name: "Voir les offres" })).toHaveAttribute("href", "/billing?capacity=accounts_per_owner_max")
    })

    it("should close « Ajouter quand même » too when the sharing reaches the ceiling after a failed test", async () => {
      fetchMock.mockImplementation(async () => reponse(200, { data: { probe: { healthy: false, code: "credential_rejected", reason: "Refused.", balance: null } } }))
      const fenetre = ouvrirLaFiche({ ...ADMINISTRE, formulaires: [FORMULAIRE_CRM], accounts: [DE_L_ORGANISATION], limites: { ...LIMITES, accountsPerOwnerMax: 1 } })
      fireEvent.change(fenetre.getByLabelText("Clé d'API"), { target: { value: ["cle", "de", "test"].join("-") } })
      fireEvent.click(fenetre.getByRole("button", { name: "Ajouter le connecteur" }))
      const quandMeme = await fenetre.findByRole("button", { name: "Ajouter quand même" })
      await waitFor(() => expect(quandMeme).toBeEnabled())
      fireEvent.click(fenetre.getByRole("button", { name: "Ouvrir à toute l'organisation" }))
      expect(quandMeme).toBeDisabled()
    })

    it("should ask nothing and send nothing at the ceiling, the management of the whole organisation chosen", async () => {
      const fenetre = ouvrirLaFiche({ ...ADMINISTRE, accounts: [DE_L_ORGANISATION], limites: { ...LIMITES, accountsPerOwnerMax: 1 } })
      fireEvent.click(fenetre.getByRole("button", { name: "Ouvrir à toute l'organisation" }))
      choisirDansLaListe(fenetre.getByLabelText("Accès de toute l'organisation"), "Gestion")
      await act(async () => {
        fireEvent.submit(fenetre.getByRole("form", { name: "Ajouter Crm Pro" }))
        await new Promise((fini) => setTimeout(fini, 50))
      })
      expect(screen.queryByRole("alertdialog")).toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it("should tell two teams of the same name apart by their identifier", () => {
      // Un outil qu'aucune personne ne porte part ouvert à la première équipe que la personne dote (Finance, ici).
      const donnees: Partial<DonneesDesConnecteurs> = {
        proprietaires: { user: true, org: false, teams: [{ id: FINANCE, name: "Ventes" }, { id: VENTES, name: "Ventes" }] },
        formulaires: [{ ...SANS_TEST, ownerKinds: ["team"] }],
        limites: { ...LIMITES, accountsPerOwnerMax: 1 },
      }
      const de = (teamId: string) => ajoutOuvert({ ...donnees, accounts: [{ ...BANQUE, owner: { kind: "team", teamId, teamName: "Ventes" } }] })
      expect({ own: de(FINANCE), namesake: de(VENTES) }).toEqual({ own: false, namesake: true })
    })
  })

  it("should show one line per connector in the list, each with its own state", () => {
    rendre({ accounts: [BANQUE, { ...BANQUE_2, mark: { reason: "credential_rejected", at: "2026-11-05T09:00:00.000Z" } }] })
    expect(ligneDe("Banque").getByText("Non testé")).toBeInTheDocument()
    expect(ligneDe("Banque 2").getByText("Clé refusée")).toBeInTheDocument()
  })
})

describe("EcranConnecteurs, blocking a tool for the organisation (administrator)", () => {
  const BLOQUE: OrgConnector = { ...CRM, state: "inactive", activatedAt: null, activatedBy: null, closedBy: { userId: LEA, name: "Léa Bernard" } }
  // Jamais touché : ouvert par défaut, adopté par personne.
  const JAMAIS: OrgConnector = { ...CRM, connector: "agenda", label: "Agenda", state: "active", activatedAt: null, activatedBy: null, functions: [] }
  // Payé par la clé de l'application et jamais adopté : arrêté sans auteur de fermeture.
  const A_ADOPTER: OrgConnector = { ...JAMAIS, connector: "agenda", label: "Agenda", state: "inactive", closedBy: null }
  const FORMULAIRE_AGENDA: ConnectorAccountForm = { ...FORMULAIRE_CRM, connector: "agenda", label: "Agenda" }
  const IMPACT = { functions: [], procedures: ["ventes/qualifier_prospects"], accounts: 1 }

  const ouvrirLaFenetre = () => {
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    return within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
  }

  it("should offer a member no gesture on a tool", () => {
    rendre({ connectors: [MAIL, CRM] })
    expect(ouvrirLaFenetre().queryByRole("button", { name: /^Bloquer/ })).toBeNull()
  })

  it("should block a tool from its card after a confirmation listing what stops, its tooltip naming the effect", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { connector: BLOQUE } }))
    rendre({ connectors: [MAIL, CRM], ...ADMINISTRE, administration: { impacts: { crm: IMPACT } } })
    const fenetre = ouvrirLaFenetre()
    const icone = fenetre.getByRole("button", { name: "Bloquer Crm Pro pour l'organisation" })
    fireEvent.focus(icone)
    // L'infobulle entre dans la couche du dessus après le dialogue : elle paraît devant lui.
    const bulle = screen.getByRole("tooltip")
    expect(bulle).toHaveTextContent("Bloquer Crm Pro pour l'organisation")
    expect(coucheDuDessus.indexOf(bulle)).toBeGreaterThan(coucheDuDessus.indexOf(screen.getByRole("dialog", { name: "Ajouter un connecteur" })))
    fireEvent.click(icone)
    const question = within(screen.getByRole("alertdialog", { name: "Bloquer Crm Pro pour toute l'organisation ?" }))
    expect(question.getAllByRole("listitem").map((effet) => effet.textContent)).toEqual([
      "Tous les connecteurs Crm Pro de l'organisation cessent de répondre aussitôt. Ils ne sont pas supprimés.",
      "1 procédure publiée s'arrêtera à l'étape qui appelle Crm Pro.",
      "Plus personne ne pourra ajouter de connecteur Crm Pro.",
      "Vous pourrez le débloquer depuis « Ajouter un connecteur » : les connecteurs repartiront tels quels.",
    ])
    fireEvent.click(question.getByRole("button", { name: "Bloquer Crm Pro" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois()).toEqual([{ url: "/api/platform/admin/connectors/crm/activation", methode: "DELETE", corps: undefined }])
    expect(screen.queryByRole("alertdialog")).toBeNull()
  })

  it("should block a tool open by default like any other: its connectors stop answering", () => {
    rendre({ connectors: [CRM, JAMAIS], formulaires: [FORMULAIRE_CRM, FORMULAIRE_AGENDA], ...ADMINISTRE })
    fireEvent.click(ouvrirLaFenetre().getByRole("button", { name: "Bloquer Agenda pour l'organisation" }))
    expect(within(screen.getByRole("alertdialog")).getAllByRole("listitem").map((effet) => effet.textContent)).toEqual([
      "Tous les connecteurs Agenda de l'organisation cessent de répondre aussitôt. Ils ne sont pas supprimés.",
      "Plus personne ne pourra ajouter de connecteur Agenda.",
      "Vous pourrez le débloquer depuis « Ajouter un connecteur » : les connecteurs repartiront tels quels.",
    ])
  })

  it("should put a blocked tool at the bottom with who blocked it, unblock it without a question, and never grey the unblocking: the number of tools is not limited", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { connector: CRM } }))
    const { unmount } = rendre({ connectors: [MAIL, BLOQUE], ...ADMINISTRE })
    const fenetre = ouvrirLaFenetre()
    const bloques = within(fenetre.getByRole("region", { name: "Bloqués pour l'organisation" }))
    expect(bloques.getByText("Bloqué par vous.")).toBeInTheDocument()
    fireEvent.click(bloques.getByRole("button", { name: "Débloquer Crm Pro" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois()).toEqual([{ url: "/api/platform/admin/connectors/crm/activation", methode: "POST", corps: {} }])
    unmount()

    rendre({ connectors: [MAIL, BLOQUE], ...ADMINISTRE, administration: { impacts: {}, limites: { members: null, teams: null, connectors: { max: 1, used: 1 }, hostSeats: {}, raiseUrl: "https://acme.test/billing" } } })
    const sansPlafond = within(ouvrirLaFenetre().getByRole("region", { name: "Bloqués pour l'organisation" }))
    expect(sansPlafond.getByRole("button", { name: "Débloquer Crm Pro" })).toBeEnabled()
    expect(sansPlafond.queryByRole("link", { name: "Relever la limite" })).toBeNull()
  })

  it("should say a tool paid by the application's key waits for an administrator, keep its add closed, and let the administrator adopt it", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { connector: JAMAIS } }))
    const { unmount } = rendre({ connectors: [CRM, A_ADOPTER], formulaires: [FORMULAIRE_CRM, FORMULAIRE_AGENDA] })
    const membre = ouvrirLaFenetre()
    const carte = membre.getByRole("button", { name: /^Agenda/ })
    expect(within(carte).getByText("À adopter par un administrateur")).toBeInTheDocument()
    fireEvent.click(carte)
    expect(membre.getByText("Agenda est payé par la clé de l'application : un administrateur l'adopte avant tout ajout.")).toBeInTheDocument()
    expect(membre.getByText("Demandez à un administrateur de l'adopter.")).toBeInTheDocument()
    // Rien à saisir avant l'adoption : ni clé, ni partage, ni « Ajouter le connecteur » ; ni « Adopter » pour un membre.
    expect(membre.queryByRole("form")).toBeNull()
    expect(screen.queryByRole("button", { name: "Ajouter le connecteur" })).toBeNull()
    expect(membre.queryByRole("button", { name: "Adopter Agenda" })).toBeNull()
    unmount()

    rendre({ connectors: [CRM, A_ADOPTER], formulaires: [FORMULAIRE_CRM, FORMULAIRE_AGENDA], ...ADMINISTRE })
    const admin = ouvrirLaFenetre()
    fireEvent.click(admin.getByRole("button", { name: /^Agenda/ }))
    fireEvent.click(admin.getByRole("button", { name: "Adopter Agenda" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois()).toEqual([{ url: "/api/platform/admin/connectors/agenda/activation", methode: "POST", corps: {} }])
  })

  describe("a tool that goes through a provider the host names", () => {
    const PRESTATAIRE = {
      title: { fr: "Cet outil passe par un prestataire d'essai", en: "This tool goes through a test provider" },
      description: { fr: "Relais, Allemagne. Il relie votre agenda.", en: "Relais, Germany. It links your calendar." },
      authorization: { fr: "En ouvrant cet outil, vous acceptez ce prestataire d'essai.", en: "By opening this tool, you accept this test provider." },
      digest: "a".repeat(64),
    }
    const [TITRE, DESCRIPTION, AUTORISATION] = [PRESTATAIRE.title.fr, PRESTATAIRE.description.fr, PRESTATAIRE.authorization.fr]
    const FICHE = `${TITRE}${DESCRIPTION}`

    it("should name the provider before adopting, send nothing if the administrator gives up, and say a refusal in place", async () => {
      rendre({ connectors: [CRM, { ...A_ADOPTER, provider: PRESTATAIRE }], formulaires: [FORMULAIRE_CRM, FORMULAIRE_AGENDA], ...ADMINISTRE })
      const admin = ouvrirLaFenetre()
      fireEvent.click(admin.getByRole("button", { name: /^Agenda/ }))
      expect(admin.getByText((_, noeud) => noeud?.tagName === "P" && noeud.textContent === FICHE)).toBeInTheDocument()
      const adopter = () => fireEvent.click(admin.getByRole("button", { name: "Adopter Agenda" }))
      const question = () => within(screen.getByRole("alertdialog", { name: TITRE }))
      adopter()
      expect(screen.getByRole("alertdialog", { name: TITRE })).toHaveAccessibleDescription(`${DESCRIPTION} ${AUTORISATION}`)
      fireEvent.click(question().getByRole("button", { name: "Annuler" }))
      expect(screen.queryByRole("alertdialog")).toBeNull()
      expect(envois()).toEqual([])

      adopter()
      fetchMock.mockImplementationOnce(async () => reponse(403, { error: { code: "forbidden" } }))
      fireEvent.click(question().getByRole("button", { name: "Adopter Agenda" }))
      expect(await question().findByText("Vous n'avez pas le droit de faire cela.")).toBeInTheDocument()
      fetchMock.mockImplementation(async () => reponse(200, { data: { connector: JAMAIS } }))
      fireEvent.click(question().getByRole("button", { name: "Adopter Agenda" }))
      await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
      expect(envois().at(-1)).toEqual({ url: "/api/platform/admin/connectors/agenda/activation", methode: "POST", corps: { providerDigest: PRESTATAIRE.digest } })
      expect(screen.queryByRole("alertdialog")).toBeNull()
    })

    it("should name it again before unblocking, from the catalogue and from the detail, and show it to whoever opens the detail", () => {
      const avec = (connecteur: OrgConnector) => ({ ...connecteur, provider: PRESTATAIRE })
      const { unmount } = rendre({ connectors: [MAIL, avec(BLOQUE)], ...ADMINISTRE })
      fireEvent.click(ouvrirLaFenetre().getByRole("button", { name: "Débloquer Crm Pro" }))
      expect(within(screen.getByRole("alertdialog", { name: TITRE })).getByText(AUTORISATION)).toBeInTheDocument()
      unmount()

      const ferme = rendre({ connectors: [MAIL, avec(BLOQUE)], ...ADMINISTRE }, { vue: { compte: BANQUE.id } })
      fireEvent.click(detailDe(BANQUE).getByRole("button", { name: "Débloquer Crm Pro" }))
      expect(within(screen.getByRole("alertdialog", { name: TITRE })).getByRole("button", { name: "Débloquer Crm Pro" })).toBeInTheDocument()
      expect(envois()).toEqual([])
      ferme.unmount()

      rendre({ connectors: [MAIL, avec(CRM)] }, { vue: { compte: BANQUE.id } })
      expect(detailDe(BANQUE).getByText((_, noeud) => noeud?.tagName === "P" && noeud.textContent === FICHE)).toBeInTheDocument()
    })
  })

  it("should say to the owner that an administrator blocked the tool of their connector, put it last, and offer the administrator to unblock it in the detail", () => {
    const { unmount } = rendre({ connectors: [MAIL, { ...BLOQUE, closedBy: { userId: "user-claire", name: "Claire Morel" } }] })
    expect(screen.getAllByRole("row").at(-1)).toHaveTextContent(/Banque.*Bloqué par un administrateur.*Par Claire Morel\. Plus aucun assistant ne s'en sert ; rien n'est effacé\./)
    unmount()

    rendre({ connectors: [MAIL, BLOQUE], ...ADMINISTRE }, { vue: { compte: BANQUE.id } })
    const arreter = within(detailDe(BANQUE).getByRole("heading", { name: "Arrêter" }).closest("section") ?? document.body)
    expect(arreter.getByRole("button", { name: "Débloquer Crm Pro" })).toBeInTheDocument()
    expect(detailDe(BANQUE).queryByRole("button", { name: /^Tester/ })).toBeNull()
  })

  it("should offer an administrator to block the tool from the « Arrêter » zone of a detail, with the same confirmation", () => {
    rendre({ connectors: [MAIL, CRM], ...ADMINISTRE, administration: { impacts: { crm: IMPACT } } }, { vue: { compte: BANQUE.id } })
    const arreter = within(detailDe(BANQUE).getByRole("heading", { name: "Arrêter" }).closest("section") ?? document.body)
    expect(arreter.getByRole("button", { name: "Désactiver Banque" })).toBeInTheDocument()
    fireEvent.click(arreter.getByRole("button", { name: "Bloquer… Crm Pro pour l'organisation" }))
    expect(screen.getByRole("alertdialog", { name: "Bloquer Crm Pro pour toute l'organisation ?" })).toBeInTheDocument()
  })
})

describe("EcranConnecteurs, a connector received in share", () => {
  it("should tell who receives a personal connector to name it, through whose key it acts, the groups its level opens and what to ask for more", () => {
    rendre({ accounts: [{ ...BANQUE, owner: A_PAUL, viewerLevel: "read" }], partages: {} }, { vue: { compte: BANQUE.id } })
    const detail = detailDe(BANQUE)
    expect(detail.getByText("Nommez « Banque » quand vous demandez quelque chose à votre assistant IA : un connecteur partagé ne sert que nommé.")).toBeInTheDocument()
    expect(detail.getByText("Ce que votre assistant IA y fait passe par la clé de Paul Durand, qui reste cachée.")).toBeInTheDocument()
    expect(groupesDe(BANQUE)).toEqual(["Lire. 2 fonctions, afficher la liste"])
    expect(detail.getByText("Niveau « Lire ». Pour créer ou modifier, demandez « Lire et modifier » à Paul Durand.")).toBeInTheDocument()
  })
})

describe("EcranConnecteurs, a connector switched off", () => {
  it("should not tell who receives a blocked or disabled connector how to use it, nor what level to ask for", () => {
    const recu: AccountView = { ...BANQUE, owner: A_PAUL, viewerLevel: "read" }
    for (const donnees of [{ accounts: [{ ...recu, status: "disabled" as const }] }, { accounts: [recu], connectors: [MAIL, { ...CRM, state: "inactive" as const, closedBy: { userId: PAUL, name: "Paul Durand" } }] }]) {
      const { unmount } = rendre({ ...donnees, partages: {} }, { vue: { compte: BANQUE.id } })
      expect(detailDe(BANQUE).queryByRole("heading", { name: "Comment vous en servir" })).toBeNull()
      expect(detailDe(BANQUE).queryByText(/^Niveau « Lire »/)).toBeNull()
      unmount()
    }
  })

  it("should name who blocked a tool to a member, never « vous »", () => {
    rendre({ connectors: [MAIL, { ...CRM, state: "inactive", closedBy: { userId: LEA, name: "Léa Bernard" } }, { ...CRM, connector: "microsoft", label: "Microsoft 365" }] })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    expect(screen.getByRole("region", { name: "Bloqués pour l'organisation" })).toHaveTextContent("Bloqué par Léa Bernard.")
  })
})

describe("EcranConnecteurs, sharing a connector connected at the third party, from its sheet", () => {
  const MS: OrgConnector = { ...CRM, connector: "microsoft", label: "Microsoft 365" }
  const CLE = "oto-connecteurs:partage-au-retour"
  const AVANT = "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d47"
  // Le connecteur Microsoft que Léa avait déjà au départ, son jeton renouvelé depuis : il ne reçoit jamais le partage.
  const ANCIEN: AccountView = { ...AGENDA, id: AVANT, label: "Ancien agenda", owner: A_LEA, viewerLevel: "manage", secret: { fields: [], updatedAt: new Date(Date.now() + 5000).toISOString() } }
  const NOUVEAU: AccountView = { ...AGENDA, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d48", label: "lea@contoso.test", owner: A_LEA, viewerLevel: "manage" }
  // Plus récents, mais à une autre personne, ou d'un autre outil : jamais retenus.
  const DE_PAUL: AccountView = { ...AGENDA, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d49", secret: { fields: [], updatedAt: new Date(Date.now() + 5000).toISOString() } }
  const AUTRE_OUTIL: AccountView = { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d50", label: "Crm récent" }
  const garde = () =>
    window.sessionStorage.setItem(
      CLE,
      JSON.stringify({ connecteur: "microsoft", outil: "Microsoft 365", at: Date.now(), avant: [AVANT], partage: { general: null, regles: [{ sujet: { kind: "team", id: VENTES, nom: "Ventes" }, niveau: "read" }] } }),
    )

  afterEach(() => window.sessionStorage.clear())

  it("should ask the first-share agreement before leaving, keep the share with the connectors already hers, and forget it when leaving fails", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign })
    fetchMock.mockResolvedValueOnce(reponse(200, { data: { url: "https://login.example.test/authorize?state=s" } }))
    const partir = () => {
      rendre({ accounts: [ANCIEN], connectors: [MAIL, CRM, MS] })
      fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
      const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
      fireEvent.click(fenetre.getByRole("button", { name: /^Microsoft 365/ }))
      const panneau = within(fenetre.getByRole("region", { name: "Qui pourra s'en servir" }))
      fireEvent.change(panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" }), { target: { value: "ventes" } })
      fireEvent.click(panneau.getByRole("option", { name: "Équipe Ventes" }))
      fireEvent.click(screen.getByRole("button", { name: "Connecter mon compte Microsoft 365" }))
      fireEvent.click(within(screen.getByRole("alertdialog", { name: "Partager « Microsoft 365 » avec Équipe Ventes ?" })).getByRole("button", { name: "Partager quand même" }))
    }
    partir()
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://login.example.test/authorize?state=s"))
    const lu = JSON.parse(window.sessionStorage.getItem(CLE) ?? "null")
    expect([lu.connecteur, lu.outil, lu.avant, lu.partage]).toEqual(["microsoft", "Microsoft 365", [AVANT], { general: null, regles: [{ sujet: { kind: "team", id: VENTES, nom: "Ventes" }, niveau: "read" }] }])

    // Le départ refusé par la porte : le partage gardé s'oublie.
    cleanup()
    fetchMock.mockResolvedValueOnce(reponse(400, { error: { code: "invalid_arguments" } }))
    partir()
    await waitFor(() => expect(window.sessionStorage.getItem(CLE)).toBeNull())
  })

  it("should pose the kept share on the only connector of that tool that was not hers when leaving, never on a renewed, another person's or another tool's one", async () => {
    fetchMock.mockImplementation(async () => reponse(201, { data: { rule: {} } }))
    garde()
    rendre({ accounts: [ANCIEN, DE_PAUL, AUTRE_OUTIL, NOUVEAU], connectors: [MAIL, CRM, MS] }, { consentement: { issue: "connected" } })
    expect(await screen.findByText("Partagé comme vous l'aviez choisi.")).toBeInTheDocument()
    expect(envois()).toEqual([{ url: "/api/platform/admin/account-rules", methode: "POST", corps: { accountId: NOUVEAU.id, subject: { kind: "team", id: VENTES }, level: "read" } }])
    expect(window.sessionStorage.getItem(CLE)).toBeNull()
  })

  it("should show the notice of the host before posing the kept share, and pose nothing when it is declined", async () => {
    fetchMock.mockImplementation(async () => reponse(409, { error: { code: "needs_confirmation", details: { reason: "sharing_notice", notice: { fr: "Le rappel.", en: "The notice." } } } }))
    garde()
    rendre({ accounts: [ANCIEN, NOUVEAU], connectors: [MAIL, CRM, MS] }, { consentement: { issue: "connected" } })
    const rappel = within(await screen.findByRole("alertdialog", { name: "Partager ce compte ?" }))
    expect(rappel.getByText("Le rappel.")).toBeInTheDocument()
    fireEvent.click(rappel.getByRole("button", { name: "Annuler" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    expect(envois()).toHaveLength(1)
    expect(screen.queryByText("Partagé comme vous l'aviez choisi.")).toBeNull()
    expect(screen.queryByText(/n'a pas pu être posé/)).toBeNull()
  })

  it("should warn before posing the kept management of the whole organisation, saying of a hosted account that only its person shares it, and pose it once confirmed", async () => {
    fetchMock.mockImplementation(async () => reponse(201, { data: { rule: {} } }))
    window.sessionStorage.setItem(CLE, JSON.stringify({ connecteur: "microsoft", outil: "Microsoft 365", at: Date.now(), avant: [AVANT], partage: { general: "manage", regles: [] } }))
    rendre({ accounts: [ANCIEN, { ...NOUVEAU, ownerOnlyShare: true }], connectors: [MAIL, CRM, MS] }, { consentement: { issue: "connected" } })
    const question = within(await screen.findByRole("alertdialog", { name: "Partager ce compte ?" }))
    expect(question.getByText("Chaque membre pourra retirer les partages de ce compte ; seule la personne du compte pourra le partager.")).toBeInTheDocument()
    expect(envois()).toEqual([])
    fireEvent.click(question.getByRole("button", { name: "Partager" }))
    expect(await screen.findByText("Partagé comme vous l'aviez choisi.")).toBeInTheDocument()
    expect(envois().map(({ corps }) => corps)).toEqual([{ accountId: NOUVEAU.id, subject: { kind: "org" }, level: "manage" }])
  })

  it("should pose nothing without a single new connector of the tool, and lead to the person's connectors to share it", async () => {
    garde()
    rendre({ accounts: [ANCIEN, DE_PAUL, AUTRE_OUTIL], connectors: [MAIL, CRM, MS] }, { consentement: { issue: "connected" } })
    expect(await screen.findByText("Le partage choisi avant la connexion n'a pas pu être posé. Ouvrez votre connecteur Microsoft 365 et partagez-le.")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Vos connecteurs" })).toHaveAttribute("href", `${ICI}?filter=mine`)
    expect(envois()).toEqual([])
    cleanup()
    // Le détail ouvert sur son partage (`?share=1`) : le tiroir posera le focus dans le champ.
    rendre({ accounts: [NOUVEAU], connectors: [MAIL, CRM, MS], partages: { [NOUVEAU.id]: { general: null, rules: [] } } }, { vue: { compte: NOUVEAU.id, partager: true } })
    expect(detailDe(NOUVEAU).getByRole("combobox", { name: "Ajouter une personne ou une équipe" })).toHaveAttribute("autofocus")
  })

  it("should forget the kept share on a failed return, so that a later return poses nothing", async () => {
    garde()
    const { unmount } = rendre({ accounts: [ANCIEN], connectors: [MAIL, CRM, MS] }, { consentement: { issue: "failed", raison: "expired" } })
    await waitFor(() => expect(window.sessionStorage.getItem(CLE)).toBeNull())
    unmount()
    rendre({ accounts: [ANCIEN, NOUVEAU], connectors: [MAIL, CRM, MS] }, { consentement: { issue: "connected" } })
    expect(screen.queryByText(/Partagé comme vous/)).toBeNull()
    expect(envois()).toEqual([])
  })
})

describe("EcranConnecteurs, the first share of a connector connected by authorisation", () => {
  const MON_AGENDA: AccountView = { ...AGENDA, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d46", label: "Mon agenda", owner: A_LEA, viewerLevel: "manage" }
  const MS: OrgConnector = { ...CRM, connector: "microsoft", label: "Microsoft 365" }

  it("should ask once what sharing an account connected by its owner commits to, send nothing on cancel, and share on agreement", async () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { rule: {} } }))
    rendre({ accounts: [MON_AGENDA], connectors: [MAIL, CRM, MS], partages: { [MON_AGENDA.id]: { general: null, rules: [] } } }, { vue: { compte: MON_AGENDA.id } })
    const panneau = within(detailDe(MON_AGENDA).getByRole("heading", { name: "Qui peut s'en servir" }).closest("section") ?? document.body)
    const ajouter = () => {
      const champ = panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" })
      fireEvent.change(champ, { target: { value: "ventes" } })
      fireEvent.click(panneau.getByRole("option", { name: "Équipe Ventes" }))
    }
    ajouter()
    const question = () => within(screen.getByRole("alertdialog", { name: "Partager « Mon agenda » avec Équipe Ventes ?" }))
    expect(question().getByText("Équipe Ventes y agira par votre compte, en votre nom : ce que son assistant y lit ou y fait passe par lui.")).toBeInTheDocument()
    fireEvent.click(question().getByRole("button", { name: "Annuler" }))
    expect(screen.queryByRole("alertdialog")).toBeNull()
    expect(envois()).toEqual([])

    ajouter()
    fireEvent.click(question().getByRole("button", { name: "Partager quand même" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois()).toEqual([{ url: "/api/platform/admin/account-rules", methode: "POST", corps: { accountId: MON_AGENDA.id, subject: { kind: "team", id: VENTES }, level: "read" } }])
  })

  it("should show the notice of the host in place of that question, and share only once it is confirmed", async () => {
    const texte = "L'équipe Ventes pourra tout lire. Les personnes qui la rejoindront plus tard aussi."
    fetchMock.mockImplementation(async (_, init) =>
      JSON.parse(String(init?.body)).confirm === true
        ? reponse(201, { data: { rule: {} } })
        : reponse(409, { error: { code: "needs_confirmation", details: { reason: "sharing_notice", notice: { fr: texte, en: "Team Ventes…" } } } }),
    )
    const compte: AccountView = { ...MON_AGENDA, sharingNotice: true }
    rendre({ accounts: [compte], connectors: [MAIL, CRM, MS], partages: { [compte.id]: { general: null, rules: [] } } }, { vue: { compte: compte.id } })
    const ajouter = () => {
      const panneau = within(detailDe(compte).getByRole("heading", { name: "Qui peut s'en servir" }).closest("section") ?? document.body)
      fireEvent.change(panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" }), { target: { value: "ventes" } })
      fireEvent.click(panneau.getByRole("option", { name: "Équipe Ventes" }))
    }
    const rappel = async () => within(await screen.findByRole("alertdialog", { name: "Partager ce compte ?" }))
    const corps = { accountId: compte.id, subject: { kind: "team", id: VENTES }, level: "read" }
    ajouter()
    expect((await rappel()).getByText(texte)).toBeInTheDocument()
    fireEvent.click((await rappel()).getByRole("button", { name: "Annuler" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    expect(envois().map((envoi) => envoi.corps)).toEqual([corps])
    expect(rafraichir).not.toHaveBeenCalled()

    ajouter()
    fireEvent.click((await rappel()).getByRole("button", { name: "Partager" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(envois().map((envoi) => envoi.corps)).toEqual([corps, corps, { ...corps, confirm: true }])
  })

  it("should lead to the text to accept when a share is refused without it, and share nothing", async () => {
    const page = "https://acme.example.com/connect/agenda?space=me"
    fetchMock.mockImplementation(async () => reponse(403, { error: { code: "forbidden", details: { reason: "terms_required", url: page } } }))
    const compte: AccountView = { ...MON_AGENDA, sharingNotice: true }
    rendre({ accounts: [compte], connectors: [MAIL, CRM, MS], partages: { [compte.id]: { general: null, rules: [] } } }, { vue: { compte: compte.id } })
    const panneau = within(detailDe(compte).getByRole("heading", { name: "Qui peut s'en servir" }).closest("section") ?? document.body)
    fireEvent.change(panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" }), { target: { value: "ventes" } })
    fireEvent.click(panneau.getByRole("option", { name: "Équipe Ventes" }))
    const refus = within(await panneau.findByRole("alert"))
    expect(refus.getByText(/^Un texte est à accepter avant de partager ce compte davantage\. Rien n'a été partagé/)).toBeInTheDocument()
    expect(refus.getByRole("link", { name: "Lire et accepter" })).toHaveAttribute("href", page)
    expect(envois()).toHaveLength(1)
    expect(rafraichir).not.toHaveBeenCalled()
  })

  it("should not ask again once the connector is shared, nor for a connector with a key", () => {
    fetchMock.mockImplementation(async () => reponse(200, { data: { rule: {} } }))
    rendre({ connectors: [MAIL, CRM] }, { vue: { compte: BANQUE.id } })
    const panneau = within(detailDe(BANQUE).getByRole("heading", { name: "Qui peut s'en servir" }).closest("section") ?? document.body)
    fireEvent.change(panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" }), { target: { value: "ventes" } })
    fireEvent.click(panneau.getByRole("option", { name: "Équipe Ventes" }))
    expect(screen.queryByRole("alertdialog")).toBeNull()
  })
})

describe("EcranConnecteurs, a tool that connects in several ways", () => {
  const CONSOLE: OrgConnector = { ...CRM, connector: "console", label: "Console Web", functions: [CRM.functions[0], CRM.functions[1]] }
  const PAR_CLE: ConnectorAccountForm = {
    connector: "console",
    label: "Console Web",
    access: { name: "service_account", label: "Service account of the organization" },
    ownerKinds: ["org", "team"],
    probe: { available: false, balance: false },
    fields: [{ name: "service_account_key", label: "Clé du compte", secret: true }],
    settings: [],
  }
  const PAR_CONNEXION: ConnectorAccountForm = { connector: "console", label: "Console Web", access: { name: "google_account", label: "Sign-in of a person" }, consent: true, ownerKinds: ["user"], probe: { available: false, balance: false }, fields: [], settings: [] }
  const FACONS = { connectors: [MAIL, CRM, CONSOLE], formulaires: [FORMULAIRE_CRM, FORMULAIRE_MS, PAR_CLE, PAR_CONNEXION] }
  const SAIN = { at: "2026-11-03T09:00:00.000Z", healthy: true, code: null, reason: null, balance: null }
  const PAR_LE_SERVICE: AccountView = { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d71", label: "Console perso", connector: "console", access: "google_account", lastProbe: SAIN }
  const PAR_LA_CLE: AccountView = { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d72", label: "Console de l'équipe", connector: "console", access: "service_account", owner: { kind: "org" } }
  const ANCIEN: AccountView = { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d73", label: "Console ancienne", connector: "console", owner: { kind: "org" }, lastProbe: SAIN }

  const ouvrirLaFiche = () => {
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    fireEvent.click(fenetre.getByRole("button", { name: /^Console Web/ }))
    return fenetre
  }

  it("should show one card per tool, said by its functions, ticked once, without the declared label of an access", () => {
    rendre({ ...FACONS, ...ADMINISTRE, accounts: [PAR_LE_SERVICE] })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    const cartes = fenetre.getAllByRole("button", { name: /^Console Web/ })
    expect(cartes).toHaveLength(1)
    expect(cartes[0]).toHaveTextContent("2 fonctions")
    expect(fenetre.getAllByRole("img", { name: "Connecté" })).toHaveLength(1)
    expect(screen.getByRole("dialog", { name: "Ajouter un connecteur" }).textContent).not.toMatch(/Service account|Sign-in/)
  })

  it("should let an administrator choose the way: two radio cards, the first checked, one primary action and the key field only for the key, never themselves as its owner", () => {
    rendre({ ...FACONS, ...ADMINISTRE })
    const fenetre = ouvrirLaFiche()
    expect(fenetre.getByRole("heading", { name: "Console Web" })).toHaveFocus()
    expect(fenetre.getByText("Deux façons de se connecter")).toBeInTheDocument()
    const choix = within(fenetre.getByRole("group", { name: "Choisissez votre façon" }))
    expect(choix.getAllByRole("radio").map((option) => [option.closest("label")?.textContent, option.matches(":checked")])).toEqual([
      ["Avec mon compte Console Web", true],
      ["Avec une clé, pour l'organisation", false],
    ])
    // « accès » ne dit jamais une façon : le partage garde le sien (« Aucun accès »).
    expect(screen.getByRole("dialog", { name: "Ajouter un connecteur" }).textContent).not.toMatch(/Service account|Sign-in/)
    expect(fenetre.getByRole("group", { name: "Choisissez votre façon" }).textContent).not.toMatch(/accès/)
    expect(screen.getByRole("button", { name: "Connecter mon compte Console Web" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Annuler" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Ajouter le connecteur" })).toBeNull()
    expect(fenetre.queryByLabelText("Clé du compte")).toBeNull()

    fireEvent.click(choix.getByRole("radio", { name: "Avec une clé, pour l'organisation" }))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Console Web" }))
    expect(formulaire.getByLabelText("Clé du compte")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Ajouter le connecteur" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Connecter mon compte Console Web" })).toBeNull()
    expect(formulaire.queryByText("Propriétaire")).toBeNull()
    expect(formulaire.getByLabelText("Accès de toute l'organisation")).toHaveTextContent("Lire")
  })

  it("should forget the key entered for a way when the person picks another way and comes back", () => {
    const cle = ["cle", "de", "test"].join("-")
    rendre({ ...FACONS, ...ADMINISTRE })
    const fenetre = ouvrirLaFiche()
    const [parLeService, parLaCle] = fenetre.getAllByRole("radio")
    fireEvent.click(parLaCle)
    fireEvent.change(fenetre.getByLabelText("Clé du compte"), { target: { value: cle } })
    fireEvent.click(parLeService)
    fireEvent.click(parLaCle)
    expect(fenetre.getByLabelText("Clé du compte")).toHaveValue("")
    expect(screen.queryByDisplayValue(cle)).toBeNull()
  })

  it("should number the proposed name and say its help after the connectors of the chosen way only, that the owner already has", () => {
    // L'organisation a deux connecteurs Console Web, un par façon : seul celui de la clé compte pour la clé.
    rendre({ ...FACONS, ...ADMINISTRE, organisation: "Mortier & Co", accounts: [PAR_LA_CLE, { ...PAR_LE_SERVICE, owner: { kind: "org" } }] })
    const fenetre = ouvrirLaFiche()
    fireEvent.click(fenetre.getByRole("radio", { name: "Avec une clé, pour l'organisation" }))
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Console Web" }))
    expect(formulaire.getByLabelText("Nom")).toHaveValue("Console Web · Mortier & Co (2)")
    expect(formulaire.getByText("L'organisation en a déjà 1. Remplacez « (2) » par ce qui les distingue, par exemple « Console Web · Filiale ABC ».")).toBeInTheDocument()
  })

  it("should give a member the only way open to them, said in the header, without a choice", () => {
    rendre(FACONS)
    const fenetre = ouvrirLaFiche()
    expect(fenetre.queryByRole("group", { name: "Choisissez votre façon" })).toBeNull()
    expect(fenetre.queryByRole("radio")).toBeNull()
    expect(fenetre.getByText("Avec mon compte Console Web")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Connecter mon compte Console Web" })).toBeInTheDocument()
  })

  it("should tell apart in the list two connectors of a tool by their way, and keep the caption of a tool with one way", () => {
    rendre({ ...FACONS, accounts: [PAR_LE_SERVICE, PAR_LA_CLE, { ...BANQUE, label: "Banque" }] })
    expect(ligneDe("Console perso").getByText("Console Web · connexion au service")).toBeInTheDocument()
    expect(ligneDe("Console de l'équipe").getByText("Console Web · clé")).toBeInTheDocument()
    expect(ligneDe("Banque").getByText("Crm Pro")).toBeInTheDocument()
  })

  it("should count in the name hint the connectors of the chosen owner by the chosen way, and follow a change of owner", () => {
    const PAR_JETON: ConnectorAccountForm = { ...PAR_CLE, access: { name: "api_token", label: "API token" }, fields: [{ name: "token", label: "Jeton", secret: true }] }
    const DU_JETON: AccountView = { ...PAR_LA_CLE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d74", label: "Console par jeton", access: "api_token" }
    // La personne a aussi le sien : ni lui ni le connecteur de l'autre façon ne comptent pour l'organisation par la clé.
    rendre({ ...ADMINISTRE, connectors: [CONSOLE], formulaires: [PAR_CLE, PAR_JETON, PAR_CONNEXION], accounts: [PAR_LE_SERVICE, PAR_LA_CLE, DU_JETON], organisation: "Mortier & Co" })
    const fenetre = ouvrirLaFiche()
    const [, parLaCle] = fenetre.getAllByRole("radio")
    fireEvent.click(parLaCle)
    const formulaire = within(fenetre.getByRole("form", { name: "Ajouter Console Web" }))
    expect(formulaire.getByLabelText("Nom")).toHaveValue("Console Web · Mortier & Co (2)")
    expect(formulaire.getByText("L'organisation en a déjà 1. Remplacez « (2) » par ce qui les distingue, par exemple « Console Web · Filiale ABC ».")).toBeInTheDocument()

    const panneau = within(formulaire.getByRole("region", { name: "Qui pourra s'en servir" }))
    choisirDansLaListe(panneau.getByLabelText("Accès de toute l'organisation"), "Retirer l'accès")
    fireEvent.change(panneau.getByRole("combobox", { name: "Ajouter une personne ou une équipe" }), { target: { value: "ventes" } })
    fireEvent.click(panneau.getByRole("option", { name: "Équipe Ventes" }))
    expect(formulaire.getByLabelText("Nom")).toHaveValue("Console Web · Ventes")
    expect(formulaire.getByText("C'est ce nom que l'équipe dira à son assistant.")).toBeInTheDocument()
  })

  it("should close the choice of the way while the connector is created or the person leaves for the third party", async () => {
    // Une réponse qui ne vient jamais : l'envoi reste en cours.
    fetchMock.mockReturnValue(new Promise<Response>(() => {}))
    const { unmount } = rendre({ ...FACONS, ...ADMINISTRE })
    let fenetre = ouvrirLaFiche()
    expect(fenetre.getByRole("group", { name: "Choisissez votre façon" })).toBeEnabled()
    fireEvent.click(screen.getByRole("button", { name: "Connecter mon compte Console Web" }))
    await waitFor(() => expect(fenetre.getByRole("group", { name: "Choisissez votre façon" })).toBeDisabled())
    unmount()

    rendre({ ...FACONS, ...ADMINISTRE })
    fenetre = ouvrirLaFiche()
    fireEvent.click(fenetre.getByRole("radio", { name: "Avec une clé, pour l'organisation" }))
    fireEvent.change(fenetre.getByLabelText("Clé du compte"), { target: { value: ["cle", "de", "test"].join("-") } })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(fenetre.getByRole("group", { name: "Choisissez votre façon" })).toBeDisabled())
    expect(fenetre.getByRole("radio", { name: "Avec mon compte Console Web" })).toBeDisabled()
  })

  it("should keep the choice of the way closed once the connector is created and a further step failed, so no second one is created", async () => {
    const cree = "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d74"
    fetchMock.mockImplementation(async (url) =>
      String(url).endsWith("/secret") ? reponse(500, { error: { code: "internal" } }) : reponse(201, { data: { account: { id: cree, label: "Console Web" } } }),
    )
    rendre({ ...FACONS, ...ADMINISTRE })
    const fenetre = ouvrirLaFiche()
    fireEvent.click(fenetre.getByRole("radio", { name: "Avec une clé, pour l'organisation" }))
    fireEvent.change(fenetre.getByLabelText("Clé du compte"), { target: { value: ["cle", "de", "test"].join("-") } })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le connecteur" }))
    await waitFor(() => expect(fenetre.queryByRole("form", { name: "Ajouter Console Web" })).toBeNull())
    // L'envoi fini (ses promesses vidées), le choix reste fermé.
    await act(async () => {})
    expect(fenetre.getByRole("group", { name: "Choisissez votre façon" })).toBeDisabled()
    fireEvent.click(fenetre.getByRole("radio", { name: "Avec mon compte Console Web" }))
    expect(fenetre.getByRole("radio", { name: "Avec une clé, pour l'organisation" })).toBeChecked()
    expect(envois().filter((envoi) => envoi.url === "/api/platform/admin/accounts")).toHaveLength(1)
  })

  it("should put first, to replace and without a gesture, a connector that retains no way of a tool that now connects in several, and offer in its detail neither test nor key", () => {
    rendre({ ...FACONS, accounts: [BANQUE, ANCIEN] }, { vue: { compte: ANCIEN.id } })
    const [premiere] = screen.getAllByRole("row").slice(1)
    expect(within(premiere).getByRole("link", { name: "Console ancienne" })).toBeInTheDocument()
    expect(within(premiere).getByText("À remplacer")).toBeInTheDocument()
    expect(within(premiere).queryByRole("button")).toBeNull()
    // La liste dit la précision courte ; le détail, la phrase entière, sur sa ligne.
    expect(within(premiere).getByText("Ajoutez-en un nouveau, puis désactivez celui-ci.")).toBeInTheDocument()
    const detail = detailDe(ANCIEN)
    expect(detail.getByText("Cet outil se connecte maintenant de plusieurs façons : ajoutez-en un nouveau, puis désactivez celui-ci.")).toBeInTheDocument()
    // Aucun geste sur lui, sauf le désactiver.
    expect(detail.queryByRole("button", { name: /^Partager/ })).toBeNull()
    expect(detail.queryByRole("button", { name: /^Modifier/ })).toBeNull()
    expect(detail.getByRole("button", { name: `Désactiver ${ANCIEN.label}` })).toBeInTheDocument()
    expect(detail.queryByRole("button", { name: /^Tester/ })).toBeNull()
    expect(detail.queryByRole("button", { name: /la clé$/ })).toBeNull()
    expect(detail.queryByLabelText("Clé du compte")).toBeNull()
  })
})

describe("EcranConnecteurs, the seats of a service paid by the application", () => {
  const NADIA = "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c03"
  const HEBERGE: OrgConnector = { ...CRM, connector: "messagerie", label: "Messagerie Pro", functions: [{ name: "messagerie.send", class: "sensitive" }] }
  const siege = (id: string, nom: string, jour: string, linked: boolean) => ({ user: { id, name: nom }, assignedAt: `2026-12-${jour}T09:00:00.000Z`, assignedBy: { id: "user-ada", name: "Ada Martin" }, linked })
  /** Plafond 2 : Léa et Paul dans les deux premières, Léa connectée ; Nadia désignée après un plafond baissé. */
  const SIEGES: NonNullable<DonneesDesConnecteurs["sieges"]> = [
    {
      connector: "messagerie",
      active: true,
      adopted: true,
      held: false,
      seats: { max: 2, used: 3, linked: 1, seats: [siege(LEA, "Léa Bernard", "01", true), siege(PAUL, "Paul Durand", "02", false), siege(NADIA, "Nadia Finet", "03", false)] },
    },
  ]
  /** L'îlot de l'écran, pour un connecteur que la fenêtre d'ajout n'offre pas. */
  const ilot = () => within(screen.getByRole("region", { name: "Sièges Messagerie Pro" }))
  /** La section des sièges, dans la fiche d'ajout ou le détail ouvert. */
  const section = () => within(screen.getByRole("heading", { name: "Sièges Messagerie Pro" }).closest("section") ?? document.body)
  const aucuneSection = () => expect(screen.queryByRole("heading", { name: /^Sièges/ })).toBeNull()
  /** La fenêtre d'ajout, sur la fiche de l'outil. */
  const ouvrirLaFiche = (nom = "Messagerie Pro") => {
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    fireEvent.click(fenetre.getByRole("button", { name: new RegExp(`^${nom}`) }))
    return fenetre
  }
  const rendreLaFiche = (donnees: Partial<DonneesDesConnecteurs>) => {
    rendre(donnees)
    ouvrirLaFiche()
  }

  it("should show an administrator the ceiling, the designations in order and their state on the sheet of the tool, with no island on the screen, and nothing to a member without seats data", () => {
    rendreLaFiche({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: SIEGES })
    expect(screen.queryByRole("region", { name: /^Sièges/ })).toBeNull()
    const sieges = section()
    expect(sieges.getByText("3 sièges attribués sur 2 · 1 compte connecté")).toBeInTheDocument()
    const lignes = within(sieges.getByRole("list", { name: "Les sièges Messagerie Pro" })).getAllByRole("listitem")
    expect(lignes.map((ligne) => ligne.textContent)).toEqual([
      expect.stringContaining("Léa BernardDepuis le 1 décembre 2026 par Ada Martin · Compte connecté"),
      expect.stringContaining("Paul DurandDepuis le 2 décembre 2026 par Ada Martin · Pas encore connecté"),
      expect.stringContaining("Nadia FinetDepuis le 3 décembre 2026 par Ada Martin · Au-delà des 2 sièges : ne peut pas se connecter"),
    ])
    expect(sieges.getByText("Tous les sièges sont attribués : retirez-en un pour en attribuer un autre.")).toBeInTheDocument()
    expect(sieges.getByRole("button", { name: "Retirer le siège de Léa Bernard" })).toBeInTheDocument()
    cleanup()
    rendre({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE] })
    ouvrirLaFiche()
    aucuneSection()
  })

  it("should offer only members without a seat, and designate the one chosen", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { seats: SIEGES[0].seats } }))
    const libres = [{ ...SIEGES[0], seats: { ...SIEGES[0].seats!, used: 1, seats: [siege(LEA, "Léa Bernard", "01", true)] } }]
    rendreLaFiche({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: libres })
    const champ = section().getByRole("combobox", { name: "Attribuer un siège à un membre" })
    fireEvent.change(champ, { target: { value: "léa" } })
    expect(section().getByText("Aucun membre de ce nom.")).toBeInTheDocument()
    fireEvent.change(champ, { target: { value: "paul" } })
    fireEvent.click(section().getByRole("option", { name: "Paul Durand" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalled())
    expect(envois()).toEqual([{ url: "/api/platform/admin/connector-seats/messagerie", methode: "POST", corps: { userId: PAUL } }])
  })

  it("should say the refusals of a designation in French: every seat taken, the service not open, the ceiling unread", async () => {
    const vides = [{ ...SIEGES[0], seats: { ...SIEGES[0].seats!, used: 0, linked: 0, seats: [] } }]
    const refus = [
      { statut: 403, erreur: { code: "forbidden", details: { reason: "limit", limit: "host_seats_max", max: 2 } }, phrase: "Tous les sièges de ce service sont attribués (2)." },
      { statut: 403, erreur: { code: "not_enabled", details: { reason: "host_closed" } }, phrase: "Ce service n'est pas ouvert à votre organisation sur cette application. Demandez-le à l'équipe qui la gère." },
      { statut: 500, erreur: { code: "internal" }, phrase: "L'offre de l'organisation pour ce service n'a pas pu être lue : rien n'a été enregistré. Réessayez plus tard." },
    ]
    for (const { statut, erreur, phrase } of refus) {
      fetchMock.mockResolvedValueOnce(reponse(statut, { error: erreur }))
      rendreLaFiche({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: vides })
      fireEvent.change(section().getByRole("combobox", { name: "Attribuer un siège à un membre" }), { target: { value: "nadia" } })
      fireEvent.click(section().getByRole("option", { name: "Nadia Finet" }))
      expect(await section().findByRole("alert")).toHaveTextContent(phrase)
      cleanup()
    }
    expect(rafraichir).not.toHaveBeenCalled()
  })

  it("should say before removing a seat that the connected account goes with it, then remove it", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { removal: { userId: LEA, releasedLinkedIds: ["acc_1"] } } }))
    rendreLaFiche({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: SIEGES })
    fireEvent.click(section().getByRole("button", { name: "Retirer le siège de Léa Bernard" }))
    expect(section().getByText("Retirer le siège de Léa Bernard ? Son compte Messagerie Pro connecté sera désactivé, et cette personne ne pourra le reconnecter sans un nouveau siège.")).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(section().getByRole("button", { name: "Retirer le siège" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalled())
    expect(envois()).toEqual([{ url: `/api/platform/admin/connector-seats/messagerie/${LEA}`, methode: "DELETE", corps: undefined }])
    // Sans compte connecté, la question le dit autrement.
    fireEvent.click(section().getByRole("button", { name: "Retirer le siège de Paul Durand" }))
    expect(section().getByText("Retirer le siège de Paul Durand ? Cette personne ne pourra plus connecter de compte Messagerie Pro.")).toBeInTheDocument()
  })

  it("should tell a member only whether they hold a seat of each service, with no list and no gesture", () => {
    const AUTRE: OrgConnector = { ...HEBERGE, connector: "agenda", label: "Agenda Pro" }
    rendre({ connectors: [MAIL, CRM, HEBERGE, AUTRE], sieges: [{ connector: "messagerie", active: true, adopted: true, held: true, seats: null }, { connector: "agenda", active: true, adopted: true, held: false, seats: null }] })
    const vos = within(screen.getByRole("region", { name: "Vos sièges" }))
    expect(vos.getByText("Un siège Messagerie Pro vous est attribué.")).toBeInTheDocument()
    expect(vos.getByText("Agenda Pro : aucun siège ne vous est attribué. Demandez-en un à un administrateur.")).toBeInTheDocument()
    expect(vos.queryByRole("button")).toBeNull()
    expect(vos.queryByRole("combobox")).toBeNull()
    expect(screen.queryByRole("region", { name: /^Sièges/ })).toBeNull()
  })

  it("should keep the list and the removal but offer no designation when the ceiling could not be read", () => {
    const illisible = [{ ...SIEGES[0], seats: { ...SIEGES[0].seats!, max: null } }]
    rendreLaFiche({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: illisible })
    const sieges = section()
    expect(sieges.getByText("3 sièges attribués · 1 compte connecté")).toBeInTheDocument()
    expect(sieges.getByRole("status")).toHaveTextContent("Le plafond de l'offre n'a pas pu être lu : vous pouvez consulter et retirer les sièges, pas en attribuer. Réessayez plus tard.")
    expect(sieges.queryByRole("combobox")).toBeNull()
    // Sans plafond lu, aucune désignation ne se dit au-delà.
    const lignes = within(sieges.getByRole("list", { name: "Les sièges Messagerie Pro" })).getAllByRole("listitem")
    expect(lignes.map((ligne) => ligne.textContent)).toEqual([
      expect.stringContaining("Compte connecté"),
      expect.stringContaining("Pas encore connecté"),
      expect.stringContaining("Pas encore connecté"),
    ])
    expect(sieges.getByRole("button", { name: "Retirer le siège de Nadia Finet" })).toBeInTheDocument()
  })

  it("should hide the island of a ceiling of 0 with no one designated, and keep only the removal while designations remain", () => {
    const fermes = [{ ...SIEGES[0], seats: { max: 0, used: 0, linked: 0, seats: [] } }]
    rendreLaFiche({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: fermes })
    aucuneSection()
    expect(screen.queryByRole("region", { name: "Vos sièges" })).toBeNull()
    cleanup()
    const restants = [{ ...SIEGES[0], seats: { max: 0, used: 1, linked: 0, seats: [siege(PAUL, "Paul Durand", "02", false)] } }]
    rendreLaFiche({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: restants })
    const sieges = section()
    expect(sieges.getByText("L'offre n'ouvre plus aucun siège : retirez ceux qui restent.")).toBeInTheDocument()
    expect(sieges.getByText(/L'offre n'ouvre aucun siège : ne peut pas se connecter/)).toBeInTheDocument()
    expect(sieges.queryByRole("combobox")).toBeNull()
    expect(sieges.getByRole("button", { name: "Retirer le siège de Paul Durand" })).toBeInTheDocument()
  })

  it("should keep only the list and the removal of a disabled connector, and hide it once no one is designated", async () => {
    fetchMock.mockResolvedValue(reponse(200, { data: { removal: { userId: PAUL, releasedLinkedIds: [] } } }))
    const inactif = [{ ...SIEGES[0], active: false }]
    rendre({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: inactif })
    const sieges = ilot()
    expect(sieges.getByText("3 sièges attribués sur 2 · 1 compte connecté")).toBeInTheDocument()
    expect(sieges.getByRole("status")).toHaveTextContent("Messagerie Pro n'est plus actif dans l'organisation : vous pouvez consulter et retirer les sièges, pas en attribuer.")
    expect(sieges.queryByRole("combobox")).toBeNull()
    expect(sieges.queryByText("Tous les sièges sont attribués : retirez-en un pour en attribuer un autre.")).toBeNull()
    expect(within(sieges.getByRole("list", { name: "Les sièges Messagerie Pro" })).getAllByRole("listitem")).toHaveLength(3)
    fireEvent.click(sieges.getByRole("button", { name: "Retirer le siège de Paul Durand" }))
    fireEvent.click(ilot().getByRole("button", { name: "Retirer le siège" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalled())
    expect(envois()).toEqual([{ url: `/api/platform/admin/connector-seats/messagerie/${PAUL}`, methode: "DELETE", corps: undefined }])
    cleanup()
    rendre({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: [{ ...inactif[0], seats: { max: 2, used: 0, linked: 0, seats: [] } }] })
    expect(screen.queryByRole("region", { name: /^Sièges/ })).toBeNull()
  })

  it("should say a connector never adopted, with seats designated ahead, is not adopted yet, and keep only the list and the removal", () => {
    const avance = [{ ...SIEGES[0], active: false, adopted: false, seats: { max: 2, used: 1, linked: 0, seats: [siege(PAUL, "Paul Durand", "02", false)] } }]
    rendre({ ...ADMINISTRE, connectors: [MAIL, CRM, { ...HEBERGE, state: "inactive", activatedAt: null, activatedBy: null, closedBy: null }], sieges: avance })
    const sieges = ilot()
    expect(sieges.getByText("1 siège attribué sur 2 · 0 compte connecté")).toBeInTheDocument()
    expect(sieges.getByRole("status")).toHaveTextContent(
      "Messagerie Pro n'a pas encore été adopté par l'organisation : vous pouvez consulter et retirer les sièges désignés d'avance, pas en attribuer.",
    )
    expect(sieges.queryByText(/n'est plus actif/)).toBeNull()
    expect(sieges.queryByRole("combobox")).toBeNull()
    expect(sieges.getByText(/Pas encore connecté/)).toBeInTheDocument()
    expect(sieges.getByRole("button", { name: "Retirer le siège de Paul Durand" })).toBeInTheDocument()
  })

  it("should say a designation beyond a ceiling of one seat in the singular", () => {
    const un = [{ ...SIEGES[0], seats: { ...SIEGES[0].seats!, max: 1 } }]
    rendreLaFiche({ ...ADMINISTRE, connectors: [MAIL, CRM, HEBERGE], sieges: un })
    expect(section().getByText("3 sièges attribués sur 1 · 1 compte connecté")).toBeInTheDocument()
    expect(section().getAllByText(/Au-delà de l'unique siège : ne peut pas se connecter/)).toHaveLength(2)
  })

  it("should let an administrator take their own seat on the sheet, before any account is linked, and send them there when the departure is refused", async () => {
    const MS_HEBERGE: OrgConnector = { ...CRM, connector: "microsoft", label: "Microsoft 365", functions: [] }
    const vides = [{ ...SIEGES[0], connector: "microsoft", seats: { max: 2, used: 0, linked: 0, seats: [] } }]
    fetchMock.mockResolvedValueOnce(reponse(403, { error: { code: "forbidden", details: { reason: "seat_required", administrators: [{ name: "Léa Bernard" }] } } }))
    rendre({ ...ADMINISTRE, connectors: [MAIL, CRM, MS_HEBERGE], sieges: vides })
    const fenetre = ouvrirLaFiche("Microsoft 365")
    fireEvent.click(fenetre.getByRole("button", { name: "Connecter mon compte Microsoft 365" }))
    expect(await fenetre.findByText("Aucun siège ne vous est attribué pour ce service. Attribuez-vous-en un dans « Sièges Microsoft 365 », sur cette fiche.")).toBeInTheDocument()
    fetchMock.mockResolvedValueOnce(reponse(200, { data: {} }))
    fireEvent.click(fenetre.getByRole("button", { name: "M'attribuer un siège" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalled())
    expect(envois().at(-1)).toEqual({ url: "/api/platform/admin/connector-seats/microsoft", methode: "POST", corps: { userId: LEA } })
  })

  it("should drop the refusal once the seat is taken", async () => {
    const MS_HEBERGE: OrgConnector = { ...CRM, connector: "microsoft", label: "Microsoft 365", functions: [] }
    const de = (seats: ReturnType<typeof siege>[]) => ({ ...ADMINISTRE, connectors: [MAIL, CRM, MS_HEBERGE], sieges: [{ ...SIEGES[0], connector: "microsoft", seats: { max: 2, used: seats.length, linked: 0, seats } }] })
    fetchMock.mockResolvedValueOnce(reponse(403, { error: { code: "forbidden", details: { reason: "seat_required" } } }))
    const { rerender } = rendre(de([]))
    const fenetre = ouvrirLaFiche("Microsoft 365")
    fireEvent.click(fenetre.getByRole("button", { name: "Connecter mon compte Microsoft 365" }))
    expect(await fenetre.findByText(/Aucun siège ne vous est attribué pour ce service/)).toBeInTheDocument()
    rerender(ecran(de([siege(LEA, "Léa Bernard", "01", false)]), {}))
    expect(fenetre.queryByText(/Aucun siège ne vous est attribué pour ce service/)).toBeNull()
  })

  it("should put the seats in the drawer of a connector of the tool, without offering a second seat to who holds one", () => {
    const sieges = [{ ...SIEGES[0], connector: "crm", seats: { max: 5, used: 1, linked: 1, seats: [siege(LEA, "Léa Bernard", "01", true)] } }]
    rendre({ ...ADMINISTRE, sieges }, { vue: { compte: BANQUE.id } })
    const detail = detailDe(BANQUE)
    expect(detail.getByRole("heading", { name: "Sièges Crm Pro" })).toBeInTheDocument()
    expect(detail.getByRole("combobox", { name: "Attribuer un siège à un membre" })).toBeInTheDocument()
    expect(detail.queryByRole("button", { name: "M'attribuer un siège" })).toBeNull()
  })
})

describe("EcranConnecteurs, the sends of a hosted account", () => {
  const LE_MIEN: AccountView = { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d61", label: "Ma messagerie", neverShared: true, sends: true }
  const envoi = (id: string, plus: object = {}) => ({ id, at: "2026-12-29T09:12:00.000000Z", account: { id: LE_MIEN.id, label: LE_MIEN.label }, function: "messagerie.reply", target: "c-1", messageId: "m-1", result: "sent", ...plus })

  it("should read them on request, page by page, and say each outcome", async () => {
    rendre({ accounts: [LE_MIEN] }, { vue: { compte: LE_MIEN.id } })
    const section = within(detailDe(LE_MIEN).getByRole("heading", { name: "Envois" }).closest("section") ?? document.body)
    expect(section.getByText(/sans leur texte\. Liste visible de vous seul dans le Service ; chaque ligne s'efface après 90 jours\./)).toBeInTheDocument()
    expect(envois()).toEqual([])
    fetchMock.mockResolvedValueOnce(reponse(200, { data: { sends: [envoi("a"), envoi("b", { result: "uncertain", messageId: null, account: null })], nextCursor: "abc=" } }))
    fireEvent.click(section.getByRole("button", { name: "Voir les envois" }))
    const lignes = () => section.getAllByRole("listitem").map((ligne) => ligne.textContent)
    await waitFor(() => expect(lignes()).toHaveLength(2))
    expect(lignes()).toEqual([
      expect.stringMatching(/^29 décembre 2026 à \d\d:12 · reply vers c-1 · Envoyé · message m-1$/),
      expect.stringMatching(/ · reply vers c-1 · Issue inconnue : il a pu partir · compte supprimé$/),
    ])
    fetchMock.mockResolvedValueOnce(reponse(200, { data: { sends: [envoi("c", { result: "refused", messageId: null })], nextCursor: null } }))
    fireEvent.click(section.getByRole("button", { name: "Voir plus" }))
    await waitFor(() => expect(lignes()).toHaveLength(3))
    expect(section.queryByRole("button")).toBeNull()
    expect(envois().map((un) => un.url)).toEqual([`/api/platform/connector-sends/${LE_MIEN.connector}`, `/api/platform/connector-sends/${LE_MIEN.connector}?cursor=abc%3D`])
  })

  it("should say a recipient or a message id that cannot be read, and name no recipient when there is none", async () => {
    rendre({ accounts: [LE_MIEN] }, { vue: { compte: LE_MIEN.id } })
    const section = within(detailDe(LE_MIEN).getByRole("heading", { name: "Envois" }).closest("section") ?? document.body)
    const sends = [envoi("a", { target: null, unreadable: ["target"] }), envoi("b", { messageId: null, unreadable: ["messageId"] }), envoi("c", { target: null })]
    fetchMock.mockResolvedValueOnce(reponse(200, { data: { sends, nextCursor: null } }))
    fireEvent.click(section.getByRole("button", { name: "Voir les envois" }))
    await waitFor(() => expect(section.getAllByRole("listitem")).toHaveLength(3))
    expect(section.getAllByRole("listitem").map((ligne) => ligne.textContent)).toEqual([
      expect.stringMatching(/ · reply · destinataire illisible · Envoyé · message m-1$/),
      expect.stringMatching(/ · reply vers c-1 · Envoyé · identifiant du message illisible$/),
      expect.stringMatching(/ · reply · Envoyé · message m-1$/),
    ])
  })

  it("should say who reads the list of an account that can be shared, and name the person who sent from it", async () => {
    const PARTAGEABLE: AccountView = { ...LE_MIEN, neverShared: undefined }
    rendre({ accounts: [PARTAGEABLE] }, { vue: { compte: PARTAGEABLE.id } })
    const section = within(detailDe(PARTAGEABLE).getByRole("heading", { name: "Envois" }).closest("section") ?? document.body)
    expect(section.getByText(/sans leur texte\. Visible de vous et, si le compte vous a été partagé, de la personne qui le tient\. Chaque ligne s'efface après 90 jours\./)).toBeInTheDocument()
    expect(section.queryByText(/visible de vous seul/)).toBeNull()
    fetchMock.mockResolvedValueOnce(reponse(200, { data: { sends: [envoi("a", { by: { name: "Paul Durand" } }), envoi("b", { by: { name: null } }), envoi("c"), envoi("d", { account: null, unshared: true })], nextCursor: null } }))
    fireEvent.click(section.getByRole("button", { name: "Voir les envois" }))
    await waitFor(() => expect(section.getAllByRole("listitem")).toHaveLength(4))
    expect(section.getAllByRole("listitem").map((ligne) => ligne.textContent)).toEqual([
      expect.stringMatching(/ · reply vers c-1 · par Paul Durand · Envoyé · message m-1$/),
      expect.stringMatching(/ · reply vers c-1 · par une personne qui n'est plus membre · Envoyé · message m-1$/),
      expect.stringMatching(/ · reply vers c-1 · Envoyé · message m-1$/),
      expect.stringMatching(/ · message m-1 · compte qui n'est plus partagé avec vous$/),
    ])
  })

  it("should show no such section for an account that does not say it", () => {
    rendre({ accounts: [BANQUE] }, { vue: { compte: BANQUE.id } })
    expect(detailDe(BANQUE).queryByRole("heading", { name: "Envois" })).toBeNull()
  })
})

describe("EcranConnecteurs, a tool whose accounts are never shared", () => {
  const RESEAU: OrgConnector = { ...CRM, connector: "reseau", label: "Réseau Pro", accountsNeverShared: true }
  const FORMULAIRE: ConnectorAccountForm = { connector: "reseau", label: "Réseau Pro", hosted: { ready: true }, ownerKinds: ["user"], probe: { available: false, balance: false }, fields: [], settings: [] }
  const LE_MIEN: AccountView = { ...BANQUE, id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d51", label: "Mon réseau", connector: "reseau", neverShared: true }
  const PHRASE = "Ce connecteur est personnel : vous seul vous en servez, il ne se partage pas."
  const RESEAUX: Partial<DonneesDesConnecteurs> = { accounts: [LE_MIEN], connectors: [MAIL, RESEAU], formulaires: [FORMULAIRE] }

  it("should offer no share when adding it, only the sentence that says it stays personal", () => {
    rendre({ ...RESEAUX, accounts: [BANQUE] })
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    const fiche = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    fireEvent.click(fiche.getByRole("button", { name: /^Réseau Pro/ }))
    expect(fiche.getByText(PHRASE)).toBeInTheDocument()
    expect(fiche.queryByRole("combobox")).toBeNull()
    expect(fiche.getByRole("button", { name: "Relier mon compte Réseau Pro" })).toBeInTheDocument()
  })

  it("should offer neither the share field nor the share journal in its detail, even with rules read by the page", () => {
    rendre({ ...RESEAUX, ...ADMINISTRE, partages: { [LE_MIEN.id]: PARTAGES_DE_BANQUE } }, { vue: { compte: LE_MIEN.id } })
    const detail = detailDe(LE_MIEN)
    expect(detail.getByText(PHRASE)).toBeInTheDocument()
    expect(detail.queryByRole("combobox")).toBeNull()
    expect(detail.queryByRole("button", { name: /journal/i })).toBeNull()
  })

  it("should show an administrator the accounts of the others and disconnect one after a question; nothing to a member", async () => {
    const id = "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d52"
    const jamaisPartages = [{ id, label: "Réseau de Paul", connector: "reseau", status: "active" as const, owner: { kind: "user" as const, name: "Paul Durand" }, createdAt: "2026-12-01T09:00:00.000Z" }]
    fetchMock.mockResolvedValue(reponse(200, { data: { account: { id } } }))
    rendre({ ...RESEAUX, ...ADMINISTRE, jamaisPartages })
    const ilot = within(screen.getByRole("region", { name: /Comptes personnels des membres/ }))
    expect(ilot.getAllByText("Paul Durand").length).toBeGreaterThan(0)
    expect(ilot.getByText("Connecté")).toBeInTheDocument()
    fireEvent.click(ilot.getByRole("button", { name: "Débrancher le compte Réseau Pro de Paul Durand" }))
    expect(envois()).toEqual([])
    expect(ilot.getByText(/Ce n'est pas une interdiction : cette personne peut le reconnecter\. Pour l'en empêcher, retirez-lui son siège Réseau Pro s'il en faut un, bloquez Réseau Pro pour l'organisation, ou retirez-la de l'organisation\. Sa session reste ouverte chez Réseau Pro\./)).toBeInTheDocument()
    fireEvent.click(ilot.getByRole("button", { name: "Débrancher" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalled())
    expect(envois()).toEqual([{ url: `/api/platform/admin/accounts/${id}/disable`, methode: "POST", corps: {} }])
    cleanup()
    rendre(RESEAUX)
    expect(screen.queryByText("Comptes personnels des membres")).toBeNull()
  })
})
