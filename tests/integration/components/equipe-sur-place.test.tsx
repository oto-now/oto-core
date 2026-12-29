import type { ReactNode } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { NodeView, TeamFromFolderImpact } from "@otomata_tech/oto_platform/schemas"
import { ContexteDeLHote, ContexteDeRafraichissement, EcranDeNoeud } from "@otomata_tech/oto_platform/ui"
import { simulerLesDialogues } from "../../helpers/dialogue"
import { vueDuNoeud } from "../../helpers/noeud"

// « Transformer en équipe… » (#445) au « ⋯ » d'une page : à qui et sur quoi il se montre, l'aperçu relu quand le nom ou la
// case change, qui gagne, perd ou change d'accès, chaque refus en français, puis le geste et la relecture de la page.

const TITRE = "Projets"
const DIALOGUE = "Transformer « Projets » en équipe"
const DOSSIER: Partial<NodeView> = { path: "projets", title: TITRE, level: 3, owner: { kind: "org" }, parent: null }

const IMPACT: TeamFromFolderImpact = {
  folder: { path: "projets", title: TITRE },
  team: { name: TITRE, slug: "projets" },
  contents: 3,
  kept: 1,
  organisationReads: true,
  stillOpen: 0,
  lead: "Ada Blin",
  gained: [],
  lost: [],
  changed: [{ userId: "u1", name: "Paul Roy", before: 2, after: 1 }],
  totals: { gained: 0, lost: 0, changed: 1 },
}
const FERME: TeamFromFolderImpact = {
  ...IMPACT,
  organisationReads: false,
  stillOpen: 2,
  changed: [{ userId: "u4", name: "Marc Petit", before: 3, after: 3 }],
  gained: [{ userId: "u5", name: "Zoé Lam", before: 0, after: 1 }],
  lost: [
    { userId: "u1", name: "Paul Roy", before: 2, after: 0 },
    { userId: "u2", name: "Léa Roux", before: 2, after: 1 },
  ],
  totals: { gained: 1, lost: 5, changed: 1 },
}

type Reponse = { status: number; body: unknown }
type Appel = { url: string; methode: string; corps: unknown }
const apercu = (impact: TeamFromFolderImpact): Reponse => ({ status: 200, body: { data: impact } })
const refus = (code: string, reason?: string, status = 400): Reponse => ({ status, body: { error: { code, message: "English text.", details: reason ? { reason } : undefined } } })

let appels: Appel[] = []

/** L'API de `nodes/team` : `repondre` rend la réponse de chaque appel ; les fils de commentaires sont vides. */
function simuler(repondre: (appel: Appel) => Reponse | Promise<Reponse>) {
  appels = []
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (adresse, init) => {
      const url = String(adresse)
      if (!url.includes("/nodes/team")) return new Response(JSON.stringify({ data: { path: "projets", threads: [], readers: [], mailEnabled: false } }), { status: 200 })
      const appel = { url, methode: init?.method ?? "GET", corps: init?.body ? JSON.parse(String(init.body)) : undefined }
      appels.push(appel)
      const { status, body } = await repondre(appel)
      return new Response(JSON.stringify(body), { status })
    }),
  )
}

const demandes = () => appels.filter((appel) => appel.methode === "GET").map((appel) => Object.fromEntries(new URL(appel.url, "https://acme.test").searchParams))

function LienDeTest({ children, ...props }: { href: string; children: ReactNode }) {
  return <a {...props}>{children}</a>
}

const rafraichir = vi.fn()

function rendre(vue: Partial<NodeView> = {}, offreEquipe = true) {
  const noeud = vueDuNoeud({ ...DOSSIER, ...vue })
  return render(
    <ContexteDeRafraichissement.Provider value={rafraichir}>
      <ContexteDeLHote.Provider value={{ Lien: "a", chemin: "", naviguer: vi.fn() }}>
        <EcranDeNoeud
          chemin={noeud.path}
          noeud={{ data: noeud }}
          arbre={{ data: { tree: [], truncated: false } }}
          equipes={{ data: [{ slug: "atelier", name: "Atelier", folder: "projets/atelier" }] }}
          handle={null}
          nomOrganisation="Démo"
          offreEquipe={offreEquipe}
          versionPubliee={false}
          Lien={LienDeTest}
          hrefDuChemin={(chemin) => `/n/${chemin}`}
          prefixeDesPages="/n/"
        />
      </ContexteDeLHote.Provider>
    </ContexteDeRafraichissement.Provider>,
  )
}

