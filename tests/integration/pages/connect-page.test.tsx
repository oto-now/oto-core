// La page `/connect` (E02-S04 : AC1, AC6 à AC10 ; E11-S09 : AC-12, AC-13) : la session revérifiée par la page
// (`nextjs-patterns.md § Un layout n'est JAMAIS une frontière d'autorisation`), la lecture des connexions
// avec le client de la session, passée par `resultatDe`, aucune des procédures utiles, et les noms des services
// adaptés pour l'écran. Session de l'hôte et services du paquet simulés ; `connectAddress` et l'écran
// sont les vrais.
import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { lastConnections, listPrompts, PlatformError, usefulProcedures, type PlatformDb } from "@otomata_tech/oto_platform/server"
import ConnectLoading from "@/app/(dashboard)/connect/loading"
import ConnectPage, { metadata } from "@/app/(dashboard)/connect/page"
import { getPlatformIdentity, getRequestOrigin, type PlatformSession } from "@/lib/plateforme/session"
import { identityOf, ORG } from "../../helpers/reference-org"

vi.mock("@/lib/plateforme/session", () => ({ getPlatformIdentity: vi.fn(), getRequestOrigin: vi.fn() }))

// redirect() lève NEXT_REDIRECT dans Next : le mock lève aussi, le rendu s'arrête comme en production.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
}))

vi.mock("@otomata_tech/oto_platform/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@otomata_tech/oto_platform/server")>()),
  lastConnections: vi.fn(),
  listPrompts: vi.fn(),
  usefulProcedures: vi.fn(),
}))

const ECHEC = "Une erreur est survenue. Réessayez."
const IDENTITE = identityOf("lea", { org: { id: ORG.id, slug: "acme-energies", name: "Acme Énergies", prefix: "acme", brand: {}, domains: null } })
const SESSION: PlatformSession = {
  user: { id: IDENTITE.user.id, email: IDENTITE.user.email },
  accessToken: "session-token",
  host: "acme.example.test",
  // Les services qui liraient la base sont simulés : un client vide suffit, sans le type du vrai.
  db: {} as PlatformDb,
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getPlatformIdentity).mockResolvedValue({ data: { identity: IDENTITE, session: SESSION } })
  vi.mocked(getRequestOrigin).mockResolvedValue("https://acme.example.test")
  vi.mocked(usefulProcedures).mockResolvedValue([{ id: "id:ventes/qualifier_prospects", path: "ventes/qualifier_prospects", title: "Qualifier un prospect" }])
  vi.mocked(lastConnections).mockResolvedValue([{ family: "Claude", signature: "claude-code@2.1.280", at: "2026-09-23T09:00:00Z" }])
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("/connect page session (AC9)", () => {
  it("should send a visitor without a session to the login page, back to /connect afterwards, reading nothing", async () => {
    vi.mocked(getPlatformIdentity).mockResolvedValue({ error: { code: "unauthenticated" } })

    await expect(ConnectPage()).rejects.toThrow("NEXT_REDIRECT:/login?redirect=%2Fconnect")
    expect(usefulProcedures).not.toHaveBeenCalled()
    expect(lastConnections).not.toHaveBeenCalled()
  })

  // `not_member` suit la même branche (`if (identite.error) redirect`) : un seul code la prouve.
  it("should send unknown_org to /no-organization, reading nothing", async () => {
    vi.mocked(getPlatformIdentity).mockResolvedValue({ error: { code: "unknown_org" } })

    await expect(ConnectPage()).rejects.toThrow("NEXT_REDIRECT:/no-organization")
    expect(usefulProcedures).not.toHaveBeenCalled()
    expect(lastConnections).not.toHaveBeenCalled()
  })
})

describe("/connect page reads (AC1, AC7, AC-13)", () => {
  it("should read the connections with the session client, neither the prompts nor the useful procedures, and show the name and the address of the request origin and each connection", async () => {
    render(await ConnectPage())

    expect(listPrompts).not.toHaveBeenCalled()
    expect(usefulProcedures).not.toHaveBeenCalled()
    expect(lastConnections).toHaveBeenCalledWith(SESSION.db, IDENTITE)
    expect([...document.querySelectorAll("dd code")].map((valeur) => valeur.textContent)).toEqual(["acme", "https://acme.example.test/api/mcp"])
    expect(within(screen.getByRole("list", { name: "Vos connexions" })).getByRole("listitem")).toHaveTextContent(
      "Claude · dernière connexion le 23 septembre 2026",
    )
  })
})

describe("/connect page failed reads (AC-13)", () => {
  it("should say a failed read of the connections in place of the status line, with « Réessayer » on /connect, the guide still shown", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(lastConnections).mockRejectedValue(new PlatformError("internal", "Internal error."))

    render(await ConnectPage())

    const alerte = screen.getByRole("alert")
    expect(screen.getAllByRole("alert")).toHaveLength(1)
    expect(alerte).toHaveTextContent(ECHEC)
    expect(within(alerte).getByRole("link", { name: "Réessayer" })).toHaveAttribute("href", "/connect")
    expect(screen.getByRole("button", { name: "Copier la phrase de préférences" })).toBeInTheDocument()
  })
})

describe("/connect page metadata and loading (AC8, AC-12)", () => {
  it("should be titled with the new name and not indexed", () => {
    expect(metadata).toMatchObject({ title: "Brancher mon Claude, ChatGPT ou Mistral", robots: { index: false } })
  })

  it("should show the loading state while the page loads", () => {
    render(<ConnectLoading />)

    expect(screen.getByRole("status")).toHaveTextContent("Chargement de la page de branchement…")
  })
})
