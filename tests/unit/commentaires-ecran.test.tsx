import type { ReactNode } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CommentThreadView, CommentView, NodeCommentsView } from "@otomata_tech/oto_platform/schemas"
import { BulleDeBloc } from "../../packages/plateforme/ui/noeud/commentaires/bulle-de-bloc"
import { BoutonDesCommentaires } from "../../packages/plateforme/ui/noeud/commentaires/bouton-des-commentaires"
import { CorpsDesCommentaires, PanneauDesCommentaires } from "../../packages/plateforme/ui/noeud/commentaires/encart-commentaires"
import { FournisseurDeCommentaires } from "../../packages/plateforme/ui/noeud/commentaires/fournisseur-de-commentaires"
import { VEILLE_MS } from "../../packages/plateforme/ui/noeud/tour-de-veille"
import { passageChoisi, plageDeLaCitation } from "../../packages/plateforme/ui/noeud/commentaires/passage"

// L'écran des commentaires d'une page (parcours 5.4) : le bouton de l'en-tête et le panneau (D8), la carte d'un fil selon qui la lit, le champ et ses
// mentions, la bulle d'un bloc. `fetch` simulé pour l'API du paquet : chaque cas sert ses fils et lit ce qui est parti.

const CHEMIN = "ventes/relance"
const BLOC = "0e8e5a3c-7f10-4a5b-8d3b-2b1c4d5e6f70"
const BLOC_NEUF = "0e8e5a3c-7f10-4a5b-8d3b-2b1c4d5e6f71"

const fetchMock = vi.fn<typeof fetch>()

function reponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

function commentaire(propres: Partial<CommentView> = {}): CommentView {
  return {
    id: "c1000000-0000-4000-8000-000000000001",
    author: "Camille Martin",
    mine: false,
    text: "Le délai est de 15 jours, pas de 30.",
    mentions: [],
    createdAt: "2026-11-10T09:00:00.000Z",
    editedAt: null,
    toAssistant: false,
    viaAssistant: false,
    ...propres,
  }
}

function fil(propres: Partial<CommentThreadView> = {}): CommentThreadView {
  return {
    id: "f1000000-0000-4000-8000-000000000001",
    status: "open",
    anchor: "intact",
    block: BLOC,
    quote: "30 jours après le rappel",
    section: "Étape 3 : relance ferme",
    canResolve: true,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: "2026-11-10T09:00:00.000Z",
    waitingAssistant: false,
    unread: false,
    followed: true,
    writtenAt: "2026-11-10T09:00:00.123456+00:00",
    assistantReadAt: null,
    comments: [commentaire()],
    ...propres,
  }
}

function vue(threads: CommentThreadView[], propres: Partial<NodeCommentsView> = {}): NodeCommentsView {
  return {
    path: CHEMIN,
    threads,
    readers: [
      { id: "u1", name: "Camille Martin" },
      { id: "u2", name: "Sacha Durand" },
    ],
    mailEnabled: false,
    ...propres,
  }
}

/** Sert les fils lus, puis les réponses des écritures, dans l'ordre où elles partent. */
function servir(lus: NodeCommentsView | Response, ...ecritures: Response[]) {
  const suite = [...ecritures]
  fetchMock.mockImplementation(async (_adresse, init) => {
    if ((init?.method ?? "GET") === "GET") return lus instanceof Response ? lus.clone() : reponse(200, { data: lus })
    return suite.shift() ?? reponse(500, { error: { code: "internal" } })
  })
}

/** Les écritures parties : méthode, adresse, corps. */
function ecritures() {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method !== "GET")
    .map(([adresse, init]) => ({ methode: init?.method, adresse: String(adresse), corps: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined }))
}

function rendre(document: ReactNode = null, blocsPublies: string[] = [BLOC]) {
  return render(
    <FournisseurDeCommentaires chemin={CHEMIN} revision={3} blocsPublies={blocsPublies}>
      {document}
      <BoutonDesCommentaires />
      <CorpsDesCommentaires />
    </FournisseurDeCommentaires>,
  )
}

