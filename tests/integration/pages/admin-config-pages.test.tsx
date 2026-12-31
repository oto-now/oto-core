// Les pages `/admin/*` du tableau de bord (E08-S03, AC1) : l'accès décidé par `isOrgAdmin` de
// l'identité, avant tout appel de service ; le même droit pose le fil de l'en-tête (E05-S09 partie d2). « Connecteurs »
// sert la même vue à tout membre : les comptes qu'il voit, les partages des siens et du compte ouvert ; à qui administre,
// en plus, l'impact de chaque désactivation.
// « Organisation » porte aussi la marque et le Contexte de Tout le monde (E05-S11, AC-22, AC-24) ; « Drapeaux »
// et « Accès plateforme » n'ont plus d'adresse : 404 (E11-S07).
// Session de l'hôte et services du paquet simulés ; `isOrgAdmin`, `readBrand` et les écrans sont les vrais.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { readOrgView } from "@otomata_tech/oto_platform/api"
import type { NodeView } from "@otomata_tech/oto_platform/schemas"
import type { AccountView } from "@otomata_tech/oto_platform/schemas"
import {
  accountOwnerChoices,
  deactivationImpacts,
  listAccountRules,
  listConnectorsForOrg,
  listMembers,
  listOrgAccounts,
  listShares,
  listTeams,
  loadNode,
  orgConnectorAccountForms,
  orgConnectorApplications,
  platformPrivateConnectors,
  orgConnectorSeats,
  orgLimitsView,
  previewContext,
  type Identity,
  type PlatformDb,
} from "@otomata_tech/oto_platform/server"
import ConnecteursPage, { metadata as connecteursMetadata } from "@/app/(dashboard)/admin/connectors/page"
import OrganisationPage, { metadata as organisationMetadata } from "@/app/(dashboard)/admin/organization/page"
import AdminPage from "@/app/(dashboard)/admin/page"
import { getPlatformIdentitySafely, getRequestOrigin, type PlatformSession } from "@/lib/plateforme/session"
import { simulerLesDialogues } from "../../helpers/dialogue"

vi.mock("@/lib/plateforme/session", () => ({ getPlatformIdentitySafely: vi.fn(), getRequestOrigin: vi.fn(async () => "https://demo.example.test") }))

vi.mock("@/lib/actions/auth", () => ({ logoutAction: vi.fn() }))

// redirect() lève NEXT_REDIRECT dans Next : le mock lève aussi, le rendu s'arrête comme en production.
// La navigation et le fournisseur de relecture du layout lisent le routeur, absent ici.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
  usePathname: () => "/",
  useRouter: () => ({ refresh: vi.fn() }),
}))

vi.mock("@otomata_tech/oto_platform/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@otomata_tech/oto_platform/server")>()),
  listConnectorsForOrg: vi.fn(),
  listOrgAccounts: vi.fn(),
  listMembers: vi.fn(),
  listAccountRules: vi.fn(),
  listTeams: vi.fn(),
  accountOwnerChoices: vi.fn(async () => ({ user: true, org: false, teams: [] })),
  deactivationImpacts: vi.fn(),
  listShares: vi.fn(),
  // Les formulaires de compte, connecteurs privés de l'organisation compris (lus en base) : ceux de l'instance ici.
  orgConnectorAccountForms: vi.fn(async () => (await importOriginal<typeof import("@otomata_tech/oto_platform/server")>()).connectorAccountForms()),
  // Les sièges des services payés par l'application : aucun ici, sauf pour leurs propres cas.
  orgConnectorSeats: vi.fn(async () => []),
  // Les capacités de l'organisation : aucune limite ici, sauf pour leur propre cas.
  orgLimitsView: vi.fn(async () => ({ members: null, teams: null, connectors: null, hostSeats: {}, raiseUrl: null })),
  // L'application OAuth des connecteurs privés : aucune ici, sauf pour son propre cas.
  orgConnectorApplications: vi.fn(async () => []),
  // Les connecteurs personnalisés : `null` hors de l'équipe plateforme, ce que le service décide.
  platformPrivateConnectors: vi.fn(async () => null),
  loadNode: vi.fn(),
  // L'aperçu du Contexte servi de la même page (E05-S13, lot A), vide ici.
  previewContext: vi.fn(async () => ({ text: "", blocks: [], budget: 20_000, served: null, candidates: [] })),
  // L'option « Retours visibles » de la même page (1.4.13), éteinte ici.
  listFlags: vi.fn(async () => [{ name: "feedback_visible", description: "Retours visibles.", enabled: false }]),
}))