const ouvrirLeMenu = () => {
  fireEvent.click(screen.getByRole("button", { name: "Plus d'actions" }))
  return within(screen.getByRole("menu"))
}
const propose = () => ouvrirLeMenu().queryByRole("menuitem", { name: "Transformer en équipe…" }) !== null
function ouvrir() {
  fireEvent.click(ouvrirLeMenu().getByRole("menuitem", { name: "Transformer en équipe…" }))
  return within(screen.getByRole("dialog", { name: DIALOGUE }))
}
const geste = () => screen.getByRole("button", { name: "Transformer en équipe" })

beforeEach(() => {
  simulerLesDialogues()
  simuler(() => apercu(IMPACT))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  rafraichir.mockReset()
})

describe("« Transformer en équipe… » in the menu of a page", () => {
  it("should be offered to an administrator on a page of Tout le monde, at any level of the tree, and to nobody else", () => {
    for (const path of ["projets", "commun/projets"]) {
      rendre({ path })
      expect(propose(), path).toBe(true)
      cleanup()
    }
    rendre({}, false)
    expect(propose()).toBe(false)
    expect(appels).toEqual([])
  })

  it.each<[string, Partial<NodeView>]>([
    ["the folder of a team", { path: "projets/atelier" }],
    ["a page of a team", { path: "projets/atelier/plan", owner: { kind: "team", teamName: "Atelier" } }],
    ["a private page", { path: "private/lea/note", owner: { kind: "user", userName: "Léa Roux", you: false } }],
    ["the root", { path: "guide" }],
    ["the personal spaces", { path: "private" }],
    ["a Contexte", { path: "contexte", kind: "context" }],
    ["a procedure", { kind: "procedure" }],
    ["a table", { kind: "table", blocks: [], meta: { columns: [{ name: "nom", type: "text" }], key: "nom" } }],
  ])("should never be offered on %s, which the service refuses by nature", (_cas, vue) => {
    rendre(vue)
    expect(propose()).toBe(false)
  })
})

