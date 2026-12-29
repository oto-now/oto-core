// Les favoris et le dossier affiché seul (décidés par JB le 28/12/2026) : la section en tête du rail, le « ⋯ » d'une ligne,
// l'étoile de la page ouverte et la palette disent le même état, avant la réponse de l'API et défait sur un refus ; « N'afficher
// que ce dossier » ne laisse que lui, gardé par ce navigateur, et « Tout afficher » rend le rail. L'hôte et l'API sont simulés.
import type { AnchorHTMLAttributes } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { TreeNode } from "@otomata_tech/oto_platform/schemas"
import { ContexteDeLHote, CoquilleOto, RailApplication } from "@otomata_tech/oto_platform/ui"
import { EtoileDuNoeud } from "../../../packages/plateforme/ui/noeud/etoile-du-noeud"
import { simulerLesDialogues } from "../../helpers/dialogue"

const noeud = (path: string, title: string, children: TreeNode[] = [], kind: TreeNode["kind"] = "page"): TreeNode => ({ id: `id:${path}`, path, kind, title, status: "published", level: 3, children })

const arbreDe = (alpha: string) => [
  noeud("guide", "Guide", [
    noeud("contexte", "Contexte", [], "context"),
    noeud("dossiers", "Dossiers", [noeud(alpha, "Alpha", [noeud(`${alpha}/notes`, "Notes", [noeud(`${alpha}/notes/mai`, "Mai")]), noeud(`${alpha}/suivi`, "Suivi", [], "table")])]),
    ...["un", "deux", "trois", "quatre", "cinq", "six"].map((nom) => noeud(nom, `Page ${nom}`)),
  ]),
]
const ARBRE = arbreDe("dossiers/alpha")

const Lien = ({ href, children, ...reste }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
  <a href={href} {...reste}>
    {children}
  </a>
)

type Options = { favoris?: string[]; chemin?: string; arbre?: TreeNode[] }

function ecran({ favoris, chemin = "/n/un", arbre = ARBRE }: Options) {
  return (
    <CoquilleOto pleinePage>
      <ContexteDeLHote.Provider value={{ Lien, chemin, naviguer: vi.fn() }}>
        <RailApplication
          entreprise={{ nom: "Démo", logo: null }}
          arbre={{ data: { tree: arbre, truncated: false, ...(favoris ? { favorites: favoris } : {}) } }}
          equipes={{ data: [] }}
          handle="claire"
          compte="Claire Morel"
          administre={false}
          adresses={{ pages: "/n/" }}
        />
        <main>
          <EtoileDuNoeud chemin="un" nom="Page un" />
        </main>
      </ContexteDeLHote.Provider>
    </CoquilleOto>
  )
}

function monter(options: Options = { favoris: [] }) {
  const rendu = render(ecran(options))
  return { rail: within(screen.getByRole("navigation", { hidden: true })), rendu }
}

/** L'API : chaque geste reçoit la première réponse de `gestes` (sinon réussit) ; les relectures de l'arbre échouent, l'arbre montré reste. */
function simulerLAPI(...gestes: { statut: number; code: string }[]) {
  const corps: unknown[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (statut: number, data: unknown) => new Response(JSON.stringify(data), { status: statut, headers: { "content-type": "application/json" } })
      if (url !== "/api/platform/nodes/favorite") return json(500, { error: { code: "internal", message: "Internal error." } })
      corps.push(JSON.parse(String(init?.body)))
      const refus = gestes.shift()
      return refus ? json(refus.statut, { error: { code: refus.code, message: "Refused." } }) : json(200, { data: corps.at(-1) })
    }),
  )
  return corps
}

const favorisDe = (rail: ReturnType<typeof within>) => {
  const groupe = rail.queryByRole("group", { name: "Favoris" })
  return groupe && within(groupe).getAllByRole("link").map((lien) => lien.textContent)
}
const etoile = () => screen.getByRole("button", { name: "Favori" })
const choisir = (nom: string) => fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: nom }))

