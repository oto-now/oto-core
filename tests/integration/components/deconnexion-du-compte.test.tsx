import type { AnchorHTMLAttributes } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AccountView, ConnectorAccountForm } from "@otomata_tech/oto_platform/schemas"
import { DetailDuConnecteur } from "../../../packages/plateforme/ui/admin/connecteurs/detail-du-connecteur"
import type { PartagesDuCompte } from "../../../packages/plateforme/ui/admin/connecteurs/lignes-des-connecteurs"
import { ContexteDeLHote } from "../../../packages/plateforme/ui/hote/navigation"
import { ContexteDeRafraichissement } from "../../../packages/plateforme/ui/hote/rafraichir"
import { simulerLesDialogues } from "../../helpers/dialogue"

// « Déconnecter et supprimer » et « Retirer tous les accès » dans le détail d'un compte connecté chez le tiers.

const LEA = "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c01"
const PAUL = "0b6f1f0e-1c1a-4a8e-9a51-0d7c1a2b3c02"
const FERMER = "/admin/connectors?filter=mine"
const FORMULAIRE: ConnectorAccountForm = { connector: "agenda", label: "Agenda", consent: true, revocable: true, ownerKinds: ["user"], probe: { available: false, balance: false }, fields: [], settings: [] }
const COMPTE: AccountView = { id: "6b2f3c1d-4e5a-4b6c-8d7e-9f0a1b2c3d42", label: "Mon agenda", connector: "agenda", owner: { kind: "user", userId: LEA, userName: "Léa Bernard" }, mode: "reel", status: "active", secret: { fields: ["refresh_token"], updatedAt: "2026-10-16T09:00:00.000Z" }, viewerLevel: "manage", description: null, lastProbe: null }
const RESSOURCE = `/api/platform/admin/accounts/${COMPTE.id}`
const GERER = "https://comptes.example.test/acces"
const PARTAGE: PartagesDuCompte = { general: null, rules: [{ id: "r1", subject: { kind: "team", id: "e1", name: "Ventes" }, level: "read" }] }

const fetchMock = vi.fn<typeof fetch>()
const naviguer = vi.fn()
const rafraichir = vi.fn()
const reponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const envois = () => fetchMock.mock.calls.map(([url, init]) => [init?.method, url])