/** Le panneau tel que l'écran le monte à côté du texte : rendu seulement ouvert ; `servis`, la lecture que la page a lancée. */
function rendreLePanneau(servis?: NodeCommentsView) {
  return render(
    <FournisseurDeCommentaires chemin={CHEMIN} revision={3} blocsPublies={[BLOC]} filsServis={servis && Promise.resolve({ data: servis })}>
      <BoutonDesCommentaires />
      <PanneauDesCommentaires />
    </FournisseurDeCommentaires>,
  )
}

/** La fenêtre atteint le palier où le panneau tient à côté du texte (1 024 px). */
function fenetreLarge(large: boolean) {
  vi.stubGlobal("matchMedia", (requete: string) => ({ matches: large, media: requete, addEventListener: () => {}, removeEventListener: () => {} }))
}

const boutonDesCommentaires = () => screen.getByRole("button", { name: /^Commentaires/ })
const carte = (nom: string | RegExp) => screen.findByRole("article", { name: nom })

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("PanneauDesCommentaires", () => {
  it("should open on arrival when the threads the page served have an unread one, with the count and the dot on the header button, asking nothing of the API", async () => {
    fenetreLarge(true)
    rendreLePanneau(vue([fil({ unread: true }), fil({ id: "f2", status: "resolved", block: null, anchor: "page", quote: null, section: null })]))
    expect(await screen.findByRole("region", { name: "Commentaires" })).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    const bouton = screen.getByRole("button", { name: "Commentaires, 1 fil ouvert dont 1 non lu" })
    expect(bouton).toHaveAttribute("aria-expanded", "true")
    expect(bouton).toHaveAttribute("data-non-lu")
    expect(screen.getByRole("tab", { name: "Ouverts 1" })).toHaveAttribute("aria-selected", "true")
    fireEvent.click(screen.getByRole("tab", { name: "Résolus 1" }))
    expect(await carte("Fil sur Sur la page")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Fermer les commentaires" }))
    expect(screen.queryByRole("region", { name: "Commentaires" })).not.toBeInTheDocument()
  })

  it("should stay closed on arrival when no open thread is unread, even one without a comment of the person, or on a narrow window", async () => {
    fenetreLarge(true)
    servir(vue([fil()]))
    rendreLePanneau()
    await waitFor(() => expect(screen.getByRole("button", { name: "Commentaires, 1 fil ouvert" })).not.toHaveAttribute("data-non-lu"))
    expect(screen.queryByRole("region", { name: "Commentaires" })).not.toBeInTheDocument()
    cleanup()
    fenetreLarge(false)
    servir(vue([fil({ unread: true })]))
    rendreLePanneau()
    await waitFor(() => expect(screen.getByRole("button", { name: "Commentaires, 1 fil ouvert dont 1 non lu" })).toHaveAttribute("aria-expanded", "false"))
    expect(screen.queryByRole("region", { name: "Commentaires" })).not.toBeInTheDocument()
  })

  it("should open on the thread the address names (the link of the grouped email), even on a narrow window with nothing unread, and ignore an unknown one", async () => {
    fenetreLarge(false)
    const demande = fil({ id: "f2", status: "resolved", block: null, anchor: "page", quote: null, section: null })
    window.history.replaceState(null, "", `/n/${CHEMIN}?fil=${demande.id}`)
    try {
      rendreLePanneau(vue([fil(), demande]))
      expect(await screen.findByRole("region", { name: "Commentaires" })).toBeInTheDocument()
      expect(screen.getByRole("tab", { name: "Résolus 1" })).toHaveAttribute("aria-selected", "true")
      const ouverte = await carte("Fil sur Sur la page")
      expect(ouverte).toHaveAttribute("data-actif")
      await waitFor(() => expect(document.activeElement).toBe(ouverte))
      cleanup()
      window.history.replaceState(null, "", `/n/${CHEMIN}?fil=f9`)
      rendreLePanneau(vue([fil({ unread: true })]))
      await waitFor(() => expect(screen.getByRole("button", { name: "Commentaires, 1 fil ouvert dont 1 non lu" })).toHaveAttribute("aria-expanded", "false"))
      expect(screen.queryByRole("region", { name: "Commentaires" })).not.toBeInTheDocument()
    } finally {
      window.history.replaceState(null, "", "/")
    }
  })

  it("should open on its button without a count of zero when no thread is open", async () => {
    servir(vue([fil({ status: "resolved" })]))
    rendreLePanneau()
    await waitFor(() => expect(boutonDesCommentaires()).toHaveAccessibleName("Commentaires"))
    expect(within(boutonDesCommentaires()).queryByText("0")).toBeNull()
    fireEvent.click(boutonDesCommentaires())
    expect(await screen.findByRole("region", { name: "Commentaires" })).toBeInTheDocument()
  })
})

describe("CorpsDesCommentaires", () => {
  it("should say how to start when the page has no thread, and open a thread on the whole page", async () => {
    servir(vue([]), reponse(201, { data: { thread: fil({ id: "f9", block: null, anchor: "page", quote: null, section: null, comments: [commentaire({ mine: true, text: "Une question" })] }) } }))
    rendre()
    expect(await screen.findByText("Aucun fil ouvert")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Commenter la page" }))
    const champ = await screen.findByRole("textbox", { name: "Votre commentaire…" })
    await waitFor(() => expect(document.activeElement).toBe(champ))
    fireEvent.change(champ, { target: { value: "Une question" } })
    fireEvent.click(screen.getByRole("button", { name: "Envoyer" }))
    const neuve = await carte("Fil sur Sur la page")
    expect(ecritures()).toEqual([{ methode: "POST", adresse: "/api/platform/comments", corps: { path: CHEMIN, text: "Une question" } }])
    await waitFor(() => expect(document.activeElement).toBe(neuve))
  })

  it("should say the reading failed and read again on « Réessayer »", async () => {
    servir(reponse(500, { error: { code: "internal", message: "boom" } }))
    rendre()
    const alerte = await screen.findByRole("alert")
    expect(alerte).toHaveTextContent("Chargement impossible")
    servir(vue([fil()]))
    fireEvent.click(within(alerte).getByRole("button", { name: "Réessayer" }))
    expect(await carte("Fil sur Étape 3 : relance ferme")).toBeInTheDocument()
  })
})

describe("CarteDeFil", () => {
  it("should resolve the whole thread for who can, move it to « Résolus » and give the focus to the list", async () => {
    servir(vue([fil()]), reponse(200, { data: { thread: fil({ status: "resolved", resolvedBy: "Camille Martin", resolvedAt: "2026-11-11T09:00:00.000Z" }) } }))
    rendre()
    await carte("Fil sur Étape 3 : relance ferme")
    fireEvent.click(screen.getByRole("button", { name: "Résoudre le fil" }))
    await waitFor(() => expect(screen.getByRole("tab", { name: "Résolus 1" })).toBeInTheDocument())
    expect(ecritures()).toEqual([{ methode: "PATCH", adresse: "/api/platform/comment-threads/f1000000-0000-4000-8000-000000000001", corps: { status: "resolved" } }])
    expect(screen.queryByRole("article")).not.toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("group", { name: "Fils ouverts" })))
    fireEvent.click(screen.getByRole("tab", { name: "Résolus 1" }))
    expect(within(await carte("Fil sur Étape 3 : relance ferme")).getByRole("button", { name: "Rouvrir le fil" })).toBeInTheDocument()
  })

  it("should mark a thread read then unread from its card, up to the last writing shown, and offer it only on a thread meant for the person", async () => {
    const lu = () => reponse(200, { data: { read: true, threads: [] } })
    servir(vue([fil({ unread: true }), fil({ id: "f2", section: "Autre", followed: false })]), lu(), lu())
    rendre()
    const lue = await carte("Fil sur Étape 3 : relance ferme")
    expect(within(lue).getByText("Non lu")).toBeInTheDocument()
    fireEvent.click(within(lue).getByRole("button", { name: "Marquer comme lu" }))
    fireEvent.click(await within(lue).findByRole("button", { name: "Marquer comme non lu" }))
    expect(await within(lue).findByRole("button", { name: "Marquer comme lu" })).toBeInTheDocument()
    const adresse = "/api/platform/comment-threads/read"
    const thread = fil().id
    expect(ecritures()).toEqual([
      { methode: "POST", adresse, corps: { read: true, threads: [{ thread, upTo: fil().writtenAt }] } },
      { methode: "POST", adresse, corps: { read: false, threads: [{ thread }] } },
    ])
    expect(within(await carte("Fil sur Autre")).queryByRole("button", { name: /^Marquer/ })).toBeNull()
  })

  it("should mark every unread thread of the page at once, and keep them unread with the reason when it fails", async () => {
    const deux = [fil({ unread: true }), fil({ id: "f2", section: "Autre", unread: true })]
    servir(vue(deux), reponse(500, { error: { code: "internal" } }), reponse(200, { data: { read: true, threads: deux.map((un) => un.id) } }))
    rendre()
    await carte("Fil sur Autre")
    fireEvent.click(screen.getByRole("button", { name: "Tout marquer comme lu" }))
    expect(await screen.findByRole("alert")).toBeInTheDocument()
    expect(screen.getAllByText("Non lu")).toHaveLength(2)
    fireEvent.click(screen.getByRole("button", { name: "Tout marquer comme lu" }))
    await waitFor(() => expect(screen.queryByText("Non lu")).toBeNull())
    // Il garde sa place, inerte.
    const tout = screen.getByRole("button", { name: "Tout marquer comme lu" })
    expect(tout).toBeDisabled()
    fireEvent.click(tout)
    expect(ecritures()).toHaveLength(2)
    expect(boutonDesCommentaires()).not.toHaveAttribute("data-non-lu")
  })

  it("should keep the check inert for who cannot resolve, say why, and send nothing when clicked", async () => {
    servir(vue([fil({ canResolve: false })]))
    rendre()
    const coche = within(await carte("Fil sur Étape 3 : relance ferme")).getByRole("button", { name: "Résoudre le fil" })
    expect(coche).toHaveAttribute("aria-disabled", "true")
    fireEvent.focus(coche)
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Résoudre ou rouvrir ce fil revient à son auteur ou à un rédacteur de la page")
    fireEvent.click(coche)
    expect(ecritures()).toEqual([])
  })

  it("should offer the pencil and the bin on one's own comments only, and edit in place", async () => {
    const mien = commentaire({ id: "c2", author: "Sacha Durand", mine: true, text: "Je regarde." })
    servir(vue([fil({ comments: [commentaire(), mien] })]), reponse(200, { data: { thread: fil({ comments: [commentaire(), { ...mien, text: "Je corrige.", editedAt: "2026-11-11T10:00:00.000Z" }] }) } }))
    rendre()
    const lue = await carte("Fil sur Étape 3 : relance ferme")
    expect(within(lue).getAllByRole("button", { name: "Modifier mon commentaire" })).toHaveLength(1)
    expect(within(lue).queryByRole("button", { name: "Supprimer le fil et ses réponses" })).not.toBeInTheDocument()
    expect(within(lue).getByRole("button", { name: "Supprimer ma réponse" })).toBeInTheDocument()
    fireEvent.click(within(lue).getByRole("button", { name: "Modifier mon commentaire" }))
    const champ = within(lue).getByRole("textbox", { name: "Modifier le commentaire…" })
    expect(champ).toHaveValue("Je regarde.")
    fireEvent.change(champ, { target: { value: "Je corrige." } })
    fireEvent.click(within(lue).getByRole("button", { name: "Enregistrer" }))
    // Le champ refermé, le texte se relit dans la carte (le champ portait le même texte).
    await waitFor(() => expect(within(lue).queryByRole("textbox")).not.toBeInTheDocument())
    expect(within(lue).getByText("Je corrige.")).toBeInTheDocument()
    expect(ecritures()).toEqual([{ methode: "PATCH", adresse: "/api/platform/comments/c2", corps: { text: "Je corrige." } }])
    expect(within(lue).getByText(/· modifié/)).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(within(lue).getByRole("button", { name: "Modifier mon commentaire" })))
  })

  it("should ask in the card before deleting a thread with its replies, then remove it", async () => {
    const premier = commentaire({ mine: true })
    servir(vue([fil({ comments: [premier, commentaire({ id: "c2" }), commentaire({ id: "c3" })] })]), reponse(200, { data: { comment: premier.id, thread: null } }))
    rendre()
    const lue = await carte("Fil sur Étape 3 : relance ferme")
    fireEvent.click(within(lue).getByRole("button", { name: "Supprimer le fil et ses réponses" }))
    const question = within(lue).getByRole("group", { name: "Supprimer ce fil et ses 2 réponses ? C'est définitif." })
    expect(ecritures()).toEqual([])
    fireEvent.click(within(question).getByRole("button", { name: "Supprimer" }))
    await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument())
    expect(ecritures()).toEqual([{ methode: "DELETE", adresse: `/api/platform/comments/${premier.id}`, corps: undefined }])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("group", { name: "Fils ouverts" })))
  })

  it("should give the focus back to the bin on « Garder », and after a refused deletion, said under the comment", async () => {
    servir(vue([fil({ comments: [commentaire({ mine: true })] })]), reponse(500, { error: { code: "internal" } }))
    rendre()
    const lue = await carte("Fil sur Étape 3 : relance ferme")
    const poubelle = () => within(lue).getByRole("button", { name: "Supprimer le fil et ses réponses" })
    fireEvent.click(poubelle())
    expect(document.activeElement).toBe(within(lue).getByRole("button", { name: "Garder" }))
    fireEvent.click(within(lue).getByRole("button", { name: "Garder" }))
    await waitFor(() => expect(document.activeElement).toBe(poubelle()))
    fireEvent.click(poubelle())
    fireEvent.click(within(lue).getByRole("button", { name: "Supprimer" }))
    expect(await within(lue).findByRole("alert")).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(poubelle()))
  })

  it("should say on a thread that the assistant of the person read it and when, and nothing while a comment remains to read", async () => {
    const lu = "2026-11-10T14:00:00.000Z"
    servir(vue([fil({ assistantReadAt: lu }), fil({ id: "f2" })]))
    rendre()

    const [premier, second] = await screen.findAllByRole("article")
    expect(within(premier).getByText(/^Lu par votre assistant/).querySelector("time")).toHaveAttribute("datetime", lu)
    expect(within(second).queryByText(/Lu par votre assistant/)).toBeNull()
  })

  it("should show what happened to the passage, a former member, the assistant's signature, mentions, and the waiting label above « Répondre »", async () => {
    servir(
      vue([
        fil({
          anchor: "changed",
          waitingAssistant: true,
          comments: [
            commentaire({ author: null, text: "@assistant corrige le délai, @Sacha Durand relis.", toAssistant: true, mentions: [{ id: "u2", name: "Sacha Durand" }] }),
            commentaire({ id: "c2", author: "Sacha Durand", viaAssistant: true, text: "Fait." }),
          ],
        }),
        fil({ id: "f2", anchor: "deleted", block: null, section: null }),
      ]),
    )
    rendre()
    const lue = await carte("Fil sur Étape 3 : relance ferme")
    expect(within(lue).getByText("passage modifié depuis")).toBeInTheDocument()
    expect(within(lue).getByText("Ancien membre")).toBeInTheDocument()
    expect(within(lue).getByText("Assistant de Sacha Durand")).toBeInTheDocument()
    expect([...lue.querySelectorAll(".oto-mention")].map((mention) => mention.textContent)).toEqual(["@assistant", "@Sacha Durand"])
    const attente = within(lue).getByText("en attente d'un assistant")
    const repondre = within(lue).getByRole("button", { name: "Répondre" })
    expect(attente.compareDocumentPosition(repondre) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.focus(attente.closest("[tabindex]") as HTMLElement)
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Rien ne se passe tant que personne n'ouvre de conversation.")
    expect(within(await carte("Fil sur Sur la page")).getByText("passage supprimé")).toBeInTheDocument()
  })

  it("should keep the reply and say what to do when the service refuses it", async () => {
    servir(vue([fil()]), reponse(409, { error: { code: "conflict", message: "resolved" } }))
    rendre()
    const lue = await carte("Fil sur Étape 3 : relance ferme")
    fireEvent.click(within(lue).getByRole("button", { name: "Répondre" }))
    const champ = within(lue).getByRole("textbox", { name: "Répondre…" })
    fireEvent.change(champ, { target: { value: "D'accord." } })
    fireEvent.click(within(lue).getByRole("button", { name: "Envoyer" }))
    expect(await within(lue).findByRole("alert")).toHaveTextContent("Ce fil est résolu : rouvrez-le pour y répondre.")
    expect(champ).toHaveValue("D'accord.")
  })
})

