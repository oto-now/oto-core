import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ContexteDeLHote, ContexteDeRafraichissement, CoquilleOto, type Hote } from "@otomata_tech/oto_platform/ui"
import { PiedDuRail } from "../../../packages/plateforme/ui/coque/pied-du-rail"
import { EntreeSansInvitation } from "../../../packages/plateforme/ui/equipes/entree-sans-invitation"

// Deux gestes que l'hôte ou l'administrateur règle : la bascule jour ou nuit du menu du compte, que l'hôte pilote
// (`Hote.apparence`), et l'entrée sans invitation de l'organisation, sous les membres. `fetch` simulé pour l'API.

const fetchMock = vi.fn<typeof fetch>()
const rafraichir = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  rafraichir.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function pied(apparence?: Hote["apparence"]) {
  const hote: Hote = { Lien: "a", chemin: "/", naviguer: vi.fn(), deconnecter: vi.fn(), apparence }
  const rendu = (vue: Hote) => (
    <CoquilleOto pleinePage>
      <ContexteDeLHote.Provider value={vue}>
        <PiedDuRail compte="Claire Morel" handle={null} adresses={{ pages: "/n/", profil: "/profile" }} administre={false} />
      </ContexteDeLHote.Provider>
    </CoquilleOto>
  )
  const { rerender } = render(rendu(hote))
  fireEvent.click(screen.getByRole("button", { name: "Compte : Claire Morel. Ouvrir le menu" }))
  return { rerender: (vue: Partial<Hote>) => rerender(rendu({ ...hote, ...vue })) }
}

const lignes = () => [...screen.getByRole("menu").querySelectorAll("[role^='menuitem']")].map((item) => [item.textContent, item.getAttribute("role"), item.getAttribute("aria-checked")])

// #221 : le mode sombre est un interrupteur du groupe « Apparence », coché quand l'hôte l'a mis ; le menu reste ouvert.
describe("day or night in the account menu", () => {
  it("should offer « Mode sombre » as a switch above the sign-out when the host gives the mode, checked in dark mode, and call the host", () => {
    const basculer = vi.fn()
    const { rerender } = pied({ mode: "light", basculer })
    expect(lignes()).toEqual([
      ["Profil", "menuitem", null],
      ["Mode sombre", "menuitemcheckbox", "false"],
      ["Déconnexion", "menuitem", null],
    ])
    expect(within(screen.getByRole("menu")).getByText("Apparence")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Mode sombre" }))
    expect(basculer).toHaveBeenCalledTimes(1)
    rerender({ apparence: { mode: "dark", basculer } })
    expect(screen.getByRole("menuitemcheckbox", { name: "Mode sombre" })).toHaveAttribute("aria-checked", "true")
  })

  it("should offer nothing without the host's mode", () => {
    pied()
    expect(lignes().map(([texte]) => texte)).toEqual(["Profil", "Déconnexion"])
    expect(within(screen.getByRole("menu")).queryByText("Apparence")).toBeNull()
  })
})

function entree(reglage = { enabled: false, email_domains: [] as string[] }) {
  const rendu = (servi: typeof reglage) => (
    <CoquilleOto pleinePage>
      <ContexteDeRafraichissement.Provider value={rafraichir}>
        <EntreeSansInvitation reglage={servi} nomOrganisation="Démo" />
      </ContexteDeRafraichissement.Provider>
    </CoquilleOto>
  )
  const { rerender } = render(rendu(reglage))
  return { relire: (servi: typeof reglage) => rerender(rendu(servi)) }
}

const SAUVE = { open_entry: { enabled: true, email_domains: ["acme.fr", "acme.com"] } }
const interrupteur = () => screen.getByRole("switch", { name: "Rejoindre Démo sans invitation" })

describe("EntreeSansInvitation", () => {
  it("should be a settings card titled « Accès par domaine email », with a switch, a short sentence, the domains and the details in a quiet help, and no « Enregistrer » before a change", () => {
    entree({ enabled: true, email_domains: ["acme.fr"] })

    const carte = screen.getByRole("region", { name: "Accès par domaine email" })
    expect(carte).toHaveClass("oto-card")
    expect(interrupteur()).toBeChecked()
    expect(interrupteur()).toHaveAccessibleDescription("Les personnes avec une adresse @acme.fr rejoignent Démo automatiquement, comme membres sans équipe.")
    expect(screen.getByLabelText("Domaines d'email admis")).toHaveValue("acme.fr")
    expect(within(carte).getByText(/première connexion de la personne, ou au premier appel de son assistant\. Une personne que vous retirez ne revient pas sans une nouvelle invitation\./)).toHaveClass("oto-caption")
    expect(screen.queryByRole("checkbox")).toBeNull()
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull()

    fireEvent.change(screen.getByLabelText("Domaines d'email admis"), { target: { value: "acme.fr, " } })
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull()
    fireEvent.change(screen.getByLabelText("Domaines d'email admis"), { target: { value: "acme.fr, acme.com" } })
    expect(screen.getByRole("button", { name: "Enregistrer" })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText("Domaines d'email admis"), { target: { value: "acme.fr" } })
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull()
  })

  it("should refuse to open without a domain, before any request, then send the domains, say it is saved and hide « Enregistrer »", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: SAUVE }), { status: 200, headers: { "content-type": "application/json" } }))
    entree()
    fireEvent.click(interrupteur())
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }))
    expect(screen.getByText("Nommez au moins un domaine d'email pour ouvrir l'entrée.")).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText("Domaines d'email admis"), { target: { value: "Acme.fr,  acme.com" } })
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }))
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Enregistré."))
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/platform/admin/open-entry")
    expect(fetchMock.mock.calls[0][1]?.method).toBe("PATCH")
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ enabled: true, email_domains: ["Acme.fr", "acme.com"] })
    expect(screen.getByLabelText("Domaines d'email admis")).toHaveValue("acme.fr, acme.com")
    expect(interrupteur()).toHaveAccessibleDescription("Les personnes avec une adresse @acme.fr ou @acme.com rejoignent Démo automatiquement, comme membres sans équipe.")
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull()
    expect(rafraichir).toHaveBeenCalledTimes(1)
  })

  it("should say a malformed domain under the field, and a refusal of the server in an alert", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { code: "forbidden", message: "…" } }), { status: 403, headers: { "content-type": "application/json" } }))
    entree({ enabled: true, email_domains: ["acme.fr"] })
    fireEvent.change(screen.getByLabelText("Domaines d'email admis"), { target: { value: "@acme" } })
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }))
    expect(screen.getByText(/Écrivez un à 20 domaines d'email/)).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText("Domaines d'email admis"), { target: { value: "acme.com" } })
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }))
    expect(await screen.findByRole("alert")).toBeInTheDocument()
    expect(rafraichir).not.toHaveBeenCalled()
  })

  // portage-ecrans.md § 2 : un îlot survit à la relecture ; ses champs reviennent à l'état servi qui change.
  it("should put the fields back to the served state when a re-read changes it", () => {
    const { relire } = entree({ enabled: false, email_domains: ["acme.fr"] })
    fireEvent.change(screen.getByLabelText("Domaines d'email admis"), { target: { value: "autre.fr" } })

    relire({ enabled: true, email_domains: ["acme.fr", "acme.com"] })

    expect(interrupteur()).toBeChecked()
    expect(screen.getByLabelText("Domaines d'email admis")).toHaveValue("acme.fr, acme.com")
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull()
  })
})
