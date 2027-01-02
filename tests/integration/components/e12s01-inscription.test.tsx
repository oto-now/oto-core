import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FormulaireDInscription } from "@otomata_tech/oto_platform/ui"
import { DepartVersLOrganisation } from "../../../packages/plateforme/ui/inscription/depart-vers-l-organisation"
import { prefixePropose, slugPropose } from "../../../packages/plateforme/ui/inscription/formulaire-d-inscription"

// Le formulaire d'inscription (E12-S01, AC-12) : un seul champ, le nom, dont se déduisent l'adresse et le préfixe (sur un
// conflit, une variante libre est reprise ; à défaut, seul le champ en cause revient) ; l'adresse lue sous le champ après une pause de
// frappe, par l'aperçu qui n'écrit rien ; un seul bouton, qui crée au premier clic ; puis le départ vers l'adresse de la
// nouvelle organisation, dès qu'elle répond ; les refus dits en français, sauf le texte du contrôle d'abus de l'hôte,
// dit tel quel. `fetch` simulé pour l'API et pour la sonde de l'adresse.

const assign = vi.fn()

function reponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

const apercuDe = (hote: string) => () => reponse(200, { data: { created: false, org: {}, addresses: { hosts: [hote], added: [hote] } } })
const creee = (hote: string) => () => reponse(201, { data: { created: true, org: {}, hosts: [hote], setup: [] } })
/** Le refus `conflict` du service : le champ pris, et la variante libre quand il en a trouvé une. */
const pris = (details: Record<string, unknown>) => () => reponse(409, { error: { code: "conflict", message: "…", details } })
const adressePrise = { field: "org", host: "atelier.oto.test" }
const conflit = pris(adressePrise)
const VARIANTE = { org: "atelier-2", prefix: "atelier2", host: "atelier-2.oto.test" }
const interblocage = () => reponse(409, { error: { code: "conflict", message: "Another change ran at the same time. Nothing was saved: retry.", details: { reason: "deadlock" } } })

/** Les corps reçus par l'API, dans l'ordre : aperçus (`confirm: false`) et créations (`confirm: true`). */
let recus: Record<string, unknown>[] = []
let sondes: string[] = []

/** L'API simulée : ce que rend un aperçu, ce que rendent les créations dans l'ordre, et si l'adresse sondée répond. */
/** `repond` : l'adresse répond (`true`), refuse la connexion (`false`), ou la laisse suspendue (`"suspendue"`, une promesse qui ne se règle jamais, même abandonnée). */
type Sonde = boolean | "suspendue"

function api({ apercu = apercuDe("atelier.oto.test"), creations = [], repond = true }: { apercu?: () => Response; creations?: (() => Response)[]; repond?: Sonde | (() => Sonde) }) {
  const suite = [...creations]
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (adresse, init) => {
      if (!String(adresse).startsWith("/api/platform/")) {
        sondes.push(String(adresse))
        const issue = typeof repond === "function" ? repond() : repond
        if (issue === "suspendue") return new Promise<Response>(() => {})
        if (!issue) throw new TypeError("Failed to fetch")
        return new Response(null)
      }
      const corps = JSON.parse(String(init?.body)) as Record<string, unknown>
      recus.push(corps)
      if (corps.confirm !== true) return apercu()
      const rendre = suite.shift()
      if (!rendre) throw new Error("unexpected creation")
      return rendre()
    }),
  )
}

const creer = () => screen.getByRole("button", { name: "Créer l'organisation" })
const nomme = (valeur: string) => fireEvent.change(screen.getByLabelText("Nom de l'organisation"), { target: { value: valeur } })

/**
 * Clique sur « Créer l'organisation » à l'instant où `texte` paraît, avant tout effet différé du rendu qui l'affiche :
 * hors `act`, React planifie ses effets après la microtâche où `MutationObserver` rend la main. `findByText` laisse cet
 * ordre au hasard de la charge.
 */
async function creerDesQueParait(texte: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false)
  await new Promise<void>((fait) => {
    const guet = new MutationObserver(() => {
      if (!screen.queryByText(texte)) return
      guet.disconnect()
      creer().click()
      fait()
    })
    guet.observe(document.body, { subtree: true, childList: true, characterData: true })
  })
}
/** Plus long que la pause avant l'aperçu (400 ms). */
const apresLaPause = () => new Promise((fait) => setTimeout(fait, 600))