vi.mock("@otomata_tech/oto_platform/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@otomata_tech/oto_platform/api")>()),
  readOrgView: vi.fn(),
}))

// Les services qui liraient la base sont simulés : un client vide suffit.
const SESSION: PlatformSession = { user: { id: "user-1", email: "claire@demo.test" }, accessToken: "session-token", host: "demo.localhost:3000", db: {} as PlatformDb }

type Profil = "admin" | "member" | "staff-member"

function identite(profil: Profil, brand: Identity["org"]["brand"] = {}): Identity {
  return {
    org: { id: "org-1", slug: "demo", name: "Démo", prefix: "demo", brand, domains: null },
    user: { id: SESSION.user.id, email: SESSION.user.email, name: "Claire Morel" },
    member: { role: profil === "admin" ? "admin" : "member", profile: {} },
    teams: [],
    // Membre simple de l'organisation et de l'équipe plateforme, avec un accès en cours (fiche D17).
    isStaff: profil === "staff-member",
    viaGrant: false,
    hasOpenGrant: profil === "staff-member",
  }
}

const connecte = (profil: Profil, brand: Identity["org"]["brand"] = {}) => ({ data: { identity: identite(profil, brand), session: SESSION } })
const fil = () => screen.queryByRole("navigation", { name: "Chemin" })
const organisation = (saved?: string) => OrganisationPage({ searchParams: Promise.resolve(saved ? { saved } : {}) })

// Le Contexte de Tout le monde, tel que `loadNode` le rend, réduit à son chemin et ses blocs publiés : la page
// n'en lit que les blocs, d'où l'assertion sur un nœud partiel.
const CONTEXTE = {
  path: "contexte",
  blocks: [{ id: "bloc-1", ref: "b1", type: "paragraph", text: "Nous vendons des pompes.", data: {}, key: null, position: 1, revision: 1, provenance: {} }],
} as unknown as NodeView

const SERVICES = [readOrgView, listConnectorsForOrg, listOrgAccounts, listTeams, deactivationImpacts, listShares, loadNode, previewContext]

// `fil` : Connecteurs n'est plus rangé dans le menu de l'entreprise mais au pied du rail (E05-S11, AC-32) : sans groupe, sans fil.
const PAGES = [
  { nom: "/admin/organization", rendre: () => organisation(), titre: "Organisation", lecture: readOrgView, fil: true },
  { nom: "/admin/connectors", rendre: () => ConnecteursPage({}), titre: "Connecteurs", lecture: listConnectorsForOrg, fil: false },
]
const [PAGE_ORGANISATION] = PAGES

/** Un compte personnel de qui regarde, qu'il gère : la page en lit les partages. */
const MON_COMPTE: AccountView = { id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e", label: "Mail Claire", connector: "mail", owner: { kind: "user", userId: "user-1", userName: "Claire Morel" }, mode: "simule", status: "active", viewerLevel: "manage", description: null, lastProbe: null }
/** Un compte de l'organisation que qui regarde gère, et celui qu'un autre partage avec lui. */
const COMPTE_COMMUN: AccountView = { ...MON_COMPTE, id: "7c3a4d2e-5f6b-4c7d-9e8f-0a1b2c3d4e5f", label: "Mail commun", owner: { kind: "org" } }
const COMPTE_DE_PAUL: AccountView = { ...MON_COMPTE, id: "8d4b5e3f-6a7c-4d8e-8f9a-1b2c3d4e5f6a", label: "Mail Paul", owner: { kind: "user", userId: "user-2", userName: "Paul Durand" }, viewerLevel: "read" }
const PARTAGES = { id: MON_COMPTE.id, label: MON_COMPTE.label, owner: { kind: "user" as const, teamId: null, userId: "user-1" }, viewerLevel: 4 as const, rules: [], general: { id: "regle-1", level: "write" as const } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readOrgView).mockResolvedValue({
    name: "Démo",
    slug: "demo",
    prefix: "demo",
    tools: [],
    hosts: [],
    domains: "",
    routing: { threshold: null, gap: null },
    contact: null,
  })
  vi.mocked(listConnectorsForOrg).mockResolvedValue([
    { connector: "mail", label: "mail", state: "active", activatedAt: "2026-09-24T10:00:00.000Z", activatedBy: null, functions: [], closedBy: null, accountModes: ["simule"] },
  ])
  vi.mocked(listOrgAccounts).mockResolvedValue([])
  vi.mocked(listMembers).mockResolvedValue([])
  vi.mocked(listTeams).mockResolvedValue([])
  vi.mocked(deactivationImpacts).mockResolvedValue({ mail: { functions: [], procedures: [], accounts: 0 } })
  vi.mocked(listShares).mockResolvedValue([])
  vi.mocked(loadNode).mockResolvedValue(CONTEXTE)
})

