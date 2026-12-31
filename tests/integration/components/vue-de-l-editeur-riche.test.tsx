import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { Editor } from "@tiptap/core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BlocDExemple } from "../../editeur-riche/banc/page-d-exemple"
import { CHEMIN_DE_LA_PAGE, ServiceSimule } from "../../editeur-riche/banc/service-simule"
import { ContexteDeRafraichissement } from "../../../packages/plateforme/ui/hote/rafraichir"
import { FileDOperations, useFileDOperations } from "../../../packages/plateforme/ui/noeud/editeur/file-d-operations"
import { VueDuDocument } from "../../../packages/plateforme/ui/noeud/editeur-riche/vue"

// La vue de l'éditeur riche, montée sur le service simulé de son banc : ce que ses blocs composés, ses lignes d'état et le
// menu de la poignée lisent à travers elle (gestes, synchronisation, conversion). Les gestes du `contenteditable` restent
// aux specs de `tests/editeur-riche/`.

const TABLEAU: BlocDExemple = { type: "simple_table", text: null, data: { columns: ["Offre", "Prix"], rows: [["Base", "10"], ["Pro", "20"]] } }
const PAGE: BlocDExemple[] = [{ type: "heading", text: "Tarifs", data: { level: 2 } }, { type: "paragraph", text: "Le premier texte", data: {} }, TABLEAU]

let service: ServiceSimule
let veiller: () => void

/** La veille de la page, confiée à l'éditeur : une écriture venue d'ailleurs s'y dit. */
function Veille() {
  const file = useFileDOperations()
  return (
    <button type="button" onClick={() => file.veilleConfiee()?.()}>
      Veiller
    </button>
  )
}

/** L'éditeur monté, son document prêt. */
async function monter(): Promise<Editor> {
  render(
    <ContexteDeRafraichissement.Provider value={() => {}}>
      <FileDOperations chemin={CHEMIN_DE_LA_PAGE} revisionPubliee={service.revision} tampon={null}>
        <Veille />
        <VueDuDocument blocs={service.vue().blocks} prefixeDesPages="/n/" />
      </FileDOperations>
    </ContexteDeRafraichissement.Provider>,
  )
  veiller = () => fireEvent.click(screen.getByRole("button", { name: "Veiller" }))
  await screen.findByDisplayValue("Pro")
  // TipTap pose l'éditeur sur sa racine.
  const { editor } = document.querySelector<HTMLElement & { editor?: Editor }>(".oto-editeur-riche-texte") ?? {}
  if (!editor) throw new Error("éditeur attendu")
  return editor
}

/** Une frappe au début du paragraphe. */
const ecrire = (editor: Editor, texte: string) => act(() => void editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize + 1, texte))

/** « Convertir en tableau de données », dans le menu de la poignée du tableau simple. */
async function convertir(editor: Editor) {
  act(() => {
    editor.view.focus()
    editor.commands.setNodeSelection(editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize)
  })
  fireEvent.click(await screen.findByRole("button", { name: /^Actions sur ce bloc/ }))
  fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Convertir en tableau de données" }))
}

beforeEach(() => {
  // jsdom ne calcule pas de mise en page : ProseMirror y lit des boîtes vides.
  Object.assign(Range.prototype, { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() })
  vi.stubGlobal("fetch", vi.fn())
  service = new ServiceSimule(PAGE)
  service.brancher()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Range.prototype, "getClientRects")
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect")
})

describe("VueDuDocument", () => {
  it("should send the cell written in a composed block once its field is left", async () => {
    await monter()
    const cellule = screen.getByDisplayValue("Pro")
    act(() => cellule.focus())
    fireEvent.change(cellule, { target: { value: "Premium" } })
    expect(service.journal).toEqual([])
    act(() => cellule.blur())
    await waitFor(() => expect(service.journal.at(-1)?.ops.map(({ op, block }) => ({ op, block }))).toEqual([{ op: "replace_block", block: service.blocs[2].id }]))
    expect(service.blocs[2].data).toMatchObject({ rows: [["Base", "10"], ["Premium", "20"]] })
  })

  it("should show both texts of a block changed elsewhere, then send the final one", async () => {
    const editor = await monter()
    ecrire(editor, "Ici. ")
    service.ecrireCommeLAssistant(service.blocs[1].id)
    veiller()
    expect(await screen.findByLabelText("Votre texte, non enregistré")).toHaveValue("Ici. Le premier texte")
    const final = screen.getByLabelText("Texte final")
    expect(final).toHaveValue(service.blocs[1].text)
    fireEvent.change(final, { target: { value: "Le texte des deux" } })
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le texte final" }))
    await waitFor(() => expect(service.blocs[1].text).toBe("Le texte des deux"))
    await waitFor(() => expect(screen.queryByLabelText("Texte final")).toBeNull())
  })

  it("should say a refused write, and send it again on « Réessayer »", async () => {
    const editor = await monter()
    service.prochainRefus = { code: "internal", statut: 500 }
    ecrire(editor, "Ici. ")
    fireEvent.blur(editor.view.dom)
    expect(await screen.findByRole("alert")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }))
    await waitFor(() => expect(service.blocs[1].text).toBe("Ici. Le premier texte"))
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  })

  it("should convert a simple table under the page, and on a second try fill the one a refused batch left, never create another", async () => {
    // Deux lots de 500 lignes au plus : le second est refusé une fois.
    const lignes = Array.from({ length: 501 }, (_, rang) => [rang === 500 ? "Pro" : `Offre ${rang}`])
    service = new ServiceSimule([PAGE[0], PAGE[1], { ...TABLEAU, data: { columns: ["Offre"], rows: lignes } }])
    service.brancher()
    const servi = window.fetch
    let lots = 0
    window.fetch = async (...appel) => {
      if (String(appel[0]).endsWith("tables/import") && ++lots === 2) return new Response(JSON.stringify({ error: { code: "internal" } }), { status: 500, headers: { "content-type": "application/json" } })
      return servi(...appel)
    }
    const editor = await monter()
    await convertir(editor)
    await waitFor(() => expect(lots).toBe(2))
    expect(service.blocs[2].type).toBe("simple_table")
    await waitFor(() => expect(screen.getAllByRole("status").some((region) => region.textContent !== "")).toBe(true))
    await convertir(editor)
    await waitFor(() => expect(service.blocs[2].type).toBe("reference"))
    expect(service.tableaux.filter(({ create }) => create).map(({ create }) => create?.title)).toEqual(["Tarifs"])
    expect(new Set(service.tableaux.map(({ table }) => table)).size).toBe(1)
  })

  it("should put the highlight back on the first content of « @ » when what is typed changes", async () => {
    const editor = await monter()
    // jsdom ne place aucun caractère : le coin de la liste est rendu ici.
    vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({ top: 0, bottom: 0, left: 0, right: 0 })
    act(() => {
      editor.view.focus()
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize + 1, "@")
    })
    const actif = () => screen.getAllByRole("option").findIndex((option) => option.getAttribute("aria-selected") === "true")
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(1))
    expect(actif()).toBe(0)
    fireEvent.keyDown(editor.view.dom, { key: "ArrowDown" })
    expect(actif()).toBe(1)
    act(() => void editor.commands.insertContent("e"))
    act(() => void editor.commands.insertContent("s"))
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(1))
    expect(actif()).toBe(0)
  })
})
