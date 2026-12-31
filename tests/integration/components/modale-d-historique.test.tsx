// La modale « Historique des versions » (décision de JB du 03/12/2026, au lieu du tiroir) : ses quatre états, l'auteur
// d'une version écrite par un assistant ou par un ancien membre, la version actuelle étiquetée et montrée à l'ouverture,
// l'écart de la version choisie dans le volet d'à côté (liens internes par leur libellé, titres sans `#`), « Revenir à
// cette version » confirmé en ligne (et désactivé pour qui lit, absent de la version actuelle ; dans l'historique d'un
// bloc, dont l'actuelle est la plus récente, le retour de ce seul bloc), un tableau sans ses lignes, la ligne de résumé,
// et l'historique d'un bloc ouvert sur ce bloc, en modale. `fetch` simulé pour l'API du paquet : chaque cas sert ses réponses et lit ce qui est parti.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { HistoryEntry, HistorySummary, NodeHistoryDiffView, NodeHistoryView } from "../../../packages/plateforme/schemas/node-history"
import { ContexteDeRafraichissement } from "../../../packages/plateforme/ui/hote/rafraichir"
import { FournisseurDHistorique, useHistorique } from "../../../packages/plateforme/ui/noeud/historique-du-noeud"
import { ApercuDeLEcart } from "../../../packages/plateforme/ui/noeud/historique/apercu-de-l-ecart"
import { placeDuBlocRemis, resumeDeLaVersion } from "../../../packages/plateforme/ui/noeud/historique/libelles"
import { ModaleDHistorique } from "../../../packages/plateforme/ui/noeud/historique/modale-d-historique"
import { simulerLesDialogues } from "../../helpers/dialogue"

const CHEMIN = "ventes/strapi"
const fetchMock = vi.fn<typeof fetch>()

const RIEN: HistorySummary = { created: false, title: false, summary: false, kind: false, schema: false, added: 0, changed: 0, moved: 0, deleted: 0, section: null }

function version(revision: number, propres: Partial<HistoryEntry> = {}): HistoryEntry {
  return { revision, at: "2026-11-12T09:05:00.000Z", author: { name: "Claire Morel" }, summary: { ...RIEN, changed: 1 }, ...propres }
}

function vue(propres: Partial<NodeHistoryView> = {}): NodeHistoryView {
  return {
    path: CHEMIN,
    kind: "page",
    revision: 3,
    writable: true,
    entries: [version(3), version(2, { summary: { ...RIEN, changed: 3 } }), version(1, { author: null, summary: { ...RIEN, created: true } })],
    next: null,
    ...propres,
  }
}