beforeAll(simulerLesDialogues)
beforeEach(() => window.localStorage.clear())
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("the favorites of a person", () => {
  it("should open the rail with them, each telling where it is, none marked current, and leave out one she no longer reads", () => {
    const { rail } = monter({ favoris: ["dossiers/alpha", "parti", "un"] })

    expect(favorisDe(rail)).toEqual(["Alpha", "Page un"])
    const groupe = within(rail.getByRole("group", { name: "Favoris" }))
    expect(groupe.getByRole("link", { name: "Alpha" })).toHaveAttribute("title", "Tout le monde › Dossiers › Alpha")
    expect(groupe.getByRole("link", { name: "Page un" })).not.toHaveAttribute("aria-current")
    expect(rail.getAllByRole("link", { current: "page" })).toHaveLength(1)
  })

  it("should show five of them, then the others on demand", () => {
    const { rail } = monter({ favoris: ["un", "deux", "trois", "quatre", "cinq", "six", "dossiers"] })

    expect(favorisDe(rail)).toHaveLength(5)
    fireEvent.click(rail.getByRole("button", { name: "Voir les 2 autres" }))
    expect(favorisDe(rail)).toHaveLength(7)
    fireEvent.click(rail.getByRole("button", { name: "Voir moins" }))
    expect(favorisDe(rail)).toHaveLength(5)
  })

  it("should keep and drop the open page from its star, shown at once in the rail, and say it", async () => {
    const corps = simulerLAPI()
    const { rail } = monter()
    expect(favorisDe(rail)).toBeNull()
    expect(etoile()).toHaveAttribute("aria-pressed", "false")

    fireEvent.click(etoile())
    expect(etoile()).toHaveAttribute("aria-pressed", "true")
    expect(favorisDe(rail)).toEqual(["Page un"])
    await waitFor(() => expect(screen.getByText("« Page un » est dans vos favoris.")).toBeInTheDocument())

    fireEvent.click(etoile())
    expect(favorisDe(rail)).toBeNull()
    await waitFor(() => expect(screen.getByText("« Page un » n'est plus dans vos favoris.")).toBeInTheDocument())
    expect(corps).toEqual([{ path: "un", favorite: true }, { path: "un", favorite: false }])
  })

  it("should undo a refused gesture and say why", async () => {
    simulerLAPI({ statut: 409, code: "conflict" })
    const { rail } = monter()

    fireEvent.click(etoile())
    expect(await screen.findByRole("alert")).toHaveTextContent("Vous avez 100 favoris, le maximum : retirez-en un d'abord.")
    expect(etoile()).toHaveAttribute("aria-pressed", "false")
    expect(favorisDe(rail)).toBeNull()
  })

  it("should add a line of the tree from its « ⋯ », and drop a favorite from its own, the focus going to the next one", async () => {
    const corps = simulerLAPI()
    const { rail } = monter({ favoris: ["un", "trois"] })
    fireEvent.click(rail.getByRole("button", { name: "Autres actions sur Page deux" }))
    choisir("Ajouter aux favoris")
    expect(favorisDe(rail)).toEqual(["Page un", "Page trois", "Page deux"])
    await waitFor(() => expect(corps).toHaveLength(1))

    fireEvent.click(rail.getByRole("button", { name: "Actions du favori Page un" }))
    choisir("Retirer des favoris")
    expect(favorisDe(rail)).toEqual(["Page trois", "Page deux"])
    expect(within(rail.getByRole("group", { name: "Favoris" })).getByRole("link", { name: "Page trois" })).toHaveFocus()
    await waitFor(() => expect(corps).toEqual([{ path: "deux", favorite: true }, { path: "un", favorite: false }]))
  })

  it("should give the focus to the same content in the tree, unfolded down to it, once her last favorite is dropped", () => {
    simulerLAPI()
    const { rail } = monter({ favoris: ["dossiers/alpha"] })
    fireEvent.click(rail.getByRole("button", { name: "Actions du favori Alpha" }))
    choisir("Retirer des favoris")

    expect(favorisDe(rail)).toBeNull()
    const ligne = rail.getByRole("link", { name: "Alpha" })
    expect(ligne).toBeVisible()
    expect(ligne).toHaveFocus()
  })

  it("should open the palette on them, with where they are, each once", () => {
    monter({ favoris: ["dossiers/alpha"] })
    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    const palette = within(screen.getByRole("dialog", { name: "Palette de commandes" }))

    expect(palette.getAllByRole("group")[0]).toHaveAccessibleName("Favoris")
    expect(palette.getAllByRole("option", { name: /Alpha/ }).map((option) => option.textContent)).toEqual(["AlphaTout le monde › Dossiers"])
  })

  it("should offer neither star nor « Ajouter aux favoris » with a host that does not serve them", () => {
    const { rail } = monter({})

    expect(screen.queryByRole("button", { name: "Favori" })).toBeNull()
    fireEvent.click(rail.getByRole("button", { name: "Autres actions sur Page deux" }))
    expect(within(screen.getByRole("menu")).queryByRole("menuitem", { name: "Ajouter aux favoris" })).toBeNull()
  })
})

