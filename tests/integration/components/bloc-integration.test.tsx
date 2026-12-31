import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { INTEGRATION } from "../../../packages/plateforme/ui/noeud/libelles"
import { RenduDUnBloc } from "../../../packages/plateforme/ui/noeud/rendu-des-blocs"
import { simulerLesDialogues } from "../../helpers/dialogue"
import { bloc, ID, monterLEditeur, PAGE, simulerLAPI } from "../../helpers/noeud"

// Le bloc « Iframe » (« Intégration » en 1.4.3) : lu, un cadre isolé (`sandbox`) à la hauteur du bloc, avec le lien qui ouvre la page ;
// édité, l'entrée « Iframe » du « + » et de « / », le dialogue de l'adresse contrôlée comme la base, le cadre écrit
// tout de suite, puis sa hauteur et son adresse changées par le menu de sa poignée.

let api: ReturnType<typeof simulerLAPI>

const ADRESSE = "https://www.youtube.com/embed/abc"

beforeAll(() => simulerLesDialogues())

beforeEach(() => {
  api = simulerLAPI()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("RenduDUnBloc — an embed (1.4.3)", () => {
  it("should show the page of another site in an isolated frame at the height of the block, with a link that opens it", async () => {
    render(<RenduDUnBloc bloc={{ type: "embed", text: null, data: { url: ADRESSE, height: "large" } }} Lien="a" hrefDuChemin={(chemin) => `/n/${chemin}`} />)
    const cadre = await screen.findByTitle("Contenu intégré de youtube.com")
    expect(cadre.getAttribute("src")).toBe(ADRESSE)
    expect(cadre.getAttribute("sandbox")?.split(" ")).toEqual(expect.arrayContaining(["allow-scripts", "allow-same-origin"]))
    expect(cadre.closest("figure")).toHaveAttribute("data-height", "large")
    expect(screen.getByRole("link", { name: "Ouvrir youtube.com dans un nouvel onglet" })).toHaveAttribute("rel", "noopener noreferrer")
  })

  // Avec `allow-scripts` et `allow-same-origin`, une page de l'hôte lirait celle qui la montre.
  it.each([
    ["on the origin of the page", "https://hote.example.test/n/guide", "hote.example.test"],
    ["that cannot be read", "https://[", "https://["],
  ])("should keep the frame of an address %s out of the origin of the page", async (_cas, adresse, hote) => {
    vi.stubGlobal("location", { ...window.location, origin: "https://hote.example.test" })
    render(<RenduDUnBloc bloc={{ type: "embed", text: null, data: { url: adresse } }} Lien="a" hrefDuChemin={(chemin) => `/n/${chemin}`} />)
    const droits = (await screen.findByTitle(INTEGRATION.titre(hote))).getAttribute("sandbox")?.split(" ")
    expect(droits).toContain("allow-scripts")
    expect(droits).not.toContain("allow-same-origin")
  })

  it("should mount no frame for an address that is not https", () => {
    render(<RenduDUnBloc bloc={{ type: "embed", text: null, data: { url: "javascript:alert(1)" } }} Lien="a" hrefDuChemin={(chemin) => `/n/${chemin}`} />)
    expect(document.querySelector("iframe")).toBeNull()
    expect(screen.getByText(INTEGRATION.invalide)).toBeInTheDocument()
  })
})

describe("EditeurDeBlocs — an embed (1.4.3)", () => {
  it("should offer « Iframe » at the end of the « + », refuse an address that is not https, and write the frame at once after the block", async () => {
    monterLEditeur()
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un bloc après — Objet de la relance" }))
    const menu = within(screen.getByRole("menu"))
    expect(menu.getAllByRole("menuitem").at(-1)).toHaveTextContent(INTEGRATION.entree)
    fireEvent.click(menu.getByRole("menuitem", { name: INTEGRATION.entree }))
    const dialogue = screen.getByRole("dialog", { name: INTEGRATION.dialogue })
    const champ = within(dialogue).getByLabelText(INTEGRATION.adresse)
    fireEvent.change(champ, { target: { value: "http://exemple.test/a" } })
    fireEvent.click(within(dialogue).getByRole("button", { name: INTEGRATION.valider }))
    expect(within(dialogue).getByText(INTEGRATION.invalide)).toBeInTheDocument()
    fireEvent.change(champ, { target: { value: ` ${ADRESSE} ` } })
    fireEvent.click(within(dialogue).getByRole("button", { name: INTEGRATION.valider }))
    await waitFor(() => expect(api.envoyes).toHaveLength(1))
    expect(api.envoyes[0].ops).toEqual([{ op: "insert_after", block: ID.objet, input: { type: "embed", data: { url: ADRESSE } } }])
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  // 1.4.6 : le code <iframe> qu'un site donne, collé tel quel, n'apporte que son adresse.
  it("should keep only the src address of a pasted <iframe> code, &amp; read as &, and refuse a code without src", async () => {
    monterLEditeur()
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un bloc après — Objet de la relance" }))
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: INTEGRATION.entree }))
    const dialogue = screen.getByRole("dialog", { name: INTEGRATION.dialogue })
    const champ = within(dialogue).getByLabelText(INTEGRATION.adresse)
    fireEvent.change(champ, { target: { value: '<iframe width="600" data-src="https://autre.test/x"></iframe>' } })
    fireEvent.click(within(dialogue).getByRole("button", { name: INTEGRATION.valider }))
    expect(within(dialogue).getByText(INTEGRATION.invalide)).toBeInTheDocument()
    const code = `<iframe src="${ADRESSE}?a=1&amp;b=2" width="600" height="450" style="border:0;" allowfullscreen="" loading="lazy"></iframe>`
    fireEvent.change(champ, { target: { value: code } })
    fireEvent.click(within(dialogue).getByRole("button", { name: INTEGRATION.valider }))
    await waitFor(() => expect(api.envoyes).toHaveLength(1))
    expect(api.envoyes[0].ops).toEqual([{ op: "insert_after", block: ID.objet, input: { type: "embed", data: { url: `${ADRESSE}?a=1&b=2` } } }])
  })

  it("should offer « Iframe » in the list of « / » too, the Texte emptied of its slash", async () => {
    monterLEditeur()
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un bloc après — Objet de la relance" }))
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Texte" }))
    const texte = screen.getByRole("textbox", { name: "Modifier ce texte — bloc vide" })
    await waitFor(() => expect(document.activeElement).toBe(texte))
    fireEvent.change(texte, { target: { value: "/" } })
    fireEvent.change(texte, { target: { value: "/ifr" } })
    expect(within(screen.getByRole("listbox", { name: "Blocs à insérer" })).getAllByRole("option").map((option) => option.textContent)).toEqual([INTEGRATION.entree])
    fireEvent.keyDown(texte, { key: "Enter" })
    expect(screen.getByRole("dialog", { name: INTEGRATION.dialogue })).toBeInTheDocument()
    expect(texte).toHaveValue("")
  })

  it("should change the height of a frame and its address from the menu of its handle", async () => {
    const cadre = bloc("e1000000-0000-4000-8000-000000000001", "embed", null, { url: ADRESSE })
    monterLEditeur([...PAGE, cadre])
    const mots = `${INTEGRATION.entree} ${ADRESSE}`
    fireEvent.click(screen.getByRole("button", { name: `Actions sur ce bloc — ${mots}` }))
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: INTEGRATION.hauteurs.large }))
    // La hauteur part comme un texte tapé, après le différé de 1 200 ms.
    await waitFor(() => expect(api.envoyes).toHaveLength(1), { timeout: 3_000 })
    expect(api.envoyes[0].ops).toEqual([{ op: "replace_block", block: cadre.id, revision: 3, input: { type: "embed", data: { url: ADRESSE, height: "large" } } }])
    fireEvent.click(screen.getByRole("button", { name: `Actions sur ce bloc — ${mots}` }))
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: INTEGRATION.modifier }))
    const dialogue = screen.getByRole("dialog", { name: INTEGRATION.modifier })
    const champ = within(dialogue).getByLabelText(INTEGRATION.adresse)
    expect(champ).toHaveValue(ADRESSE)
    act(() => {
      fireEvent.change(champ, { target: { value: "https://www.youtube.com/embed/xyz" } })
      fireEvent.click(within(dialogue).getByRole("button", { name: INTEGRATION.modifier }))
    })
    await waitFor(() => expect(api.envoyes).toHaveLength(2), { timeout: 3_000 })
    expect(api.envoyes[1].ops).toMatchObject([{ op: "replace_block", block: cadre.id, input: { type: "embed", data: { url: "https://www.youtube.com/embed/xyz", height: "large" } } }])
  })
})