beforeEach(() => {
  recus = []
  sondes = []
  assign.mockReset()
  vi.stubGlobal("location", { ...window.location, protocol: "https:", assign })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("slugPropose, prefixePropose", () => {
  it("should derive the address and the tool prefix from the name, as the schemas admit them", () => {
    expect(slugPropose("  Société Générale d'Études  ")).toBe("societe-generale-d-etudes")
    expect(prefixePropose("societe-generale-d-etudes")).toBe("societegener")
    expect(prefixePropose("3d-atelier")).toBe("datelier")
  })
})

describe("FormulaireDInscription (AC-12)", () => {
  it("should show the address after a pause of typing, create at the first click and leave for the address once it answers", async () => {
    api({ creations: [creee("atelier.oto.test")] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    // Un seul champ à l'écran : l'adresse et le préfixe se déduisent du nom, sans champ.
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
    expect(screen.queryByLabelText("Adresse")).toBeNull()
    expect(screen.queryByLabelText("Préfixe des outils")).toBeNull()

    // Sans clic : l'aperçu part seul, et n'écrit rien.
    expect(await screen.findByText("Votre organisation sera servie à atelier.oto.test.")).toBeInTheDocument()
    expect(recus).toEqual([{ name: "Atelier", org: "atelier", prefix: "atelier", confirm: false }])

    fireEvent.click(creer())
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://atelier.oto.test/"))
    expect(recus[1]).toEqual({ name: "Atelier", org: "atelier", prefix: "atelier", confirm: true })
    // La sonde vise un fichier statique, jamais la racine : elle redirige vers l'authentification, illisible d'une autre origine.
    expect(sondes).toEqual(["https://atelier.oto.test/favicon.ico"])
  })

  it("should create at a click that comes before the preview, without sending the preview", async () => {
    api({ creations: [creee("atelier.oto.test")] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    fireEvent.click(creer())
    await waitFor(() => expect(assign).toHaveBeenCalled())
    expect(recus).toEqual([{ name: "Atelier", org: "atelier", prefix: "atelier", confirm: true }])
  })

  it("should stay on the page, with its steps and a link, while the new address does not answer", async () => {
    api({ creations: [creee("atelier.oto.test")], repond: false })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    fireEvent.click(creer())
    expect(await screen.findByText("Votre organisation est créée.")).toBeInTheDocument()
    // Le focus est posé par un effet, après le rendu du texte : on l'attend, comme le lecteur d'écran le reçoit.
    await waitFor(() => expect(screen.getByRole("heading", { name: "Votre espace se prépare" })).toHaveFocus())
    expect(screen.getAllByRole("listitem").map((etape) => etape.textContent)).toEqual([
      "Organisation créée (fait)",
      "Adresse réservée (fait)atelier.oto.test",
      "Mise en ligne sécurisée (en cours)Le certificat de votre adresse s'installe.",
    ])
    expect(screen.getByRole("progressbar", { name: "Mise en ligne de votre espace" })).toBeInTheDocument()
    // Aucun lien vers l'adresse tant qu'elle ne répond pas : il mènerait à l'erreur du navigateur.
    expect(screen.queryByRole("link")).toBeNull()
    await waitFor(() => expect(sondes).toHaveLength(1))
    expect(assign).not.toHaveBeenCalled()
  })

  it("should keep a refusal of the preview silent, and say a refusal of the creation in French, the host's abuse check in its own words", async () => {
    const refus = (details: Record<string, unknown>) => () => reponse(403, { error: { code: "forbidden", message: "…", details } })
    api({ apercu: refus({ reason: "signup_refused", text: "Acceptez les conditions." }), creations: [refus({ reason: "email_required" }), refus({ reason: "signup_refused", text: "Captcha invalide." })] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    await waitFor(() => expect(recus).toHaveLength(1))
    expect(screen.queryByRole("alert")).toBeNull()

    fireEvent.click(creer())
    expect(await screen.findByRole("alert")).toHaveTextContent("L'inscription demande une adresse email vérifiée.")
    fireEvent.click(creer())
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Captcha invalide."))
  })

  it("should say in French when to retry past the bound on previews, at the preview and at creation, and keep what was typed", async () => {
    const borne = (secondes: number) => () => reponse(429, { error: { code: "rate_limited", message: "…", details: { retry_after_s: secondes } } })
    api({ apercu: borne(42), creations: [borne(4_000)] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    expect(await screen.findByRole("alert")).toHaveTextContent("Trop d'essais en peu de temps : réessayez dans 42 secondes.")
    expect(screen.getByLabelText("Nom de l'organisation")).toHaveValue("Atelier")

    // L'aperçu refusé n'empêche pas de créer.
    fireEvent.click(creer())
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Trop d'essais en peu de temps : réessayez dans 2 heures."))
    expect(screen.getByLabelText("Nom de l'organisation")).toHaveValue("Atelier")
    expect(creer()).toBeEnabled()
  })

  it("should ask the host's terms when it gives them, and send them accepted (P5)", async () => {
    api({ creations: [creee("atelier.oto.test")] })
    render(<FormulaireDInscription conditions={{ libelle: "conditions générales", url: "https://oto.test/cgu" }} />)
    nomme("Atelier")
    expect(creer()).toBeDisabled()
    expect(screen.getByRole("link", { name: "conditions générales" })).toHaveAttribute("href", "https://oto.test/cgu")
    fireEvent.click(screen.getByRole("checkbox"))
    fireEvent.click(creer())
    await waitFor(() => expect(assign).toHaveBeenCalled())
    expect(recus).toEqual([{ name: "Atelier", org: "atelier", prefix: "atelier", accepted_terms: true, confirm: true }])
  })

  it("should show no box and send no acceptance without the host's terms", () => {
    render(<FormulaireDInscription />)
    expect(screen.queryByRole("checkbox")).toBeNull()
  })

  it("should take the free variant of the preview without asking anything, show its address, and create with it", async () => {
    const apercus = [pris({ ...adressePrise, suggestion: VARIANTE })]
    api({ apercu: () => (apercus.shift() ?? apercuDe(VARIANTE.host))(), creations: [creee(VARIANTE.host)] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    expect(await screen.findByText("Votre organisation sera servie à atelier-2.oto.test.")).toBeInTheDocument()
    expect(screen.getByText("L'adresse atelier.oto.test est déjà prise.")).toBeInTheDocument()
    // Le préfixe change aussi ici : il se dit avec la valeur adoptée, sans champ.
    expect(screen.getByText("Le préfixe des outils « atelier » est déjà pris : vos outils porteront « atelier2 ».")).toBeInTheDocument()
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
    expect(screen.queryByRole("alert")).toBeNull()

    fireEvent.click(creer())
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://atelier-2.oto.test/"))
    expect(recus.at(-1)).toEqual({ name: "Atelier", org: "atelier-2", prefix: "atelier2", confirm: true })
  })

  it("should show the tool prefix adopted by the preview, and what it replaces", async () => {
    const apercus = [pris({ field: "prefix", suggestion: { org: "atelier", prefix: "atelier2", host: "atelier.oto.test" } })]
    api({ apercu: () => (apercus.shift() ?? apercuDe("atelier.oto.test"))() })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    expect(await screen.findByText("Le préfixe des outils « atelier » est déjà pris : vos outils porteront « atelier2 ».")).toBeInTheDocument()
    expect(screen.queryByText(/L'adresse .* est déjà prise/)).toBeNull()
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
  })

  it("should send no preview after a creation clicked as soon as the variant shows", async () => {
    const apercus = [pris({ ...adressePrise, suggestion: VARIANTE })]
    api({ apercu: () => (apercus.shift() ?? apercuDe(VARIANTE.host))(), creations: [creee(VARIANTE.host)] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    await creerDesQueParait("Votre organisation sera servie à atelier-2.oto.test.")
    await apresLaPause()
    expect(recus.map((corps) => corps.confirm)).toEqual([false, true])
  })

  it("should say the refusal of a second creation clicked as soon as the first refusal shows", async () => {
    api({ creations: [pris({ ...adressePrise, suggestion: VARIANTE }), pris({ field: "prefix", suggestion: { ...VARIANTE, prefix: "atelier3" } })] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    const premier = creerDesQueParait("L'adresse atelier.oto.test est déjà prise : une adresse libre est proposée.")
    creer().click()
    await premier
    await apresLaPause()
    expect(screen.getByRole("alert")).toHaveTextContent("Le préfixe des outils « atelier2 » est déjà pris : « atelier3 » est proposé.")
  })

  it("should give the focus back to the button after a refused creation", async () => {
    api({ creations: [conflit] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    creer().focus()
    fireEvent.click(creer())
    // Ce que fait le navigateur, et pas jsdom, d'un bouton devenu inerte : le focus tombe sur `<body>`.
    const relais = document.body.appendChild(document.createElement("button"))
    relais.focus()
    relais.remove()
    await screen.findByRole("alert")
    await waitFor(() => expect(creer()).toHaveFocus())
  })

  it("should say what is taken at creation and the variant proposed, wait for another click, and drop the variant with the name", async () => {
    api({ apercu: apercuDe(VARIANTE.host), creations: [pris({ ...adressePrise, suggestion: VARIANTE }), pris({ field: "prefix", suggestion: { ...VARIANTE, prefix: "atelier3" } })] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    fireEvent.click(creer())
    expect(await screen.findByRole("alert")).toHaveTextContent("L'adresse atelier.oto.test est déjà prise : une adresse libre est proposée.")
    expect(screen.getByText("Votre organisation sera servie à atelier-2.oto.test.")).toBeInTheDocument()
    expect(assign).not.toHaveBeenCalled()

    fireEvent.click(creer())
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Le préfixe des outils « atelier2 » est déjà pris : « atelier3 » est proposé."))
    expect(screen.getAllByRole("textbox")).toHaveLength(1)

    nomme("Fournil")
    await waitFor(() => expect(recus.at(-1)).toEqual({ name: "Fournil", org: "fournil", prefix: "fournil", confirm: false }))
  })

  it("should give back only the address when it is taken without a variant, name it, and preview what is typed", async () => {
    api({ apercu: apercuDe("atelier.oto.test"), creations: [conflit] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    await screen.findByText("Votre organisation sera servie à atelier.oto.test.")
    fireEvent.click(creer())
    expect(await screen.findByRole("alert")).toHaveTextContent("L'adresse atelier.oto.test est déjà prise : choisissez-en une autre.")
    // L'adresse refusée ne se promet plus.
    expect(screen.queryByText(/sera servie/)).toBeNull()
    expect(screen.getByLabelText("Adresse")).toHaveValue("atelier")
    expect(screen.getByLabelText("Adresse")).toBeInvalid()
    expect(screen.getByLabelText("Adresse")).toHaveAccessibleDescription("Déjà prise.")
    expect(screen.queryByLabelText("Préfixe des outils")).toBeNull()

    api({ apercu: apercuDe("atelier-nord.oto.test") })
    fireEvent.change(screen.getByLabelText("Adresse"), { target: { value: "atelier-nord" } })
    await screen.findByText("Votre organisation sera servie à atelier-nord.oto.test.")
    expect(screen.getByLabelText("Adresse")).toBeValid()
    // Le préfixe, non touché, suit l'adresse saisie : un préfixe pris se libère du même geste.
    expect(recus.at(-1)).toEqual({ name: "Atelier", org: "atelier-nord", prefix: "ateliernord", confirm: false })

    // Une adresse saisie à la main n'est jamais remplacée : le refus se dit, la saisie reste.
    api({ apercu: pris({ field: "org", host: "fournil.oto.test", suggestion: VARIANTE }) })
    fireEvent.change(screen.getByLabelText("Adresse"), { target: { value: "fournil" } })
    expect(await screen.findByRole("alert")).toHaveTextContent("L'adresse fournil.oto.test est déjà prise : choisissez-en une autre.")
    expect(screen.getByLabelText("Adresse")).toHaveValue("fournil")
  })

  it("should give back only the prefix, under « Options avancées », when it alone is taken", async () => {
    api({ creations: [pris({ field: "prefix" })] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    fireEvent.click(creer())
    expect(await screen.findByRole("alert")).toHaveTextContent("Le préfixe des outils « atelier » est déjà pris : choisissez-en un autre.")
    expect(screen.queryByLabelText("Adresse")).toBeNull()
    const prefixe = screen.getByLabelText("Préfixe des outils")
    expect(prefixe).toHaveValue("atelier")
    expect(prefixe).toBeInvalid()
    expect(prefixe).toHaveAccessibleDescription("Déjà pris.")
    const repli = screen.getByText("Options avancées").closest("details")
    expect(repli).toContainElement(prefixe)
    expect(repli).toHaveAttribute("open")
  })

  it("should give back the prefix when the address typed yields none, once its field is left", async () => {
    api({ creations: [conflit] })
    render(<FormulaireDInscription />)
    nomme("Atelier")
    fireEvent.click(creer())
    const adresse = await screen.findByLabelText("Adresse")
    fireEvent.change(adresse, { target: { value: "2026" } })
    expect(screen.queryByLabelText("Préfixe des outils")).toBeNull()
    fireEvent.blur(adresse)
    expect(screen.getByLabelText("Préfixe des outils")).toHaveValue("")
  })

  it("should say a conflict seen by the preview, and give the field back only when the name field is left", async () => {
    api({ apercu: conflit })
    render(<FormulaireDInscription />)
    const nom = screen.getByLabelText("Nom de l'organisation")
    fireEvent.focus(nom)
    nomme("Atelier")
    expect(await screen.findByRole("alert")).toHaveTextContent("L'adresse atelier.oto.test est déjà prise : choisissez-en une autre.")
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
    fireEvent.blur(nom)
    expect(screen.getByLabelText("Adresse")).toHaveValue("atelier")
  })

  it("should say a deadlock at creation as a retry, never as a taken address, and keep the preview silent on it", async () => {
    api({ apercu: interblocage, creations: [interblocage] })
    render(<FormulaireDInscription />)
    const nom = screen.getByLabelText("Nom de l'organisation")
    fireEvent.focus(nom)
    nomme("Atelier")
    await waitFor(() => expect(recus).toHaveLength(1))
    // La réponse de l'aperçu lue : un conflit y aurait posé son alerte.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    fireEvent.blur(nom)
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getAllByRole("textbox")).toHaveLength(1)

    fireEvent.click(creer())
    expect(await screen.findByRole("alert")).toHaveTextContent("Une autre modification a eu lieu au même moment. Rien n'a été enregistré : réessayez.")
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
  })

  it("should not judge the name while it is typed, and say a one-letter name is too short when the field is left or Enter is pressed", () => {
    api({})
    render(<FormulaireDInscription />)
    const nom = screen.getByLabelText("Nom de l'organisation")
    const TROP_COURT = "Le nom doit compter au moins 2 caractères."
    nomme("o")
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
    expect(screen.queryByText(TROP_COURT)).toBeNull()
    expect(creer()).toBeDisabled()

    fireEvent.keyDown(nom, { key: "Enter" })
    expect(screen.getByText(TROP_COURT)).toBeInTheDocument()
    expect(screen.getAllByRole("textbox")).toHaveLength(1)

    nomme("ot")
    expect(screen.queryByText(TROP_COURT)).toBeNull()
    fireEvent.blur(nom)
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
    expect(creer()).toBeEnabled()
  })

  it.each([
    ["all digits", "2026"],
    ["non-Latin characters", "東京"],
  ])("should ask for the address and the prefix when nothing valid comes out of a name of %s", (_what, nom) => {
    api({})
    render(<FormulaireDInscription />)
    expect(creer()).toBeDisabled()
    nomme(nom)
    // Le nom n'est jugé qu'à la sortie du champ.
    expect(screen.queryByLabelText("Adresse")).toBeNull()
    fireEvent.blur(screen.getByLabelText("Nom de l'organisation"))
    expect(screen.getByText("Ce nom ne donne pas d'adresse ou de préfixe valide : choisissez-les.")).toBeInTheDocument()
    expect(creer()).toBeDisabled()
    fireEvent.change(screen.getByLabelText("Adresse"), { target: { value: "atelier" } })
    fireEvent.change(screen.getByLabelText("Préfixe des outils"), { target: { value: "atelier" } })
    expect(creer()).toBeEnabled()
  })
})

describe("DepartVersLOrganisation", () => {
  it("should say the last step done and leave once the address answers", async () => {
    api({})
    render(<DepartVersLOrganisation adresse="https://atelier.oto.test/" />)
    expect(await screen.findByText("C'est prêt : ouverture de votre espace.")).toBeInTheDocument()
    expect(screen.getAllByRole("listitem")[2]).toHaveTextContent("Mise en ligne sécurisée (fait)")
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://atelier.oto.test/"))
    expect(sondes[0]).toBe("https://atelier.oto.test/favicon.ico")
  })

  it("should say the delay after two minutes without an answer, give the link, and keep probing", async () => {
    vi.useFakeTimers()
    let enLigne = false
    api({ repond: () => enLigne })
    render(<DepartVersLOrganisation adresse="https://atelier.oto.test/" />)
    await act(() => vi.advanceTimersByTimeAsync(121_000))
    expect(screen.getByText(/La mise en ligne prend plus de temps que prévu/)).toBeInTheDocument()
    expect(screen.queryByRole("progressbar")).toBeNull()
    expect(screen.getByRole("link", { name: "Ouvrir atelier.oto.test" })).toHaveAttribute("href", "https://atelier.oto.test/")

    const avant = sondes.length
    enLigne = true
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(sondes.length).toBeGreaterThan(avant)
    expect(assign).toHaveBeenCalledWith("https://atelier.oto.test/")
  })

  it("should count a hanging connection as a failure: the next probe leaves, and the delay is still said", async () => {
    vi.useFakeTimers()
    api({ repond: "suspendue" })
    render(<DepartVersLOrganisation adresse="https://atelier.oto.test/" />)
    await act(() => vi.advanceTimersByTimeAsync(9_000))
    // Une sonde bornée à 5 s, puis 3 s d'attente : la deuxième part à 8 s.
    expect(sondes).toHaveLength(2)
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    expect(screen.getByText(/La mise en ligne prend plus de temps que prévu/)).toBeInTheDocument()
    expect(assign).not.toHaveBeenCalled()
  })
})