afterEach(() => {
  cleanup()
})

describe("/admin/* pages of the dashboard (AC1)", () => {
  it.each([PAGE_ORGANISATION])("should tell a member who does not administer the organisation that $nom is reserved, calling no service", async ({ rendre, titre }) => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("member"))

    render(await rendre())

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(titre)
    expect(screen.getByRole("alert")).toHaveTextContent("Cette page est réservée aux administrateurs de Démo.")
    for (const service of SERVICES) expect(service).not.toHaveBeenCalled()
    // Le fil suit le menu de l'entreprise : à qui n'administre pas, aucun écran d'administration.
    expect(fil()).toBeNull()
    // Ni marque ni Contexte à qui n'administre pas (E05-S11, AC-22, AC-24).
    expect(screen.queryByRole("region", { name: "La couleur" })).toBeNull()
  })

  it.each(PAGES)("should serve $nom to a plain member of the platform team with an access in progress (D17), with the session's client", async ({ rendre, lecture, fil: avecFil }) => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("staff-member"))

    await act(async () => {
      render(await rendre())
    })

    expect(lecture).toHaveBeenCalledWith(SESSION.db, identite("staff-member"))
    expect(screen.queryByRole("alert")).toBeNull()
    expect(fil() !== null).toBe(avecFil)
  })

  it("should serve a member who does not administer the same list on /admin/connectors: the accounts they see, the directory, the shares of their own, neither the impacts nor the tools of the organisation", async () => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("member"))
    vi.mocked(listOrgAccounts).mockResolvedValue([MON_COMPTE, COMPTE_COMMUN, COMPTE_DE_PAUL])
    vi.mocked(listAccountRules).mockResolvedValue(PARTAGES)

    await act(async () => {
      render(await ConnecteursPage({}))
    })

    // L'annuaire se lit pour le partage dès l'ajout, comme les équipes.
    for (const service of [listOrgAccounts, listConnectorsForOrg, listTeams, listMembers]) expect(service).toHaveBeenCalledWith(SESSION.db, identite("member"))
    // Les partages de son seul compte personnel : ni ceux d'un compte commun fermé, ni ceux du compte d'un autre.
    expect(vi.mocked(listAccountRules).mock.calls).toEqual([[SESSION.db, identite("member"), MON_COMPTE.id]])
    expect(deactivationImpacts).not.toHaveBeenCalled()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.queryByRole("region", { name: "Outils de l'organisation" })).toBeNull()
    const ligne = (libelle: string) => within(screen.getByRole("link", { name: libelle }).closest("tr") ?? document.body)
    // « À moi » se décide sur l'identité de la session : son compte dit ses partages, celui de Paul qui le partage.
    expect(ligne("Mail Claire").getByText("Toute l'organisation")).toBeInTheDocument()
    expect(ligne("Mail Claire").getByText("Partagé par vous")).toBeInTheDocument()
    expect(ligne("Mail Paul").getByText("Partagé par Paul Durand")).toBeInTheDocument()
    expect(within(screen.getByRole("radiogroup", { name: "Filtrer les connecteurs" })).getByRole("radio", { name: "À moi · 1" })).toBeInTheDocument()
    expect(fil()).toBeNull()
  })

  it("should read the shares of the account the address opens when the person manages it, and open its detail", async () => {
    simulerLesDialogues()
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("admin"))
    vi.mocked(listOrgAccounts).mockResolvedValue([MON_COMPTE, COMPTE_COMMUN, COMPTE_DE_PAUL])
    vi.mocked(listAccountRules).mockResolvedValue(PARTAGES)

    await act(async () => {
      render(await ConnecteursPage({ searchParams: Promise.resolve({ connector: COMPTE_COMMUN.id }) }))
    })

    expect(vi.mocked(listAccountRules).mock.calls.map((appel) => appel[2])).toEqual([MON_COMPTE.id, COMPTE_COMMUN.id])
    expect(listMembers).toHaveBeenCalledWith(SESSION.db, identite("admin"))
    const detail = within(screen.getByRole("dialog", { name: "Mail commun" }))
    // Le partage, pour qui gère : le champ d'ajout directement dans « Qui peut s'en servir ».
    expect(detail.getByRole("combobox", { name: "Ajouter une personne ou une équipe" })).toBeInTheDocument()
    // La gouvernance de l'administrateur est un geste sur l'outil, dans le détail : plus d'îlot des outils.
    expect(detail.getByRole("button", { name: "Bloquer… mail pour l'organisation" })).toBeInTheDocument()
    expect(screen.queryByRole("region", { name: "Outils de l'organisation" })).toBeNull()

  })

  it("should give an administrator of /admin/organization the brand of the identity, and say it was saved on ?saved=1 (E05-S11, AC-22 ; E11-S07, AC-b6)", async () => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("admin", { theme: "lagune", logo_url: "https://example.com/logo.png" }))
    await act(async () => {
      render(await organisation("1"))
    })

    expect(screen.getByRole("region", { name: "L’entreprise" }).querySelector("img")).toHaveAttribute("src", "https://example.com/logo.png")
    expect(screen.getByLabelText("Adresse du logo (https)")).toHaveValue("https://example.com/logo.png")
    expect(within(screen.getByRole("region", { name: "La couleur" })).getByRole("radio", { name: "Lagune" })).toBeChecked()
    expect(within(screen.getByRole("region", { name: "La couleur" })).getByRole("status")).toHaveTextContent("Marque enregistrée.")
  })

  it("should read the Contexte of Tout le monde with the session's client for an administrator, and open it by « Modifier » (E05-S11, AC-24)", async () => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("admin"))
    await act(async () => {
      render(await organisation())
    })

    expect(loadNode).toHaveBeenCalledWith(SESSION.db, identite("admin"), { path: "contexte" })
    expect(previewContext).toHaveBeenCalledWith(SESSION.db, identite("admin"), {})
    const contexte = within(screen.getByRole("region", { name: "Contexte · Tout le monde" }))
    expect(contexte.getByText("Nous vendons des pompes.")).toBeInTheDocument()
    expect(contexte.getByRole("link", { name: "Modifier" })).toHaveAttribute("href", "/n/contexte")
  })

  it("should read the impact of blocking each open tool for the connectors page, and put it in the confirmation", async () => {
    simulerLesDialogues()
    vi.mocked(deactivationImpacts).mockResolvedValue({ mail: { functions: [], procedures: ["ventes/qualifier_prospects"], accounts: 0 } })
    // « mail », sans formulaire, ne s'ajoute que pour l'organisation : sa carte paraît à qui peut la doter.
    vi.mocked(accountOwnerChoices).mockResolvedValueOnce({ user: true, org: true, teams: [] })
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("admin"))
    render(await ConnecteursPage({}))
    expect(deactivationImpacts).toHaveBeenCalledWith(SESSION.db, identite("admin"), ["mail"])
    expect(listOrgAccounts).toHaveBeenCalledWith(SESSION.db, identite("admin"))

    // L'impact simulé, indexé par le nom du connecteur, arrive dans la confirmation du blocage (AC5).
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    fireEvent.click(screen.getByRole("button", { name: "Bloquer mail pour l'organisation" }))
    expect(screen.getByRole("alertdialog", { name: "Bloquer mail pour toute l'organisation ?" })).toHaveTextContent("1 procédure publiée s'arrêtera à l'étape qui appelle mail.")

    // L'hôte sert le nom de l'organisation : « mail », ouvert à toute l'organisation, se propose « mail · Démo ».
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Annuler" }))
    const fenetre = within(screen.getByRole("dialog", { name: "Ajouter un connecteur" }))
    fireEvent.click(fenetre.getByRole("button", { name: /^mail/ }))
    expect(fenetre.getByLabelText("Nom")).toHaveValue("mail · Démo")
  })

  it("should read the seats of the services paid by the application for the connectors page, and leave the rest of the page when they fail", async () => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("admin"))
    vi.mocked(orgConnectorSeats).mockResolvedValueOnce([{ connector: "mail", active: true, adopted: true, held: false, seats: { max: 2, used: 0, linked: 0, seats: [] } }])
    render(await ConnecteursPage({}))
    expect(orgConnectorSeats).toHaveBeenCalledWith(SESSION.db, identite("admin"))
    expect(within(screen.getByRole("region", { name: "Sièges mail" })).getByText("0 siège attribué sur 2 · 0 compte connecté")).toBeInTheDocument()
    cleanup()

    // Les capacités de l'hôte illisibles : le bloc manque, la panne est dite au journal du serveur, l'écran reste.
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.mocked(orgConnectorSeats).mockRejectedValueOnce(new Error("source down"))
    render(await ConnecteursPage({}))
    expect(screen.queryByRole("region", { name: /^Sièges/ })).toBeNull()
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Connecteurs")
    expect(errors.mock.calls.flat().join(" ")).toContain("[admin/connectors] the seats could not be read")
    errors.mockRestore()
  })

  it("should read the ceiling of connectors per owner for a member too, and grey nothing when the limits cannot be read", async () => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("member"))
    const boutonDAjout = async () => {
      vi.mocked(orgConnectorAccountForms).mockResolvedValueOnce([{ connector: "mail", label: "mail", ownerKinds: ["user"], probe: { available: false, balance: false }, fields: [], settings: [] }])
      render(await ConnecteursPage({}))
      fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
      fireEvent.click(within(screen.getByRole("dialog", { name: "Ajouter un connecteur" })).getByRole("button", { name: /^mail/ }))
      return screen.getByRole("button", { name: "Ajouter le connecteur" })
    }
    vi.mocked(orgLimitsView).mockResolvedValueOnce({ members: null, teams: null, connectors: null, hostSeats: {}, raiseUrl: null, accountsPerOwnerMax: 0 })
    expect(await boutonDAjout()).toBeDisabled()
    expect(orgLimitsView).toHaveBeenLastCalledWith(SESSION.db, identite("member"))
    cleanup()

    vi.mocked(orgLimitsView).mockRejectedValueOnce(new Error("source down"))
    expect(await boutonDAjout()).toBeEnabled()
  })

  it("should read the OAuth applications of the private connectors with the public address of the request, or none when it is not known, and show each to the administrator", async () => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("admin"))
    vi.mocked(orgConnectorApplications).mockResolvedValueOnce([
      { connector: "custom_0a1b2c3d", label: "ERP", state: "missing", clientId: null, updatedAt: null, sentTo: "id.erp.example", otherAddresses: [], boundTo: "liaison", redirectUri: "https://demo.example.test/retour" },
    ])
    render(await ConnecteursPage({}))
    expect(orgConnectorApplications).toHaveBeenLastCalledWith(SESSION.db, identite("admin"), { origin: "https://demo.example.test" })
    expect(within(screen.getByRole("region", { name: "Application OAuth de ERP" })).getByText("https://demo.example.test/retour")).toBeInTheDocument()
    cleanup()

    vi.mocked(getRequestOrigin).mockResolvedValueOnce(null)
    render(await ConnecteursPage({}))
    expect(orgConnectorApplications).toHaveBeenLastCalledWith(SESSION.db, identite("admin"), { origin: null })
  })

  it("should ask the service for the custom connectors, and show none of them, nor their creation, when it answers that the person is not of the platform team", async () => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(connecte("admin"))
    render(await ConnecteursPage({}))
    expect(platformPrivateConnectors).toHaveBeenLastCalledWith(SESSION.db, identite("admin"))
    expect(screen.queryByRole("region", { name: "Connecteurs personnalisés" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    expect(screen.queryByRole("button", { name: /Connecteur personnalisé/ })).toBeNull()
    cleanup()

    vi.mocked(platformPrivateConnectors).mockResolvedValueOnce([])
    render(await ConnecteursPage({}))
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un connecteur" }))
    expect(screen.getByRole("button", { name: /Connecteur personnalisé/ })).toBeInTheDocument()
  })

  it.each(PAGES)("should send a visitor without a session from $nom to /login, and say a failed identity", async ({ rendre }) => {
    vi.mocked(getPlatformIdentitySafely).mockResolvedValue({ error: { code: "unauthenticated" } })
    await expect(rendre()).rejects.toThrow("NEXT_REDIRECT:/login")

    vi.mocked(getPlatformIdentitySafely).mockResolvedValue(null)
    render(await rendre())
    expect(screen.getByRole("alert")).toHaveTextContent("Une erreur est survenue. Réessayez.")
    for (const service of SERVICES) expect(service).not.toHaveBeenCalled()
  })

  it("should open /admin on the organisation, and title the pages out of the index", () => {
    expect(() => AdminPage()).toThrow("NEXT_REDIRECT:/admin/organization")
    for (const [metadata, titre] of [
      [organisationMetadata, "Organisation"],
      [connecteursMetadata, "Connecteurs"],
    ] as const) {
      expect(metadata).toMatchObject({ title: titre, robots: { index: false } })
    }
  })
})