describe("la veille des commentaires d'une page ouverte", () => {
  let visibilite: DocumentVisibilityState = "visible"
  /** Un tour de veille, puis les promesses de la lecture. */
  const unTour = () => act(async () => vi.advanceTimersByTimeAsync(VEILLE_MS))
  const arriver = async () => {
    rendre(<BulleDeBloc bloc={BLOC} mots="Sans réponse 30 jours" />)
    await act(async () => vi.advanceTimersByTimeAsync(0))
  }
  const reponseDeLAssistant = commentaire({ id: "c2", text: "Fait, trois occurrences.", viaAssistant: true, createdAt: "2026-11-10T10:00:00.000Z" })
  beforeEach(() => {
    vi.useFakeTimers()
    visibilite = "visible"
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibilite)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("should show the threads and replies written elsewhere, on the panel, the button and the block, without a reload", async () => {
    servir(vue([]))
    await arriver()
    servir(vue([fil({ comments: [commentaire(), reponseDeLAssistant] })]))
    await unTour()
    expect(screen.getByText("Fait, trois occurrences.")).toBeInTheDocument()
    expect(boutonDesCommentaires()).toHaveAccessibleName("Commentaires, 1 fil ouvert")
    expect(screen.queryByRole("status", { name: /charge/i })).toBeNull()
  })

  it("should read at once on coming back to the window, and nothing while the tab is hidden", async () => {
    servir(vue([]))
    await arriver()
    fetchMock.mockClear()
    visibilite = "hidden"
    await unTour()
    expect(fetchMock).not.toHaveBeenCalled()
    visibilite = "visible"
    servir(vue([fil()]))
    await act(async () => {
      fireEvent.focus(window)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByRole("article")).toBeInTheDocument()
  })

  it("should keep a thread unread that was on arrival, though the visit now counts", async () => {
    servir(vue([fil({ unread: true })]))
    await arriver()
    servir(vue([fil({ unread: false, comments: [commentaire(), reponseDeLAssistant] })]))
    await unTour()
    expect(screen.getByText("Fait, trois occurrences.")).toBeInTheDocument()
    expect(boutonDesCommentaires()).toHaveAttribute("data-non-lu")
  })

  it.each([
    ["resolved", [fil({ status: "resolved", comments: [commentaire(), reponseDeLAssistant] })]],
    ["deleted", []],
  ])("should keep the reply being written in a thread %s elsewhere, then let the thread go", async (_cas, relus) => {
    servir(vue([fil()]))
    await arriver()
    fireEvent.click(screen.getByRole("button", { name: "Répondre" }))
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Ma réponse en cours" } })
    servir(vue(relus))
    await unTour()
    expect(screen.getByRole("textbox")).toHaveValue("Ma réponse en cours")
    if (relus.length > 0) expect(screen.getByText("Fait, trois occurrences.")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }))
    await unTour()
    expect(screen.queryByRole("article")).toBeNull()
  })

  it("should no longer hold as open a thread resolved elsewhere, nor take it back once reopened", async () => {
    servir(vue([fil()]))
    await arriver()
    fireEvent.click(screen.getByRole("button", { name: /^1 fil/ }))
    expect(screen.getByRole("article")).toHaveAttribute("data-actif")
    servir(vue([fil({ status: "resolved" })]))
    await unTour()
    expect(document.querySelector("[data-actif]")).toBeNull()
    servir(vue([fil()]))
    await unTour()
    expect(screen.getByRole("article")).not.toHaveAttribute("data-actif")
  })

  it("should drop a background reading that left before a gesture of the person, and stay silent when one fails", async () => {
    servir(vue([fil()]))
    await arriver()
    let rendreLaLecture: (reponse: Response) => void = () => {}
    fetchMock.mockImplementation(async (_adresse, init) => {
      if ((init?.method ?? "GET") === "GET") return new Promise<Response>((suite) => (rendreLaLecture = suite))
      return reponse(200, { data: { thread: fil({ status: "resolved" }) } })
    })
    await unTour()
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Résoudre le fil" }))
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      rendreLaLecture(reponse(200, { data: vue([fil()]) }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByRole("article")).toBeNull()
    servir(reponse(500, { error: { code: "internal" } }))
    await unTour()
    expect(screen.queryByRole("alert")).toBeNull()
  })
})

describe("ChampDeCommentaire", () => {
  async function ouvrirUneReponse(lus: NodeCommentsView) {
    servir(lus)
    rendre()
    const lue = await carte("Fil sur Étape 3 : relance ferme")
    fireEvent.click(within(lue).getByRole("button", { name: "Répondre" }))
    return within(lue).getByRole("textbox", { name: "Répondre…" }) as HTMLTextAreaElement
  }

  it("should propose the assistant first then the readers on « @ », filter as one types, and insert the choice from the keyboard", async () => {
    const champ = await ouvrirUneReponse(vue([fil()]))
    fireEvent.change(champ, { target: { value: "Bonjour @" } })
    expect(within(screen.getByRole("listbox", { name: "Personnes à mentionner" })).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "@assistantle prochain assistant qui passe sur cette page",
      "@Camille Martinlit cette page",
      "@Sacha Durandlit cette page",
    ])
    fireEvent.change(champ, { target: { value: "Bonjour @sa" } })
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["@Sacha Durandlit cette page"])
    fireEvent.keyDown(champ, { key: "Enter" })
    expect(champ).toHaveValue("Bonjour @Sacha Durand ")
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
    fireEvent.change(champ, { target: { value: "@" } })
    fireEvent.keyDown(champ, { key: "ArrowDown" })
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true")
    fireEvent.keyDown(champ, { key: "Escape" })
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
  })

  it("should say that the thread will wait for an assistant as soon as the text carries @assistant, and announce no email without a mail relay", async () => {
    const champ = await ouvrirUneReponse(vue([fil()]))
    expect(screen.queryByText(/aucun ne tourne en permanence/)).not.toBeInTheDocument()
    fireEvent.change(champ, { target: { value: "@assistant corrige, @Sacha Durand relis" } })
    expect(screen.getByText(/aucun ne tourne en permanence/)).toHaveTextContent("le prochain assistant d'une personne qui peut modifier cette page")
    expect(screen.queryByText(/recevra un email/)).not.toBeInTheDocument()
  })

  it("should announce the grouped email when a person is mentioned and the host has a mail relay", async () => {
    const champ = await ouvrirUneReponse(vue([fil()], { mailEnabled: true }))
    fireEvent.change(champ, { target: { value: "@Sacha Durand tu confirmes ?" } })
    expect(screen.getByText("Sacha Durand recevra un email, regroupé avec les autres commentaires : un par heure au plus.")).toBeInTheDocument()
  })
})

