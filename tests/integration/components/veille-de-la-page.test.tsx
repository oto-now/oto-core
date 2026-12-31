// La veille d'une page ouverte (retour RET-008) : toutes les 30 secondes, onglet visible, l'écran relit la seule révision
// de la page ; changée ailleurs, la page se relit, ou, si la personne écrit, un bandeau propose de recharger ; un onglet
// caché ne lit rien. `fetch` simulé pour l'API, relecture fournie par le contexte de l'hôte. Confiée à la synchronisation
// de l'éditeur riche (étape 2), elle lui passe la révision changée, sans bandeau.
import { useEffect } from "react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ContexteDeRafraichissement } from "../../../packages/plateforme/ui/hote/rafraichir"
import { FileDOperations, useFileDOperations } from "../../../packages/plateforme/ui/noeud/editeur/file-d-operations"
import { VEILLE_MS } from "../../../packages/plateforme/ui/noeud/tour-de-veille"
import { VeilleDeLaPage } from "../../../packages/plateforme/ui/noeud/veille-de-la-page"

const fetchMock = vi.fn<typeof fetch>()
const rafraichir = vi.fn()
let visibilite: DocumentVisibilityState = "visible"

const revisionLue = (revision: number) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ data: { path: "ventes/offre", revision } }), { status: 200, headers: { "content-type": "application/json" } }))

const page = (revision: number) => (
  <ContexteDeRafraichissement.Provider value={rafraichir}>
    <textarea aria-label="Bloc" />
    <VeilleDeLaPage chemin="ventes/offre" revision={revision} />
  </ContexteDeRafraichissement.Provider>
)

const monter = () => render(page(3))

/** Une synchronisation d'éditeur riche montée sous la file : elle prend la veille. */
function Synchronisation({ veilleur }: { veilleur: () => void }) {
  const { confierLaVeille } = useFileDOperations()
  useEffect(() => confierLaVeille(veilleur), [confierLaVeille, veilleur])
  return null
}

/** Un tour de veille : 30 secondes, puis les promesses de la lecture. */
const unTour = () => act(async () => vi.advanceTimersByTimeAsync(VEILLE_MS))

beforeEach(() => {
  vi.useFakeTimers()
  fetchMock.mockReset()
  rafraichir.mockReset()
  visibilite = "visible"
  vi.stubGlobal("fetch", fetchMock)
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibilite)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("VeilleDeLaPage", () => {
  it("should read only the revision every 30 seconds, and reread the page when it changed elsewhere", async () => {
    revisionLue(3)
    monter()
    await unTour()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/platform/nodes/revision?path=ventes%2Foffre"])
    expect(rafraichir).not.toHaveBeenCalled()

    revisionLue(4)
    await unTour()
    expect(rafraichir).toHaveBeenCalledTimes(1)
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
  })

  it("should replace nothing while the person writes, and offer to reload", async () => {
    revisionLue(4)
    monter()
    screen.getByRole("textbox", { name: "Bloc" }).focus()
    await unTour()
    expect(rafraichir).not.toHaveBeenCalled()
    expect(screen.getByRole("status")).toHaveTextContent("Cette page a été modifiée ailleurs, par un assistant ou une autre personne.")
    fireEvent.click(screen.getByRole("button", { name: "Recharger la page" }))
    expect(rafraichir).toHaveBeenCalledTimes(1)
  })

  it("should take the banner away once the page is served in its new revision, and offer it again for a later one", async () => {
    revisionLue(4)
    const { rerender } = monter()
    screen.getByRole("textbox", { name: "Bloc" }).focus()
    await unTour()
    expect(screen.getByRole("button", { name: "Recharger la page" })).toBeInTheDocument()

    rerender(page(4))
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
    await unTour()
    expect(screen.getByRole("status")).toBeEmptyDOMElement()

    revisionLue(5)
    await unTour()
    expect(screen.getByRole("button", { name: "Recharger la page" })).toBeInTheDocument()
  })

  it("should read nothing while the tab is hidden, and check at once on coming back", async () => {
    revisionLue(4)
    monter()
    visibilite = "hidden"
    await unTour()
    expect(fetchMock).not.toHaveBeenCalled()

    visibilite = "visible"
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(rafraichir).toHaveBeenCalledTimes(1)
  })

  it("should hand a changed revision to the rich editor's synchronisation, without the banner, even while the person writes", async () => {
    const veilleur = vi.fn()
    revisionLue(4)
    render(
      <ContexteDeRafraichissement.Provider value={rafraichir}>
        <FileDOperations chemin="ventes/offre" revisionPubliee={3} tampon={null}>
          <Synchronisation veilleur={veilleur} />
          <textarea aria-label="Bloc" />
          <VeilleDeLaPage chemin="ventes/offre" revision={3} />
        </FileDOperations>
      </ContexteDeRafraichissement.Provider>,
    )
    screen.getByRole("textbox", { name: "Bloc" }).focus()
    await unTour()
    expect({ veilleur: veilleur.mock.calls.length, rafraichir: rafraichir.mock.calls.length }).toEqual({ veilleur: 1, rafraichir: 0 })
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
    // La révision passée ne se repasse pas au tour suivant ; hors frappe, le reste de la page se relit.
    await unTour()
    expect(veilleur).toHaveBeenCalledTimes(1)
    screen.getByRole("textbox", { name: "Bloc" }).blur()
    revisionLue(5)
    await unTour()
    expect({ veilleur: veilleur.mock.calls.length, rafraichir: rafraichir.mock.calls.length }).toEqual({ veilleur: 2, rafraichir: 1 })
  })
})