const ECART: NodeHistoryDiffView = {
  revision: 2,
  previous: 1,
  header: {},
  schema: false,
  total: 3,
  blocks: [{ id: "b1", change: "changed", section: "Pas possible ou bloqué", before: "En attente de Kevin", after: "Cache de 3 mois, en cours avec Kevin" }],
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/** Sert la liste, l'écart et le retour ; `liste` peut être une réponse d'échec. */
function servir(liste: NodeHistoryView | Response, retour: Response = json(200, { data: { path: CHEMIN, revision: 4, restored: 2 } }), ecart: NodeHistoryDiffView = ECART) {
  fetchMock.mockImplementation(async (adresse, init) => {
    const url = String(adresse)
    if (init?.method === "POST") return retour.clone()
    if (url.includes("history/diff")) return json(200, { data: ecart })
    return liste instanceof Response ? liste.clone() : json(200, { data: liste })
  })
}

const relireLaPage = vi.fn()

const rendre = (scope: "page" | { block: string } = "page") =>
  render(
    <ContexteDeRafraichissement.Provider value={relireLaPage}>
      <ModaleDHistorique node={{ chemin: CHEMIN, titre: "Strapi x IA" }} scope={scope} open onClose={() => {}} />
    </ContexteDeRafraichissement.Provider>,
  )

beforeAll(() => {
  simulerLesDialogues()
})

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** La version 2, écrite par l'assistant de Claire Morel : son bouton se lit à son nom, puis à ce qu'elle a changé. */
const versionDeLAssistant = () => screen.findByRole("button", { name: /^Claire Morel.*3 blocs modifiés$/ })

/** Le volet de la version montrée, nommé par son titre (« Version du … »). */
const volet = () => within(screen.getByRole("region", { name: /^Version du / }))

describe("ModaleDHistorique", () => {
  it("should list the versions with their author, the person's name alone for one her assistant wrote, a former member's, open on the current one, and show what the chosen one changed beside the list", async () => {
    servir(vue())
    rendre()
    const modale = screen.getByRole("dialog", { name: "Historique des versions" })
    expect(within(modale).getByText("Strapi x IA")).toBeTruthy()
    expect(screen.getByRole("status", { name: "Chargement de l'historique" })).toBeTruthy()
    const ecriteParLAssistant = await versionDeLAssistant()
    expect(screen.queryByText(/Claude pour|Assistant pour/)).toBeNull()
    expect(screen.getByRole("button", { name: /^Ancien membre/ })).toBeTruthy()
    expect(screen.getByText("Page créée")).toBeTruthy()
    // À l'ouverture, la version actuelle, étiquetée, montrée à côté sans « Revenir ».
    const actuelle = screen.getByRole("button", { name: /^Claire Morel.*Actuelle.*1 bloc modifié$/ })
    expect(actuelle.getAttribute("aria-current")).toBe("true")
    expect(await volet().findByRole("heading", { name: /· Actuelle$/ })).toBeTruthy()
    expect(volet().queryByRole("button", { name: "Revenir à cette version" })).toBeNull()
    fireEvent.click(ecriteParLAssistant)
    expect(await volet().findByText("Cache de 3 mois, en cours avec Kevin")).toBeTruthy()
    expect(volet().getByText("Supprimé")).toBeTruthy()
    expect(volet().getByText("Ajouté")).toBeTruthy()
    expect(volet().getByText("Claire Morel · 3 blocs modifiés")).toBeTruthy()
    // Tous les blocs servis sont montrés ; les 2 que le service n'a pas servis se comptent.
    expect(volet().getByText("et 2 autres blocs")).toBeTruthy()
    expect((await versionDeLAssistant()).getAttribute("aria-current")).toBe("true")
  })

  it("should show one pane at a time under 768 px: the list with no version chosen, then the touched version, and back to the list by « Versions »", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    servir(vue())
    rendre()
    const ecriteParLAssistant = await versionDeLAssistant()
    expect(screen.queryByRole("region", { name: /^Version du / })).toBeNull()
    fireEvent.click(ecriteParLAssistant)
    expect(await volet().findByText("Claire Morel · 3 blocs modifiés")).toBeTruthy()
    fireEvent.click(volet().getByRole("button", { name: "Versions" }))
    await waitFor(() => expect(screen.queryByRole("region", { name: /^Version du / })).toBeNull())
    expect(await versionDeLAssistant()).toBeTruthy()
  })

  it("should say a failed read with Réessayer, then an empty history", async () => {
    servir(json(500, { error: { code: "internal" } }))
    rendre()
    expect(await screen.findByText("L'historique n'a pas pu être lu.")).toBeTruthy()
    servir(vue({ entries: [] }))
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }))
    expect(await screen.findByText("Aucune version publiée")).toBeTruthy()
  })

  it("should say in the question that the current sources stay, only when the page has some", async () => {
    for (const [propres, dite] of [[{ has_sources: true }, true], [{}, false]] as const) {
      servir(vue(propres))
      const { unmount } = rendre()
      fireEvent.click(await versionDeLAssistant())
      fireEvent.click(volet().getByRole("button", { name: "Revenir à cette version" }))
      expect(screen.getByText(/^Publier de nouveau cette version \?/).textContent?.endsWith(" Les sources actuelles de la page restent.")).toBe(dite)
      unmount()
    }
  })

  it("should restore the chosen version after an inline confirmation, and offer it disabled to a reader", async () => {
    servir(vue())
    const { unmount } = rendre()
    fireEvent.click(await versionDeLAssistant())
    fireEvent.click(volet().getByRole("button", { name: "Revenir à cette version" }))
    fireEvent.click(screen.getByRole("button", { name: "Revenir" }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true))
    const [, envoi] = fetchMock.mock.calls.find(([, init]) => init?.method === "POST") ?? []
    expect(JSON.parse(String(envoi?.body))).toEqual({ path: CHEMIN, revision: 2, base_revision: 3 })
    await waitFor(() => expect(relireLaPage).toHaveBeenCalled())
    unmount()
    servir(vue({ writable: false }))
    rendre()
    fireEvent.click(await versionDeLAssistant())
    expect(screen.getByRole("button", { name: "Revenir à cette version" }).hasAttribute("disabled")).toBe(true)
    expect(screen.getByText("Seuls ceux qui écrivent ce contenu peuvent revenir à une version.")).toBeTruthy()
  })

  it("should show a table's header versions alone, without scope nor restore", async () => {
    servir(vue({ kind: "table", entries: [version(2, { summary: { ...RIEN, schema: true } })] }))
    rendre()
    expect(await screen.findByText("Colonnes modifiées")).toBeTruthy()
    expect(screen.getByText("L'historique des lignes viendra plus tard.")).toBeTruthy()
    expect(screen.queryByRole("radiogroup")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /^Claire Morel/ }))
    expect(screen.queryByRole("button", { name: "Revenir à cette version" })).toBeNull()
  })

  it("should open a block's history on that block, in the modal", async () => {
    // L'icône d'un bloc ouvre l'historique par le fournisseur de l'écran (jsdom ne répond à aucune rupture : la fenêtre est large).
    servir(vue())
    function IconeDuBloc() {
      const historique = useHistorique()
      return (
        <button type="button" onClick={() => historique?.ouvrir({ block: "b1" })}>
          Historique du bloc
        </button>
      )
    }
    render(
      <ContexteDeRafraichissement.Provider value={relireLaPage}>
        <FournisseurDHistorique noeud={{ chemin: CHEMIN, titre: "Strapi x IA" }}>
          <IconeDuBloc />
        </FournisseurDHistorique>
      </ContexteDeRafraichissement.Provider>,
    )
    expect(screen.queryByRole("dialog")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Historique du bloc" }))
    const modale = await screen.findByRole("dialog", { name: "Historique des versions" })
    expect(within(modale).getByRole("radio", { name: "Ce bloc" })).toHaveAttribute("aria-checked", "true")
    await waitFor(() => expect(fetchMock.mock.calls.map(([adresse]) => String(adresse)).some((adresse) => adresse.includes("block=b1"))).toBe(true))
    fireEvent.click(within(modale).getByRole("button", { name: "Fermer" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("should start again from the scope asked for when reopened on another one, the version chosen before forgotten", async () => {
    servir(vue())
    const modale = (scope: "page" | { block: string }, open: boolean) => (
      <ContexteDeRafraichissement.Provider value={relireLaPage}>
        <ModaleDHistorique node={{ chemin: CHEMIN, titre: "Strapi x IA" }} scope={scope} open={open} onClose={() => {}} />
      </ContexteDeRafraichissement.Provider>
    )
    const lues = () => fetchMock.mock.calls.map(([adresse]) => String(adresse)).filter((adresse) => adresse.includes("nodes/history?"))
    const { rerender } = render(modale({ block: "b1" }, true))
    fireEvent.click(await versionDeLAssistant())
    expect((await versionDeLAssistant()).getAttribute("aria-current")).toBe("true")
    // La personne passe à la page, ferme, puis rouvre par l'icône d'un autre bloc.
    fireEvent.click(screen.getByRole("radio", { name: "Page" }))
    rerender(modale({ block: "b1" }, false))
    rerender(modale({ block: "b2" }, true))
    expect(screen.getByRole("radio", { name: "Ce bloc" })).toHaveAttribute("aria-checked", "true")
    await waitFor(() => expect(lues().at(-1)).toContain("block=b2"))
    expect((await versionDeLAssistant()).getAttribute("aria-current")).not.toBe("true")

    rerender(modale("page", false))
    rerender(modale("page", true))
    expect(screen.getByRole("radio", { name: "Page" })).toHaveAttribute("aria-checked", "true")
    await waitFor(() => expect(lues().at(-1)).not.toContain("block="))
  })

  it("should show the loading again for another version's changes and on « Réessayer », never the former ones", async () => {
    servir(vue())
    const { rerender } = render(<ApercuDeLEcart chemin={CHEMIN} revision={2} />)
    const enLecture = () => screen.queryByText("Chargement") !== null
    expect(enLecture()).toBe(true)
    expect(await screen.findByText("Cache de 3 mois, en cours avec Kevin")).toBeTruthy()

    fetchMock.mockImplementation(async () => json(500, { error: { code: "internal" } }))
    rerender(<ApercuDeLEcart chemin={CHEMIN} revision={1} />)
    expect(screen.queryByText("Cache de 3 mois, en cours avec Kevin")).toBeNull()
    expect(enLecture()).toBe(true)
    const reessayer = await screen.findByRole("button", { name: "Réessayer" })

    servir(vue())
    fireEvent.click(reessayer)
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull()
    expect(enLecture()).toBe(true)
    expect(await screen.findByText("Cache de 3 mois, en cours avec Kevin")).toBeTruthy()
    expect(fetchMock.mock.calls.map(([adresse]) => String(adresse)).filter((adresse) => adresse.includes("history/diff"))).toHaveLength(3)
  })

  it("should label a block's most recent version as current, and restore that block alone from an older one after a confirmation that says so", async () => {
    // La page a été publiée depuis (révision 5) sans toucher le bloc : sa plus récente, la 3, est son état présent.
    servir(vue({ revision: 5 }))
    rendre({ block: "b1" })
    const plusRecente = await screen.findByRole("button", { name: /^Claire Morel.*Actuelle.*1 bloc modifié$/ })
    expect(plusRecente.getAttribute("aria-current")).toBe("true")
    expect(await volet().findByRole("heading", { name: /· Actuelle$/ })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Revenir à cette version" })).toBeNull()
    fireEvent.click(await versionDeLAssistant())
    fireEvent.click(await volet().findByRole("button", { name: "Revenir à cette version" }))
    expect(screen.getByText(/^Ce bloc revient au 12 nov\..* ; le reste de la page ne change pas\.$/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Revenir" }))
    expect(await screen.findByText(/^Ce bloc est revenu au 12 nov\./)).toBeTruthy()
    const [, envoi] = fetchMock.mock.calls.find(([, init]) => init?.method === "POST") ?? []
    expect(JSON.parse(String(envoi?.body))).toEqual({ path: CHEMIN, revision: 2, base_revision: 5, block: "b1" })
  })

  it("should say before and after the restore that a block deleted since is put back in the page, and where, then offer no second restore of it", async () => {
    // La liste relue après le retour : la révision 6, sans le bloc sous son ancien identifiant, qui reste retiré.
    const retire = (propres: Partial<NodeHistoryView>) => {
      const { entries } = vue()
      return vue({ block_deleted: true, entries: entries.map((une) => (une.revision === 2 ? { ...une, block_place: { at: "after", excerpt: "Pas possible ou bloqué" } } : une)), ...propres })
    }
    servir(retire({ revision: 5 }))
    rendre({ block: "b1" })
    fireEvent.click(await versionDeLAssistant())
    fireEvent.click(await volet().findByRole("button", { name: "Revenir à cette version" }))
    expect(screen.getByText(/ne change pas\. Ce bloc, supprimé depuis, revient après «\sPas possible ou bloqué\s»\.$/)).toBeTruthy()
    servir(retire({ revision: 6 }), json(200, { data: { path: CHEMIN, revision: 6, restored: 2 } }))
    fireEvent.click(screen.getByRole("button", { name: "Revenir" }))
    expect(await screen.findByText(/^Ce bloc est remis dans la page, revenu au 12 nov\..* ; son historique repart de cette version\.$/)).toBeTruthy()
    // Le succès a retiré le bouton qui a lancé le geste : le focus est sur le titre du volet, pas sur `<body>`.
    await waitFor(() => expect(document.activeElement).toBe(volet().getByRole("heading", { level: 3 })))
    // Relu sur la révision 6, l'ancien identifiant n'offre plus de retour, sur cette version ni sur une autre.
    const envoye = fetchMock.mock.calls.findIndex(([, init]) => init?.method === "POST")
    await waitFor(() => expect(fetchMock.mock.calls.slice(envoye + 1).some(([adresse]) => String(adresse).includes("nodes/history?"))).toBe(true))
    expect(volet().queryByRole("button", { name: "Revenir à cette version" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /^Ancien membre/ }))
    expect(await volet().findByText("Ancien membre · Page créée")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Revenir à cette version" })).toBeNull()
    expect(volet().getByText("Ce bloc a été remis dans la page : son ancien historique ne permet plus d'y revenir.")).toBeTruthy()
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1)
  })

  it("should say each refusal of a block's restore by its own cause: already back in the page, a draft open, any other conflict", async () => {
    const refus = async (erreur: { code: string; details?: { reason: string } }) => {
      servir(vue({ revision: 5, block_deleted: true }), json(409, { error: { message: "refused", ...erreur } }))
      const { unmount } = rendre({ block: "b1" })
      fireEvent.click(await versionDeLAssistant())
      fireEvent.click(await volet().findByRole("button", { name: "Revenir à cette version" }))
      fireEvent.click(screen.getByRole("button", { name: "Revenir" }))
      const texte = (await screen.findByRole("alert")).textContent
      unmount()
      return texte
    }
    expect({
      dejaLa: await refus({ code: "conflict", details: { reason: "already_in_page" } }),
      brouillon: await refus({ code: "conflict", details: { reason: "draft_open" } }),
      autre: await refus({ code: "conflict" }),
    }).toEqual({
      dejaLa: "Ce bloc est déjà dans la page.",
      brouillon: "Ce contenu a des modifications non publiées : publiez-les ou abandonnez-les, puis revenez à la version.",
      autre: "L'action entre en conflit avec l'état actuel. Rechargez la page.",
    })
  })

  it("should say where a block deleted since comes back: after the block before it, first, or last", () => {
    // L'extrait tient à ses guillemets par des espaces insécables.
    const insecable = String.fromCharCode(160)
    expect({
      apres: placeDuBlocRemis({ at: "after", excerpt: "Pas possible ou bloqué" }),
      enTete: placeDuBlocRemis({ at: "start" }),
      enFin: placeDuBlocRemis({ at: "end" }),
      apresUneImage: placeDuBlocRemis({ at: "after", kind: "image" }),
      apresUnParagrapheVide: placeDuBlocRemis({ at: "after", kind: "paragraph" }),
      apresLeCode: placeDuBlocRemis({ at: "after", kind: "code" }),
      apresLeSchema: placeDuBlocRemis({ at: "after", kind: "mermaid" }),
      apresLEncadre: placeDuBlocRemis({ at: "after", kind: "callout" }),
    }).toEqual({
      apresLeCode: "Ce bloc, supprimé depuis, revient après le code.",
      apresLeSchema: "Ce bloc, supprimé depuis, revient après le schéma.",
      apresLEncadre: "Ce bloc, supprimé depuis, revient après l'encadré.",
      apresUneImage: "Ce bloc, supprimé depuis, revient après l'image.",
      apresUnParagrapheVide: "Ce bloc, supprimé depuis, revient après un paragraphe vide.",
      apres: `Ce bloc, supprimé depuis, revient après «${insecable}Pas possible ou bloqué${insecable}».`,
      enTete: "Ce bloc, supprimé depuis, revient en tête de la page.",
      enFin: "Ce bloc, supprimé depuis, revient en fin de page.",
    })
  })

  it("should read a block's text in the diff: an internal link by its label, underlined, one without a label as written, a heading without its markers, the rest as written", async () => {
    const ecart: NodeHistoryDiffView = {
      ...ECART,
      total: 2,
      blocks: [
        { id: "b2", change: "changed", section: "Suivi", before: "Voir [[ventes/qualifier_prospects]] **avant**", after: "Voir [[ventes/qualifier_prospects|Qualifier les prospects]] **avant**" },
        { id: "b3", change: "added", section: null, before: null, after: "## Possible" },
      ],
    }
    servir(vue(), undefined, ecart)
    rendre()
    fireEvent.click(await versionDeLAssistant())
    const libelle = await volet().findByText("Qualifier les prospects")
    expect(libelle.classList.contains("oto-link")).toBe(true)
    expect(libelle.closest("ins")?.textContent).toBe("Voir Qualifier les prospects **avant**")
    // Sans libellé, le titre de la cible n'est pas connu de la modale : le lien reste écrit, sans soulignement.
    const sansLibelle = volet().getByText("Voir [[ventes/qualifier_prospects]] **avant**")
    expect([sansLibelle.tagName, sansLibelle.querySelector(".oto-link")]).toEqual(["DEL", null])
    expect(volet().getByText("Possible").textContent).toBe("Possible")
    expect(volet().queryByText(/##/)).toBeNull()
  })

  it("should write what a version changed in one line", () => {
    const cas = {
      cree: resumeDeLaVersion({ ...RIEN, created: true }, "procedure"),
      section: resumeDeLaVersion({ ...RIEN, added: 3, section: { title: "Possible", change: "added" } }, "page"),
      titre: resumeDeLaVersion({ ...RIEN, title: true, changed: 1 }, "page"),
      supprimes: resumeDeLaVersion({ ...RIEN, deleted: 2 }, "page"),
      rien: resumeDeLaVersion(RIEN, "page"),
    }
    expect(cas).toEqual({ cree: "Procédure créée", section: "Section Possible ajoutée", titre: "Titre modifié, 1 bloc modifié", supprimes: "2 blocs supprimés", rien: "Aucun changement du texte" })
  })
})