describe("BulleDeBloc", () => {
  const page = (
    <>
      <div data-bloc={BLOC}>
        <p>Sans réponse 30 jours après le rappel, appeler le client.</p>
        <BulleDeBloc bloc={BLOC} mots="Sans réponse 30 jours" />
      </div>
      <div data-bloc={BLOC_NEUF}>
        <p>Un bloc jamais publié.</p>
        <BulleDeBloc bloc={BLOC_NEUF} mots="Un bloc jamais publié" />
      </div>
    </>
  )

  it("should open a new thread on a published block, post it with its block, and show no bubble on a block never published", async () => {
    servir(vue([]), reponse(201, { data: { thread: fil({ quote: null, comments: [commentaire({ mine: true, text: "À revoir" })] }) } }))
    rendre(page)
    await screen.findByText(/Aucun fil ouvert/)
    expect(screen.queryByRole("button", { name: /Un bloc jamais publié/ })).not.toBeInTheDocument()
    const bulle = screen.getByRole("button", { name: "Commenter ce bloc — Sans réponse 30 jours" })
    fireEvent.focus(bulle)
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/^Commenter ce bloc/)
    fireEvent.click(bulle)
    expect(boutonDesCommentaires()).toHaveAttribute("aria-expanded", "true")
    fireEvent.change(await screen.findByRole("textbox", { name: "Votre commentaire…" }), { target: { value: "À revoir" } })
    fireEvent.click(screen.getByRole("button", { name: "Envoyer" }))
    await carte("Fil sur Étape 3 : relance ferme")
    expect(ecritures()).toEqual([{ methode: "POST", adresse: "/api/platform/comments", corps: { path: CHEMIN, block: BLOC, text: "À revoir" } }])
    expect(screen.getByRole("button", { name: "1 fil ouvert sur ce bloc — Sans réponse 30 jours" })).toBeInTheDocument()
  })

  it("should give the focus back to the bubble when the new thread is abandoned", async () => {
    servir(vue([]))
    rendre(page)
    await screen.findByText(/Aucun fil ouvert/)
    const bulle = screen.getByRole("button", { name: "Commenter ce bloc — Sans réponse 30 jours" })
    fireEvent.click(bulle)
    await screen.findByRole("textbox", { name: "Votre commentaire…" })
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }))
    await waitFor(() => expect(document.activeElement).toBe(bulle))
  })

  it("should keep the count of the open threads of a block and open the first one, its card focused", async () => {
    servir(vue([fil({ status: "resolved", id: "f0" }), fil(), fil({ id: "f2", quote: null })]))
    rendre(page)
    const pastille = await screen.findByRole("button", { name: "2 fils ouverts sur ce bloc — Sans réponse 30 jours" })
    fireEvent.click(pastille)
    const ouvertes = await screen.findAllByRole("article", { name: "Fil sur Étape 3 : relance ferme" })
    await waitFor(() => expect(document.activeElement).toBe(ouvertes[0]))
    expect(pastille).toHaveAttribute("data-actif")
  })
})