function Lien({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return <a {...props}>{children}</a>
}

function montrer(compte: AccountView = COMPTE, { moi = LEA, formulaire = FORMULAIRE, partages }: { moi?: string; formulaire?: ConnectorAccountForm; partages?: PartagesDuCompte } = {}) {
  render(
    <ContexteDeLHote.Provider value={{ Lien, chemin: "/admin/connectors", naviguer }}>
      <ContexteDeRafraichissement.Provider value={rafraichir}>
        <DetailDuConnecteur compte={compte} formulaire={formulaire} outil="Agenda" logo={null} fonctions={[]} bloquePar={null} sansSonAcces={false} partages={partages} sujets={{ equipes: [], personnes: [] }} moi={moi} ici="/admin/connectors" fermer={FERMER} />
      </ContexteDeRafraichissement.Provider>
    </ContexteDeLHote.Provider>,
  )
}

function ouvrir(geste: string) {
  fireEvent.click(screen.getByRole("button", { name: `${geste} Mon agenda` }))
  return within(screen.getByRole("alertdialog"))
}

/** Confirme le geste, la réponse du serveur servie. */
function confirmer(fenetre: ReturnType<typeof within>, geste: string, data: unknown) {
  fetchMock.mockResolvedValueOnce(reponse(200, { data }))
  fireEvent.click(fenetre.getByRole("button", { name: geste }))
}

const effets = (fenetre: ReturnType<typeof within>) => fenetre.getAllByRole("listitem").map((ligne: HTMLElement) => ligne.textContent)

beforeAll(simulerLesDialogues)
beforeEach(() => {
  fetchMock.mockReset()
  naviguer.mockReset()
  rafraichir.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const SUPPRIMER = "Déconnecter et supprimer"
const RETIRER = "Retirer tous les accès"

describe("« Déconnecter et supprimer »", () => {
  it("should say what goes away, delete only on the confirmation, then say the outcome before closing the detail", async () => {
    montrer(COMPTE, { partages: PARTAGE })
    const fenetre = ouvrir(SUPPRIMER)
    expect(effets(fenetre)).toEqual(["La connexion gardée ici et ce connecteur sont supprimés. C'est définitif.", "Ceux à qui il est partagé ne pourront plus s'en servir."])
    expect(envois()).toEqual([])
    confirmer(fenetre, SUPPRIMER, { provider: "Google", application: "oto.example", manageUrl: GERER })
    expect(await fenetre.findByText("Cet outil est déconnecté et ses accès sont effacés d'oto.example.")).toBeInTheDocument()
    expect(fenetre.getByRole("status")).toHaveTextContent(`L'autorisation peut rester active chez Google.Pour tout retirer : ${GERER}`)
    expect(fenetre.getByRole("link", { name: GERER })).toHaveAttribute("href", GERER)
    expect(envois()).toEqual([["DELETE", `${RESSOURCE}/disconnection`]])
    expect(naviguer).not.toHaveBeenCalled()
    fireEvent.click(fenetre.getByRole("button", { name: "Terminer" }))
    expect(naviguer).toHaveBeenCalledWith(FERMER)
    expect(rafraichir).toHaveBeenCalledOnce()
  })

  it("should say the same to the holder and to another manager, and only our side for a provider without removal", async () => {
    const lire = async (moi: string, manageUrl?: string) => {
      montrer(COMPTE, { moi })
      const fenetre = ouvrir(SUPPRIMER)
      const question = effets(fenetre)
      confirmer(fenetre, SUPPRIMER, { provider: "Google", application: "oto.example", ...(manageUrl ? { manageUrl } : {}) })
      const issue = (await fenetre.findByRole("status")).textContent
      cleanup()
      return [question, issue]
    }
    expect(await lire(PAUL, GERER)).toEqual(await lire(LEA, GERER))
    expect((await lire(LEA))[1]).toBe("Cet outil est déconnecté et ses accès sont effacés d'oto.example.")
  })

  it("should not name the application when the host does not give its name", async () => {
    montrer()
    const fenetre = ouvrir(SUPPRIMER)
    confirmer(fenetre, SUPPRIMER, { provider: "Google", application: null })
    expect(await fenetre.findByText("Cet outil est déconnecté et ses accès sont effacés.")).toBeInTheDocument()
  })

  it("should keep the account when the deletion is refused, and change nothing on cancel", async () => {
    montrer()
    const fenetre = ouvrir(SUPPRIMER)
    fetchMock.mockResolvedValueOnce(reponse(403, { error: { code: "not_enabled", message: "x", details: { reason: "revocation_unavailable" } } }))
    fireEvent.click(fenetre.getByRole("button", { name: SUPPRIMER }))
    expect(await fenetre.findByRole("alert")).toHaveTextContent("Ce compte ne peut pas être déconnecté d'ici pour le moment. Rien n'a été supprimé ; vous pouvez le désactiver.")
    fireEvent.click(fenetre.getByRole("button", { name: "Annuler" }))
    expect(screen.queryByRole("alertdialog")).toBeNull()
    expect([naviguer.mock.calls.length, rafraichir.mock.calls.length]).toEqual([0, 0])
  })

  it("should offer neither gesture to who does not manage the account, nor on an account with a key", () => {
    montrer({ ...COMPTE, viewerLevel: "read" }, { moi: PAUL })
    expect(screen.queryByRole("button", { name: /^(Déconnecter|Retirer tous)/ })).toBeNull()
    cleanup()
    montrer(COMPTE, { formulaire: { ...FORMULAIRE, consent: undefined, fields: [{ name: "api_key", label: "Clé", secret: true }] } })
    expect(screen.queryByRole("button", { name: /^(Déconnecter|Retirer tous)/ })).toBeNull()
  })
})

describe("« Retirer tous les accès »", () => {
  it("should be offered to the holder alone, announce the removal only when the provider confirmed it, and stay on the detail", async () => {
    const absent = (options: Parameters<typeof montrer>[1]) => {
      montrer(COMPTE, options)
      expect(screen.queryByRole("button", { name: /^Retirer tous les accès/ })).toBeNull()
      cleanup()
    }
    absent({ moi: PAUL })
    // Un connecteur dont le consentement ne se retire pas d'ici : le geste serait refusé.
    absent({ formulaire: { ...FORMULAIRE, revocable: undefined } })
    montrer()
    const sansConfirmation = ouvrir(RETIRER)
    confirmer(sansConfirmation, RETIRER, { provider: "Google", confirmed: false, manageUrl: GERER })
    expect(await sansConfirmation.findByText("Google n'a pas confirmé le retrait.")).toBeInTheDocument()
    expect(sansConfirmation.getByRole("link", { name: GERER })).toBeInTheDocument()
    expect(sansConfirmation.queryByText("Tous les accès sont retirés.")).toBeNull()
    cleanup()
    montrer()
    const fenetre = ouvrir(RETIRER)
    confirmer(fenetre, RETIRER, { provider: "Google", confirmed: true })
    expect(await fenetre.findByText("Tous les accès sont retirés.")).toBeInTheDocument()
    expect(envois().at(-1)).toEqual(["POST", `${RESSOURCE}/provider-revocation`])
    fireEvent.click(fenetre.getByRole("button", { name: "Terminer" }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledOnce())
    expect(naviguer).not.toHaveBeenCalled()
  })
})