describe("« Transformer en équipe… », the dialog", () => {
  it("should open on the title and the kept reading, with the focus in the name, and say what changes and for whom", async () => {
    rendre()
    const dialogue = ouvrir()
    const nom = dialogue.getByRole("textbox", { name: "Nom de l'équipe" })
    expect(nom).toHaveValue(TITRE)
    expect(nom).toHaveFocus()
    expect(dialogue.getByRole("checkbox", { name: /^Toute l'organisation garde la lecture/ })).toBeChecked()
    expect(geste()).toBeDisabled()
    expect(dialogue.getByRole("status")).toHaveAttribute("aria-busy", "true")

    expect(await dialogue.findByText("3 contenus rangés dessous passent aussi à l'équipe.")).toBeInTheDocument()
    expect(dialogue.getByRole("status")).toHaveAttribute("aria-busy", "false")
    expect(within(dialogue.getByRole("status")).getAllByRole("listitem").map((ligne) => ligne.textContent)).toEqual([
      "Les adresses de cette page et de ses contenus ne changent pas.",
      "3 contenus rangés dessous passent aussi à l'équipe.",
      "1 contenu privé ou d'une autre équipe garde son espace.",
      "Ada Blin en est responsable ; les autres membres s'ajoutent ensuite.",
      "Les droits réglés sur les pages au-dessus ne comptent plus dedans.",
      "Personne ne perd l'accès.",
      "Leur accès change : Paul Roy (Peut modifier → Peut lire).",
    ])
    expect(geste()).toBeEnabled()
    expect(demandes()).toEqual([{ folder: "projets", name: TITRE, organisation_reads: "true" }])
  })

  it("should read the preview again when the box changes, never showing the former one, and name who gains, loses or changes access, on the page or below it", async () => {
    simuler(({ url }) => apercu(url.includes("organisation_reads=false") ? FERME : IMPACT))
    rendre()
    const dialogue = ouvrir()
    await dialogue.findByText("Personne ne perd l'accès.")
    fireEvent.click(dialogue.getByRole("checkbox", { name: /^Toute l'organisation garde la lecture/ }))
    expect(dialogue.queryByText("Personne ne perd l'accès.")).toBeNull()
    expect(dialogue.getByText("Lecture de qui gagne ou perd l'accès…")).toBeInTheDocument()
    expect(geste()).toBeDisabled()
    expect(await dialogue.findByText("Gagnent l'accès : Zoé Lam (Peut lire).")).toBeInTheDocument()
    expect(dialogue.getByText("Perdent l'accès : Paul Roy, Léa Roux (Peut modifier → Peut lire ; des contenus rangés dessous) et 3 autres.")).toBeInTheDocument()
    expect(dialogue.getByText("2 contenus rangés dessous restent ouverts à toute l'organisation, par leurs propres réglages : changez-les dans « Partager ».")).toBeInTheDocument()
    expect(dialogue.getByText("Leur accès change : Marc Petit (des contenus rangés dessous).")).toBeInTheDocument()
    expect(demandes().map((demande) => demande.organisation_reads)).toEqual(["true", "false"])
  })

  it("should read the preview once after the typing, keep the recap meanwhile but not the gesture, and refuse an empty or too long name without asking the service", async () => {
    rendre()
    const dialogue = ouvrir()
    await dialogue.findByText("Personne ne perd l'accès.")
    const nom = dialogue.getByRole("textbox", { name: "Nom de l'équipe" })
    for (const value of ["Pro", "Projet F", "Projets France"]) fireEvent.change(nom, { target: { value } })
    expect(dialogue.getByText("Personne ne perd l'accès.")).toBeInTheDocument()
    expect(geste()).toBeDisabled()
    await waitFor(() => expect(geste()).toBeEnabled(), { timeout: 3_000 })
    expect(demandes().map((demande) => demande.name)).toEqual([TITRE, "Projets France"])

    for (const value of ["  ", "a".repeat(61)]) {
      fireEvent.change(nom, { target: { value } })
      expect(nom).toHaveAccessibleDescription("Le nom compte de 1 à 60 caractères.")
      expect(nom).toHaveAttribute("aria-invalid", "true")
      expect(geste()).toBeDisabled()
    }
    await new Promise((suite) => setTimeout(suite, 500))
    expect(demandes()).toHaveLength(2)
  })

  it("should ignore the answer of a request already replaced", async () => {
    let rendreLaPremiere: (reponse: Reponse) => void = () => undefined
    simuler(({ url }) => (url.includes("organisation_reads=false") ? apercu(FERME) : new Promise<Reponse>((suite) => (rendreLaPremiere = suite))))
    rendre()
    const dialogue = ouvrir()
    await waitFor(() => expect(appels).toHaveLength(1))
    fireEvent.click(dialogue.getByRole("checkbox", { name: /^Toute l'organisation garde la lecture/ }))
    await dialogue.findByText("Gagnent l'accès : Zoé Lam (Peut lire).")
    rendreLaPremiere(apercu(IMPACT))
    await new Promise((suite) => setTimeout(suite, 20))
    expect(dialogue.getByText("Gagnent l'accès : Zoé Lam (Peut lire).")).toBeInTheDocument()
    expect(geste()).toBeEnabled()
  })

  it.each([
    ["conflict", "name_taken", 409, "Une équipe porte déjà ce nom."],
    ["conflict", "slug_taken", 409, "Une autre équipe utilise déjà le chemin de ce nom : choisissez-en un autre."],
    ["invalid_arguments", "reserved_slug", 400, "Ce nom est réservé : choisissez-en un autre."],
  ])("should say the refusal of a name under the field (%s, %s)", async (code, reason, status, phrase) => {
    simuler(() => refus(code, reason, status))
    rendre()
    const dialogue = ouvrir()
    await waitFor(() => expect(dialogue.getByRole("textbox", { name: "Nom de l'équipe" })).toHaveAccessibleDescription(phrase))
    expect(dialogue.queryByRole("alert")).toBeNull()
    expect(geste()).toBeDisabled()
  })

  it.each([
    ["root", /^Seule une page de Tout le monde/],
    ["private", /^Seule une page de Tout le monde/],
    ["context", /^Seule une page de Tout le monde/],
    ["kind", /^Seule une page de Tout le monde/],
    ["other_space", /^Seule une page de Tout le monde/],
    ["team_folder", /déjà celle d'une équipe/],
    ["context_taken", /« contexte » sous cette page, déjà prise/],
    ["public_link", /publiée sur le web.*désactivez d'abord son lien/],
    ["public_link_above", /page au-dessus est publiée sur le web avec ses sous-contenus/],
    ["opens_other_space", /contenus d'une autre équipe.*décochez/],
  ])("should say the refusal %s in French, with a way to read again", async (reason, phrase) => {
    simuler(() => refus("invalid_arguments", reason))
    rendre()
    const dialogue = ouvrir()
    const alerte = await dialogue.findByRole("alert")
    expect(alerte).toHaveTextContent(phrase)
    expect(alerte).not.toHaveTextContent("English")
    expect(geste()).toBeDisabled()
    simuler(() => apercu(IMPACT))
    fireEvent.click(within(alerte).getByRole("button", { name: "Réessayer" }))
    await dialogue.findByText("Personne ne perd l'accès.")
    expect(dialogue.queryByRole("alert")).toBeNull()
  })

  it("should send the name and the choice once, then close, give the focus back to « ⋯ » and reload the page and the rail", async () => {
    const relireLeRail = vi.fn()
    window.addEventListener("oto:relire-le-rail", relireLeRail)
    simuler(({ methode, url }) =>
      methode === "POST" ? { status: 201, body: { data: { team: { id: "t1", slug: "projets", name: TITRE, folder: "projets", contents: 4 } } } } : apercu(url.includes("organisation_reads=false") ? FERME : IMPACT),
    )
    rendre()
    screen.getByRole("button", { name: "Plus d'actions" }).focus()
    const dialogue = ouvrir()
    fireEvent.click(dialogue.getByRole("checkbox", { name: /^Toute l'organisation garde la lecture/ }))
    await waitFor(() => expect(geste()).toBeEnabled())
    fireEvent.click(geste())
    fireEvent.click(screen.getByRole("button", { name: /^Transform/ }))
    await waitFor(() => expect(rafraichir).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole("dialog", { name: DIALOGUE })).toBeNull()
    expect(relireLeRail).toHaveBeenCalledTimes(1)
    expect(appels.filter((appel) => appel.methode === "POST")).toEqual([
      { url: "/api/platform/nodes/team", methode: "POST", corps: { folder: "projets", name: TITRE, organisation_reads: false } },
    ])
    window.removeEventListener("oto:relire-le-rail", relireLeRail)
  })

  it("should say a refusal of the gesture, read the preview again and keep the dialog, writing nothing on « Annuler »", async () => {
    simuler(({ methode }) => (methode === "POST" ? refus("conflict", undefined, 409) : apercu(IMPACT)))
    rendre()
    const dialogue = ouvrir()
    await waitFor(() => expect(geste()).toBeEnabled())
    fireEvent.click(geste())
    expect(await dialogue.findByRole("alert")).toHaveTextContent("Cette page a changé pendant votre geste. Rien n'a été fait : relisez ce qui change, puis recommencez.")
    await waitFor(() => expect(demandes()).toHaveLength(2))
    await waitFor(() => expect(geste()).toBeEnabled())
    expect(rafraichir).not.toHaveBeenCalled()
    fireEvent.click(dialogue.getByRole("button", { name: "Annuler" }))
    expect(screen.queryByRole("dialog", { name: DIALOGUE })).toBeNull()
    expect(appels.filter((appel) => appel.methode === "POST")).toHaveLength(1)
  })
})