describe("passageChoisi", () => {
  function selectionner(debut: Node, de: number, fin: Node, a: number) {
    const plage = document.createRange()
    plage.setStart(debut, de)
    plage.setEnd(fin, a)
    const selection = window.getSelection() as Selection
    selection.removeAllRanges()
    selection.addRange(plage)
  }

  it("should quote a selection held in one text node, and open on the block without a quote when it crosses bold text or another block", () => {
    render(
      <>
        <p data-bloc={BLOC}>
          Sans réponse <strong>30 jours</strong> après le rappel.
        </p>
        <p data-bloc={BLOC_NEUF}>Autre bloc.</p>
      </>,
    )
    const bloc = document.querySelector(`[data-bloc="${BLOC}"]`) as HTMLElement
    const [avant, , apres] = [...bloc.childNodes]
    const publies = new Set([BLOC])
    selectionner(apres, 1, apres, 16)
    expect(passageChoisi(publies)).toMatchObject({ bloc: BLOC, citation: "après le rappel" })
    selectionner(avant, 0, apres, 6)
    expect(passageChoisi(publies)).toMatchObject({ bloc: BLOC, citation: null })
    selectionner(avant, 0, (document.querySelector(`[data-bloc="${BLOC_NEUF}"]`) as HTMLElement).firstChild as Node, 5)
    expect(passageChoisi(publies)).toBeNull()
    expect(plageDeLaCitation(bloc, "après  le rappel")?.toString()).toBe("après le rappel")
    expect(plageDeLaCitation(bloc, "Sans réponse 30 jours")).toBeNull()
  })
})