describe("a single folder shown", () => {
  const liens = (rail: ReturnType<typeof within>) => rail.getAllByRole("link").map((lien: HTMLElement) => lien.textContent)

  it("should show the folder and what it holds only, opened from a favorite, then the whole rail with its line focused", () => {
    const { rail } = monter({ favoris: ["dossiers/alpha"] })
    fireEvent.click(rail.getByRole("button", { name: "N'afficher que « Alpha »" }))

    expect(liens(rail)).toEqual(["Démo", "Alpha", "Notes", "Suivi"].filter((nom) => nom !== "Démo"))
    expect(rail.queryByRole("group", { name: "Favoris" })).toBeNull()
    expect(rail.getByRole("link", { name: "Alpha" })).toHaveAttribute("href", "/n/dossiers/alpha")
    expect(rail.getByRole("button", { name: "Créer dans Alpha" })).toBeInTheDocument()
    expect(rail.getByRole("button", { name: "Tout afficher" })).toHaveFocus()
    expect(rail.getByText("Le menu n'affiche que « Alpha ».")).toBeInTheDocument()

    fireEvent.click(rail.getByRole("button", { name: "Tout afficher" }))
    expect(favorisDe(rail)).toEqual(["Alpha"])
    const ligne = within(rail.getByRole("list", { name: "Tout le monde" })).getByRole("link", { name: "Alpha" })
    expect(ligne).toBeVisible()
    expect(ligne).toHaveFocus()
  })

  it("should offer it in the « ⋯ » of a line with contents only, and go from one folder to one inside it", () => {
    const { rail } = monter()
    fireEvent.click(rail.getByRole("button", { name: "Autres actions sur Page deux" }))
    expect(within(screen.getByRole("menu")).queryByRole("menuitem", { name: "N'afficher que ce dossier" })).toBeNull()
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })

    fireEvent.click(rail.getByRole("button", { name: "Autres actions sur Dossiers" }))
    choisir("N'afficher que ce dossier")
    expect(rail.getByRole("link", { name: "Dossiers" })).toBeInTheDocument()
    expect(rail.queryByRole("link", { name: "Page deux" })).toBeNull()
    fireEvent.click(rail.getByRole("button", { name: "Autres actions sur Alpha" }))
    choisir("N'afficher que ce dossier")
    expect(rail.queryByRole("link", { name: "Dossiers" })).toBeNull()
    expect(rail.getByRole("link", { name: "Notes" })).toBeInTheDocument()
    expect(rail.getByRole("button", { name: "Tout afficher" })).toHaveFocus()
  })

  it("should be kept by this browser, a page opened elsewhere and a renamed folder included, and give the whole rail back once the folder is gone", async () => {
    const { rail } = monter()
    fireEvent.click(rail.getByRole("button", { name: "Déplier Dossiers" }))
    fireEvent.click(rail.getByRole("button", { name: "Autres actions sur Alpha" }))
    choisir("N'afficher que ce dossier")
    cleanup()

    const { rail: relu, rendu } = monter({ favoris: [], chemin: "/n/six" })
    await waitFor(() => expect(relu.queryByRole("link", { name: "Page six" })).toBeNull())
    expect(relu.getByRole("link", { name: "Notes" })).toBeInTheDocument()
    // Au chargement, le focus n'est pas pris.
    expect(relu.getByRole("button", { name: "Tout afficher" })).not.toHaveFocus()

    const renomme = arbreDe("dossiers/beta")
    renomme[0].children[1].children[0].id = "id:dossiers/alpha"
    rendu.rerender(ecran({ favoris: [], arbre: renomme }))
    expect(relu.getByRole("link", { name: "Alpha" })).toHaveAttribute("href", "/n/dossiers/beta")

    rendu.rerender(ecran({ favoris: [], arbre: arbreDe("dossiers/gamma") }))
    expect(relu.getByRole("link", { name: "Page six" })).toBeInTheDocument()
    expect(relu.queryByRole("button", { name: "Tout afficher" })).toBeNull()
  })
})
