// Le rail porté d'oto-frontend, la seule coque (E05-S09, partie a) : ses zones dans l'ordre (AC-a3), ses
// menus et leurs gestes par l'API du paquet (AC-a4), les procédures dans l'arbre (AC-a5), la navigation
// par le lien de l'hôte et la ligne courante (AC-a6), la palette (AC-a7), et ses morceaux dans la barre
// latérale d'un ERP (AC-a8) ; E05-S10 (partie b) : le « + » d'une procédure (AC-b1), le dépliage au clic
// (AC-b2), la création sans dialogue (AC-b3), le déplacement par glisser-déposer et par « ⋯ » (AC-b7) ;
// partie b2 : la confirmation sur l'aperçu du service (AC-b7), le « ⋯ » sans « Renommer » (AC-b8), le
// rangement entre frères (AC-b9), « Dupliquer » (AC-b10), « Supprimer » et le lien de la corbeille (AC-b11) ;
// le nœud créé montré avant la relecture de l'arbre, à l'adresse que le service rend (AC-c2). E05-S11 (lot e) :
// Connecteurs au pied (AC-32), le menu de l'entreprise (AC-31, AC-33), le menu du compte (AC-6, AC-e22), le
// « + » de Privé (AC-34), le résumé par genre (AC-e21), « Contexte · <section> » (AC-18). E05-S12 (lot D) : créer,
// déposer et ranger sous un Contexte (AC-25 à AC-27). E11-S20 : l'arbre relu seul, à la navigation, au retour sur
// l'onglet, après un geste (AC-3 à AC-8). E05-S13 (lot B, AC-12) : le titre d'une section qui la plie. E05-S11
// (lot e) et E11-S05 : la coque sans tiret cadratin, les glyphes d'une procédure et d'un tableau, le sélecteur
// d'organisation ; en fin de fichier, sur un arbre à elle.
// L'hôte est simulé par ce qu'il prête (`ContexteDeLHote`, la relecture) ; l'API, par `fetch`.
import type { AnchorHTMLAttributes, ReactNode } from "react"
import { Play } from "@phosphor-icons/react/dist/ssr/Play"
import { Table } from "@phosphor-icons/react/dist/ssr/Table"
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { MoveImpact, TreeNode } from "@otomata_tech/oto_platform/schemas"
import {
  ContexteDeLHote,
  ContexteDeRafraichissement,
  CoquilleOto,
  NavigateurDArbre,
  RailApplication,
  RailSection,
  SectionsDuRail,
  type AdressesDuRail,
  type RailApplicationProps,
} from "@otomata_tech/oto_platform/ui"
import * as LIBELLES_DE_LA_COQUE from "../../../packages/plateforme/ui/coque/libelles"
import { relireLeRail } from "../../../packages/plateforme/ui/coque/use-arbre-du-rail"
import { simulerLesDialogues } from "../../helpers/dialogue"
import { choisirDansLaListe } from "../../helpers/liste-de-choix"

const noeud = (path: string, kind: TreeNode["kind"], title: string, children: TreeNode[] = []): TreeNode => ({ id: `id:${path}`, path, kind, title, status: "published", level: 3, children })

// L'arbre de Claire, membre de Ventes : Tout le monde (son Contexte, Conseil et sa grille), Ventes (son
// Contexte et une procédure), Privé (son Contexte et ses notes).
const ARBRE: TreeNode[] = [
  noeud("guide", "page", "Guide de Démo", [
    noeud("contexte", "context", "Contexte de l'organisation"),
    noeud("conseil", "page", "Conseil", [noeud("conseil/grille", "table", "Grille tarifaire")]),
    noeud("private", "page", "Espaces personnels", [noeud("private/claire", "page", "Claire", [noeud("private/claire/contexte", "context", "Contexte"), noeud("private/claire/notes", "page", "Notes")])]),
    noeud("ventes", "page", "Ventes", [noeud("ventes/contexte", "context", "Contexte"), noeud("ventes/qualifier", "procedure", "Qualifier un prospect")]),
  ]),
]
const EQUIPES = [{ slug: "ventes", name: "Ventes", folder: "ventes" }]

const ADRESSES: AdressesDuRail = {
  pages: "/n/",
  accueil: "/",
  journal: "/journal",
  equipes: "/teams",
  brancher: "/connect",
  usage: "/admin/usage",
  retours: "/admin/feedback",
  organisation: "/admin/organization",
  connecteurs: "/admin/connectors",
  corbeille: "/trash",
  profil: "/profile",
}

/** Le lien de l'hôte : une ancre marquée, pour reconnaître ce qu'il rend. */
function LienDeLHote({ href, children, ...reste }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a href={href} data-lien="hote" {...reste}>
      {children}
    </a>
  )
}

const hote = vi.hoisted(() => ({ naviguer: vi.fn(), deconnecter: vi.fn(), rafraichir: vi.fn() }))

const PROPS: RailApplicationProps = {
  entreprise: { nom: "Démo", logo: null },
  arbre: { data: { tree: ARBRE, truncated: false } },
  equipes: { data: EQUIPES },
  handle: "claire",
  compte: "Claire Morel",
  administre: true,
  adresses: ADRESSES,
}

/** Le rail sous l'hôte simulé, à cette adresse ; rerendu à une autre, c'est une navigation. */
function railA(chemin: string, props: Partial<RailApplicationProps> = {}) {
  return (
    <CoquilleOto pleinePage>
      <ContexteDeRafraichissement.Provider value={hote.rafraichir}>
        <ContexteDeLHote.Provider value={{ Lien: LienDeLHote, chemin, naviguer: hote.naviguer, deconnecter: hote.deconnecter }}>
          <RailApplication {...PROPS} {...props} />
        </ContexteDeLHote.Provider>
      </ContexteDeRafraichissement.Provider>
    </CoquilleOto>
  )
}

function monter(props: Partial<RailApplicationProps> = {}, chemin = "/n/conseil/grille") {
  render(railA(chemin, props))
  // `hidden` : sous 768 px, le tiroir fermé est caché aux lecteurs d'écran (sans nom accessible), et le
  // test le lit quand même ; le rail est la seule navigation rendue ici.
  return screen.getByRole("navigation", { hidden: true })
}

type Reponse = { data: unknown } | { error: { code: "forbidden" | "conflict" | "stale_revision" | "not_found" | "internal"; message: string; details?: Record<string, unknown> } }

const STATUTS = { forbidden: 403, conflict: 409, stale_revision: 409, not_found: 404, internal: 500 } as const

/** Une réponse de l'API, au statut de son code. */
function repondre(reponse: Reponse): Response {
  const statut = "error" in reponse ? STATUTS[reponse.error.code] : 200
  return new Response(JSON.stringify(reponse), { status: statut, headers: { "content-type": "application/json" } })
}

/** La racine telle que la lisent les « Droits de Tout le monde » (`GET rules?path=guide&subjects`). */
const RACINE_LUE = {
  path: "guide",
  title: "Guide de Démo",
  owner: { kind: "org" },
  viewerLevel: 3,
  rules: [],
  general: null,
  people: [],
  team: null,
  organisation: { level: "read", inherited: "read" },
  subjects: { organisation: "Démo", teams: [{ id: "t-ventes", name: "Ventes" }], people: [{ id: "u-marc", name: "Marc Dupont" }] },
}

/** Une relecture de l'arbre en panne : l'arbre montré reste (E11-S20, AC-6). */
const PANNE: Reponse = { error: { code: "internal", message: "Internal error." } }

/** L'arbre que rend une relecture (`GET nodes/tree?include=teams`, E11-S20). */
const arbreRelu = (tree: TreeNode[]): Reponse => ({ data: { tree, truncated: false } })

/**
 * Les relectures de l'arbre par le rail (E11-S20, `GET nodes/tree`) : servies hors de la file des réponses et des
 * appels relus, chacune par la première de `reponses`, sinon en panne (l'arbre montré reste) ; comptées.
 */
const relectures: { nombre: number; reponses: Reponse[] } = { nombre: 0, reponses: [] }

/**
 * L'API simulée, qui répond sans attendre : chaque appel est rendu par `reponses`, dans l'ordre, un refus
 * au statut de son code ; les appels se relisent. Les relectures de l'arbre passent par `relectures`.
 */
function simulerLAPI(...reponses: Reponse[]) {
  const appels: { url: string; methode: string; corps: unknown }[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/platform/nodes/tree?include=teams") {
        relectures.nombre++
        return repondre(relectures.reponses.shift() ?? PANNE)
      }
      appels.push({ url, methode: init?.method ?? "GET", corps: init?.body ? JSON.parse(String(init.body)) : undefined })
      return repondre(reponses.shift() ?? { data: {} })
    }),
  )
  return appels
}

/** `GET trash/impact` : personne d'autre ne lit le contenu ; puis un contenu partagé hors de son équipe. */
const SANS_PARTAGE: Reponse = { data: { path: "conseil", shared: { teams: [], people: 0, org: false } } }
const partage = (shared: { teams: { name: string; level: string }[]; people: number; org: boolean }): Reponse => ({ data: { path: "conseil", shared } })

const REFUS: Reponse = { error: { code: "forbidden", message: "Only a writer of ventes can write here: ask Ada." } }

type Changement = MoveImpact["gained"][number]

const membre = (name: string, before: Changement["before"], after: Changement["after"]): Changement => ({ userId: `u-${name}`, name, before, after })

/** L'aperçu d'un déplacement (`GET nodes/impact`, E05-S10 b2) : par défaut, un changement de propriétaire seul. */
function impact(surcharge: Partial<MoveImpact>): Reponse {
  const place = { space: "all", owner: "organisation Démo" } as const
  const totals = { gained: 0, lost: 0, changed: 0 }
  return { data: { path: "conseil/grille", newPath: "grille", changes: true, before: place, after: place, gained: [], lost: [], changed: [], totals, pass: null, ...surcharge } }
}

/** Ouvre au clavier le menu d'un déclencheur qui a le focus, puis choisit la ligne de ce rang (Entrée). */
function choisirAuClavier(declencheur: HTMLElement, rang = 0) {
  declencheur.focus()
  fireEvent.keyDown(declencheur, { key: "ArrowDown" })
  for (let pas = 0; pas <= rang; pas++) fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" })
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Enter" })
}

const menu = () => within(screen.getByRole("menu"))
const itemsDuMenu = () => menu().getAllByRole("menuitem").map((item) => item.textContent)

/** Le corps d'une création sans dialogue (AC-b3) : « Sans titre », le résumé par défaut de son genre (AC-e21), et la colonne clé d'un tableau. */
const NEUF = { title: "Sans titre" }
// E11-S05 (AC-f3) : le résumé par défaut d'une procédure dit comment l'écrire ; ceux d'une page et d'un tableau ne changent pas.
const RESUMES = {
  page: "Résumé de la page à compléter.",
  table: "Résumé du tableau à compléter.",
  procedure: "Résumé à compléter : dites ce que fait la procédure et comment on la demande, avec les mots de l'équipe. L'assistant la choisit sur ce résumé et sur le titre.",
}
const COLONNE_CLE = { header: { columns: [{ name: "nom", type: "text" }], key: "nom" } }

/** La palette est un `<dialog>` toujours monté : elle est ouverte quand elle porte `open`. */
const paletteOuverte = () => document.querySelector("dialog.oto-palette")?.hasAttribute("open") ?? false

beforeAll(simulerLesDialogues)

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  relectures.nombre = 0
  relectures.reponses = []
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("RailApplication zones (AC-a3)", () => {
  // #221 (D5, D6) : le bloc de l'organisation mène à l'accueil, qui n'a plus de ligne ; « Rechercher » le suit. Le pied porte
  // « Connecteurs » au-dessus de la personne (revenu le 03/12/2026, décidé par JB).
  it("should lay out the organisation leading home, Rechercher, one section per space opened by its Contexte, then Connecteurs and the account at the foot, without Accueil, Agents, Procédures, the colour nor the bin as lines", () => {
    const rail = monter({}, "/")

    const accueil = within(rail).getByRole("link", { name: "Démo" })
    const ordre = [
      accueil,
      within(rail).getByRole("button", { name: "Rechercher" }),
      // Le titre d'une section est dans son bouton de pli (E05-S13, AC-12).
      within(rail).getByRole("button", { name: "Replier Tout le monde" }),
      within(rail).getByRole("link", { name: "Contexte · Tout le monde" }),
      within(rail).getByRole("button", { name: "Replier Ventes" }),
      within(rail).getByRole("link", { name: "Contexte · Ventes" }),
      within(rail).getByRole("button", { name: "Replier Privé" }),
      within(rail).getByRole("link", { name: "Mes instructions" }),
      within(rail).getByRole("link", { name: "Connecteurs" }),
      within(rail).getByRole("button", { name: "Compte : Claire Morel. Ouvrir le menu" }),
    ]
    for (const [rang, element] of ordre.slice(0, -1).entries()) {
      expect(element.compareDocumentPosition(ordre[rang + 1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    expect(accueil).toHaveAttribute("href", "/")
    expect(accueil).toHaveAttribute("aria-current", "page")
    // L'infobulle dit où mène le bloc, au survol comme au clavier.
    fireEvent.focus(accueil)
    expect(screen.getByRole("tooltip")).toHaveTextContent("Accueil")
    expect(accueil).toHaveAttribute("aria-describedby", screen.getByRole("tooltip").id)
    // Chaque liste de l'arbre porte le nom de sa section, comme le navigateur d'arbre remplacé.
    expect(within(rail).getByRole("list", { name: "Ventes" })).toContainElement(within(rail).getByRole("link", { name: "Qualifier un prospect" }))
    expect(within(rail).getByRole("link", { name: "Connecteurs" })).toHaveAttribute("href", "/admin/connectors")
    expect(within(rail).queryByRole("link", { name: /^(Accueil|Agents|Procédures|Corbeille)$/ })).toBeNull()
    expect(within(rail).queryByRole("button", { name: /^(Agents|Couleur du thème|Entreprise : .*)$/ })).toBeNull()
    cleanup()

    expect(within(monter()).getByRole("link", { name: "Démo" })).not.toHaveAttribute("aria-current")
  })

  it("should keep a section folded by this browser", async () => {
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Replier Ventes" }))
    expect(within(rail).getByRole("button", { name: "Déplier Ventes" })).toHaveAttribute("aria-expanded", "false")
    expect(window.localStorage.getItem("oto-rail-plis")).toBe("ventes")
    cleanup()

    const relu = monter()
    await waitFor(() => expect(within(relu).getByRole("button", { name: "Déplier Ventes" })).toBeInTheDocument())
    expect(within(relu).queryByRole("link", { name: "Qualifier un prospect" })).toBeNull()
  })

  // portage-ecrans.md § 4 : chaque lecture en échec se dit, avec son message et « Réessayer ».
  it.each([
    ["the tree", { arbre: { error: "Votre session a expiré. Reconnectez-vous." } }, "Votre session a expiré. Reconnectez-vous."],
    ["the teams", { equipes: { error: "Cette adresse ne sert plus d'organisation. Rechargez la page." } }, "Cette adresse ne sert plus d'organisation. Rechargez la page."],
  ] as const)("should say the failed read of %s with its message, and re-read the page on « Réessayer »", (_lecture, panne, message) => {
    const rail = monter(panne)

    const alerte = within(rail).getByRole("alert")
    expect(alerte).toHaveTextContent("L'arbre n'a pas pu être chargé")
    expect(alerte).toHaveTextContent(message)
    expect(within(rail).queryByRole("link", { name: /^Contexte/ })).toBeNull()
    fireEvent.click(within(alerte).getByRole("button", { name: "Réessayer" }))
    expect(hote.rafraichir).toHaveBeenCalledTimes(1)
  })

  it("should say an empty tree in one sentence", () => {
    const rail = monter({ arbre: { data: { tree: [], truncated: false } } })

    expect(within(rail).getByText("L'arbre est vide : aucun nœud ne vous est encore partagé.")).toBeInTheDocument()
    expect(within(rail).queryByRole("alert")).toBeNull()
  })
})

describe("RailApplication menus (AC-a4)", () => {
  /** Le menu du compte ouvert : ses filets (« ── »), ses titres de groupe (entre crochets, sans l'initiale du logo qui les précède) et ses lignes, dans l'ordre. */
  function lignesDuCompte(rail: HTMLElement) {
    fireEvent.click(within(rail).getByRole("button", { name: "Compte : Claire Morel. Ouvrir le menu" }))
    return [...screen.getByRole("menu").querySelectorAll("[role='separator'], .oto-menu-group-label, [role^='menuitem']")].map((ligne) =>
      ligne.matches("[role='separator']") ? "──" : ligne.matches(".oto-menu-group-label") ? `[${ligne.lastChild?.textContent}]` : ligne.textContent,
    )
  }

  // #221 (D5) : le menu de l'entreprise est descendu au menu du compte, sous le nom de l'organisation ; « Connecteurs » n'y
  // est plus (une ligne du pied) ; la vue « Contexte » n'y est plus, même servie (la palette
  // la garde). Ni Marque, ni Drapeaux, ni Accès plateforme, même quand l'hôte en sert l'adresse ; Retours pour qui administre
  // quand l'hôte en sert l'adresse ; ni « Journal » ni « Statistiques » à part, même servis.
  it.each([
    [true, ["Organisation", "Équipes & accès", "Activité", "Retours"]],
    [false, ["Équipes & accès", "Activité"]],
  ])("should open the account menu on the person, then Vous, the organisation by administration right (%s) and Déconnexion, each entry navigating", (administre, organisation) => {
    const rail = monter({ administre, email: "claire@demo.test", adresses: { ...ADRESSES, contexte: "/context", marque: "/admin/brand", drapeaux: "/admin/flags", acces: "/admin/access" } })

    expect(lignesDuCompte(rail)).toEqual([
      "[Vous]",
      "Mes instructions",
      "Profil",
      "Brancher mon assistant IA",
      "Corbeille",
      // Un filet avant chaque groupe sauf le premier (décision de JB du 03/12/2026).
      "──",
      "[Démo]",
      ...organisation,
      "──",
      "Déconnexion",
    ])
    const tete = screen.getByRole("menu").querySelector(".oto-menu-head")
    expect(tete).toHaveTextContent("Claire Morel")
    expect(tete).toHaveTextContent("claire@demo.test")
    // Sans plafond de 420px (`overlay.css`) : le menu du compte, avec l'entrée Abonnement, défilait d'environ 20px.
    expect(screen.getByRole("menu")).toHaveClass("oto-menu-du-compte")

    const choisir = (nom: string) => {
      if (!screen.queryByRole("menu")) fireEvent.click(within(rail).getByRole("button", { name: "Compte : Claire Morel. Ouvrir le menu" }))
      fireEvent.click(menu().getByRole("menuitem", { name: nom }))
    }
    choisir("Mes instructions")
    expect(hote.naviguer).toHaveBeenLastCalledWith(`${ADRESSES.pages}private/claire/contexte`)
    for (const [nom, adresse] of [["Profil", "/profile"], ["Corbeille", "/trash"], ["Équipes & accès", "/teams"], ["Activité", "/journal"]] as const) {
      choisir(nom)
      expect(hote.naviguer).toHaveBeenLastCalledWith(adresse)
    }
    choisir("Déconnexion")
    expect(hote.deconnecter).toHaveBeenCalledTimes(1)
  })

  // La page des textes légaux de l'hôte : dans le dernier bloc du menu, avant Déconnexion, pour un membre comme pour qui
  // administre, et dans la palette sous « Aller à » ; sans son adresse (le test précédent), ni l'un ni l'autre.
  it("should offer « Conditions et mentions légales » before Déconnexion to a member, and in the palette, when the host gives its address", () => {
    const rail = monter({ administre: false, adresses: { ...ADRESSES, conditions: "/legal" } })

    expect(lignesDuCompte(rail).slice(-4)).toEqual(["Activité", "──", "Conditions et mentions légales", "Déconnexion"])
    fireEvent.click(menu().getByRole("menuitem", { name: "Conditions et mentions légales" }))
    expect(hote.naviguer).toHaveBeenLastCalledWith("/legal")

    fireEvent.click(within(rail).getByRole("button", { name: "Rechercher" }))
    const allerA = within(within(screen.getByRole("dialog", { name: "Palette de commandes" })).getByRole("group", { name: "Aller à" }))
    expect(allerA.getByRole("option", { name: "Conditions et mentions légales" })).toBeInTheDocument()
    cleanup()

    monter({ administre: false })
    fireEvent.click(screen.getByRole("button", { name: "Rechercher" }))
    expect(within(screen.getByRole("dialog", { name: "Palette de commandes" })).queryByRole("option", { name: "Conditions et mentions légales" })).toBeNull()
  })

  // E11-S10 (AC-e1, HN-E11S10-18) : sans l'adresse de la vue, aucune commande de la palette ; avec elle, la palette la
  // propose sous « Aller à ».
  it("should offer « Contexte » in the palette under « Aller à » only when the host gives its address", () => {
    let rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Rechercher" }))
    expect(within(within(screen.getByRole("dialog", { name: "Palette de commandes" })).getByRole("group", { name: "Aller à" })).queryByRole("option", { name: "Contexte" })).toBeNull()
    cleanup()

    rail = monter({ adresses: { ...ADRESSES, contexte: "/context" } })
    fireEvent.click(within(rail).getByRole("button", { name: "Rechercher" }))
    const allerA = within(within(screen.getByRole("dialog", { name: "Palette de commandes" })).getByRole("group", { name: "Aller à" }))
    fireEvent.click(allerA.getByRole("option", { name: "Contexte" }))
    expect(hote.naviguer).toHaveBeenCalledWith("/context")
  })

  it("should create a table in a team from the « + » of its section at once, untitled with its key column, then open it where the service put it and re-read the page (AC-b3)", async () => {
    // Un « Sans titre » de la corbeille tient l'adresse demandée : le service en choisit une autre, qui s'ouvre.
    const appels = simulerLAPI({ data: { path: "ventes/sans_titre_2" } })
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Créer dans Ventes" }))
    expect(menu().getByText("Dans Ventes")).toBeInTheDocument()
    fireEvent.click(menu().getByRole("menuitem", { name: "Un tableau" }))

    // Aucun dialogue : le nœud naît avec ses valeurs par défaut, sa page s'ouvre.
    expect(screen.queryByRole("dialog")).toBeNull()
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/ventes/sans_titre_2"))
    expect(hote.rafraichir).toHaveBeenCalledTimes(1)
    expect(appels).toEqual([{ url: "/api/platform/nodes", methode: "POST", corps: { path: "ventes/sans_titre", ...NEUF, summary: RESUMES.table, kind: "table", ...COLONNE_CLE } }])
  })

  // Le « ⋯ » d'une équipe (2026-10-15) : ses personnes, ouvertes sur place sur `GET teams/<slug>` ; sa suppression, pour qui administre.
  it("should open « Les personnes de » a team from the « ⋯ » of its section, read by GET teams/<slug>, and offer its deletion to an administrator only", async () => {
    const equipe = { id: "t-ventes", slug: "ventes", name: "Ventes", folder: "ventes", leadName: "Claire Morel", members: [{ userId: "u-claire", name: "Claire Morel", email: "claire@demo.test", role: "lead" }] }
    const appels = simulerLAPI({ data: { team: equipe, people: [{ id: "u-claire", name: "Claire Morel", email: "claire@demo.test" }], compose: true, admin: true } })
    const rail = monter()
    expect(within(rail).queryByRole("button", { name: "Actions sur l'équipe Tout le monde" })).toBeNull()
    fireEvent.click(within(rail).getByRole("button", { name: "Actions sur l'équipe Ventes" }))
    expect(itemsDuMenu()).toEqual(["Les personnes de Ventes", "Partages de l'équipe…", "Renommer l'équipe…", "Supprimer l'équipe…"])
    fireEvent.click(menu().getByRole("menuitem", { name: "Les personnes de Ventes" }))
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Les personnes de Ventes" })).toHaveTextContent("Claire Morel"))
    // Le dialogue lit ensuite le niveau de chaque membre sur les pages de l'équipe (1.4.12).
    expect(appels).toEqual([
      { url: "/api/platform/teams/ventes", methode: "GET", corps: undefined },
      { url: "/api/platform/rules?path=ventes", methode: "GET", corps: undefined },
    ])
    cleanup()
    const autre = monter({ administre: false })
    fireEvent.click(within(autre).getByRole("button", { name: "Actions sur l'équipe Ventes" }))
    // Sans les équipes de la personne, l'hôte ne dit pas qui est membre : les partages restent à qui administre.
    expect(itemsDuMenu()).toEqual(["Les personnes de Ventes"])
  })

  // Un geste fait ailleurs relit le rail : le panneau ouvert suit, et un panneau fermé ne lit plus rien.
  it("should read the people of the team again with the rail while its dialog is open, never once closed", async () => {
    const claire = { userId: "u-claire", name: "Claire Morel", email: "claire@demo.test", role: "lead" }
    const marc = { userId: "u-marc", name: "Marc Dupont", email: "marc@demo.test", role: "member" }
    const panneau = (members: (typeof claire)[]): Reponse => ({
      data: { team: { id: "t-ventes", slug: "ventes", name: "Ventes", folder: "ventes", leadName: "Claire Morel", members }, people: [], compose: true, admin: true },
    })
    const appels = simulerLAPI(panneau([claire]), { data: {} }, panneau([claire, marc]))
    fireEvent.click(within(monter()).getByRole("button", { name: "Actions sur l'équipe Ventes" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Les personnes de Ventes" }))
    const dialogue = () => screen.getByRole("dialog", { name: "Les personnes de Ventes" })
    const lectures = () => appels.filter((appel) => appel.url === "/api/platform/teams/ventes").length
    await waitFor(() => expect(dialogue()).toHaveTextContent("Claire Morel"))
    await waitFor(() => expect(appels).toHaveLength(2))
    expect(dialogue()).not.toHaveTextContent("Marc Dupont")

    act(() => relireLeRail())
    await waitFor(() => expect(dialogue()).toHaveTextContent("Marc Dupont"))
    expect(lectures()).toBe(2)

    fireEvent.click(within(dialogue()).getAllByRole("button", { name: "Fermer" })[0])
    expect(screen.queryByRole("dialog", { name: "Les personnes de Ventes" })).toBeNull()
    act(() => relireLeRail())
    expect(lectures()).toBe(2)
  })

  // Règle de la racine (28/10) : le « ⋯ » de Tout le monde, pour qui administre seulement, ouvre « Partager » sur la racine,
  // lu par `GET rules?path=guide&subjects`, sans son partage sur le web ; ouvrir à toute l'organisation pose la règle de la racine.
  it("should offer « Droits de Tout le monde… » to an administrator only, and open the sharing of the root without the web", async () => {
    const appels = simulerLAPI({ data: RACINE_LUE }, { data: RACINE_LUE }, { data: { path: "guide", access: "organisation", level: "write", changed: true } })
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Actions sur Tout le monde" }))
    expect(itemsDuMenu()).toEqual(["Droits de Tout le monde…"])
    fireEvent.click(menu().getByRole("menuitem", { name: "Droits de Tout le monde…" }))
    const droits = within(await screen.findByRole("dialog", { name: "Droits de Tout le monde" }))
    expect(await droits.findByText("Toute l'organisation Démo")).toBeInTheDocument()
    // La racine ne se publie pas : ni l'intitulé ni l'interrupteur de « Partager » d'un contenu (#219).
    expect(droits.queryByText("Publier sur le web")).toBeNull()
    expect(droits.queryByRole("switch")).toBeNull()
    choisirDansLaListe(droits.getByRole("combobox", { name: "Niveau de toute l'organisation" }), "Peut modifier")
    await waitFor(() => expect(hote.rafraichir).toHaveBeenCalledTimes(1))
    expect(appels.slice(0, 2).map((appel) => appel.url)).toEqual(["/api/platform/rules?path=guide&subjects", "/api/platform/rules?path=guide"])
    expect(appels[2]).toEqual({ url: "/api/platform/nodes/access", methode: "POST", corps: { path: "guide", access: "organisation", level: "write" } })
    cleanup()
    const membre = monter({ administre: false })
    expect(within(membre).queryByRole("button", { name: "Actions sur Tout le monde" })).toBeNull()
  })

  it("should read the rights of « Tout le monde » again on « Réessayer » and with the rail while its dialog is open, never once closed", async () => {
    const RELUE = { ...RACINE_LUE, subjects: { ...RACINE_LUE.subjects, organisation: "Démo Europe" } }
    const appels = simulerLAPI(REFUS, { data: RACINE_LUE }, { data: RACINE_LUE }, { data: RELUE })
    fireEvent.click(within(monter()).getByRole("button", { name: "Actions sur Tout le monde" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Droits de Tout le monde…" }))
    const droits = within(screen.getByRole("dialog", { name: "Droits de Tout le monde" }))
    const lectures = () => appels.filter((appel) => appel.url === "/api/platform/rules?path=guide&subjects").length
    fireEvent.click(await droits.findByRole("button", { name: "Réessayer" }))
    expect(await droits.findByText("Toute l'organisation Démo")).toBeInTheDocument()
    expect(droits.queryByRole("alert")).toBeNull()
    await waitFor(() => expect(appels).toHaveLength(3))

    act(() => relireLeRail())
    expect(await droits.findByText("Toute l'organisation Démo Europe")).toBeInTheDocument()
    expect(lectures()).toBe(3)

    fireEvent.click(droits.getAllByRole("button", { name: "Fermer" })[0])
    expect(screen.queryByRole("dialog", { name: "Droits de Tout le monde" })).toBeNull()
    act(() => relireLeRail())
    expect(lectures()).toBe(3)
  })

  // 1.4.13 : renommer une équipe depuis son « ⋯ » du rail, par le dialogue de l'écran Équipes ; le rail se relit et l'annonce.
  it("should rename a team from the « ⋯ » of its section, re-read the page and announce the new name", async () => {
    const equipe = { id: "t-ventes", slug: "ventes", name: "Ventes", leadName: null, members: [] }
    const appels = simulerLAPI({ data: { team: equipe, people: [], compose: true, admin: true } }, { data: { team: { id: "t-ventes", slug: "ventes", name: "Ventes Europe" } } })
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Actions sur l'équipe Ventes" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Renommer l'équipe…" }))
    const renommage = within(await screen.findByRole("dialog", { name: "Renommer Ventes" }))
    fireEvent.change(renommage.getByLabelText("Nom de l'équipe"), { target: { value: "Ventes Europe" } })
    fireEvent.click(renommage.getByRole("button", { name: "Enregistrer" }))

    await waitFor(() => expect(hote.rafraichir).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole("dialog", { name: "Renommer Ventes" })).toBeNull()
    expect(within(rail).getByText("L'équipe s'appelle maintenant Ventes Europe.")).toHaveAttribute("role", "status")
    expect(appels.filter((appel) => appel.methode !== "GET")).toEqual([{ url: "/api/platform/teams/t-ventes", methode: "PATCH", corps: { name: "Ventes Europe" } }])
  })

  // 1.4.13 : une page qui bloque la suppression mène à son adresse, bâtie sur le préfixe des pages que le rail reçoit.
  it("should link a page that blocks the deletion of a team to its address under the pages of the host", async () => {
    const equipe = { id: "t-ventes", slug: "ventes", name: "Ventes", leadName: null, members: [] }
    const recapitulatif = { team: { id: "t-ventes", slug: "ventes", name: "Ventes" }, blockedBy: { nodes: [{ path: "ventes/devis" }], accounts: [] }, members: [], rules: 0, trashed: 0 }
    const appels = simulerLAPI({ data: { team: equipe, people: [], compose: true, admin: true } }, { data: recapitulatif })
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Actions sur l'équipe Ventes" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Supprimer l'équipe…" }))
    const suppression = within(await screen.findByRole("dialog", { name: "Supprimer Ventes" }))
    expect(await suppression.findByRole("link", { name: "ventes/devis" })).toHaveAttribute("href", "/n/ventes/devis")
    expect(suppression.getByRole("button", { name: "Supprimer l'équipe" })).toBeDisabled()
    expect(appels.map((appel) => appel.url)).toEqual(["/api/platform/teams/ventes", "/api/platform/teams/ventes/deletion"])
  })

  it("should offer a page, a table and a procedure from the « + » of Privé as elsewhere, and create at the first free address: a visible one skipped, a taken one tried again (AC-34)", async () => {
    // `private/claire/sans_titre` est dans l'arbre : écartée d'avance ; `…_2` est prise (invisible, ou modifiée sans révision) : la suivante.
    const arbre = { data: { tree: [noeud("guide", "page", "Guide de Démo", [noeud("private", "page", "Espaces", [noeud("private/claire", "page", "Claire", [noeud("private/claire/contexte", "context", "Contexte"), noeud("private/claire/sans_titre", "page", "Sans titre")])])])], truncated: false } }
    const appels = simulerLAPI({ error: { code: "conflict", message: "Path private/claire/sans_titre_2 is not available." } }, { error: { code: "stale_revision", message: "stale revision" } }, { data: { path: "private/claire/sans_titre_4" } })
    const rail = monter({ arbre })
    fireEvent.click(within(rail).getByRole("button", { name: "Créer dans Privé" }))
    expect(itemsDuMenu()).toEqual(["Une page", "Un tableau", "Une procédure", "Importer un fichier…"])
    fireEvent.click(menu().getByRole("menuitem", { name: "Une page" }))

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/private/claire/sans_titre_4"))
    expect(appels.map((appel) => appel.corps)).toEqual([
      { path: "private/claire/sans_titre_2", ...NEUF, summary: RESUMES.page, kind: "page" },
      { path: "private/claire/sans_titre_3", ...NEUF, summary: RESUMES.page, kind: "page" },
      { path: "private/claire/sans_titre_4", ...NEUF, summary: RESUMES.page, kind: "page" },
    ])
  })

  it("should say a deadlock at creation, without taking it for a taken address nor trying the next one", async () => {
    const interblocage = { code: "conflict", message: "Another change ran at the same time. Nothing was saved: retry.", details: { reason: "deadlock" } } as const
    const appels = simulerLAPI({ error: interblocage })
    render(railA("/n/conseil/grille"))
    fireEvent.click(screen.getByRole("button", { name: "Créer dans Ventes" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Une page" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("Une autre modification a eu lieu au même moment. Rien n'a été enregistré : réessayez.")
    expect(appels.map((appel) => (appel.corps as { path: string }).path)).toEqual(["ventes/sans_titre"])
    expect(hote.naviguer).not.toHaveBeenCalled()
  })

  it("should show the created node in the rail at once, before the tree is re-read, then once when the re-read tree carries it (AC-c2)", async () => {
    simulerLAPI({ data: { path: "ventes/sans_titre" } })
    const { rerender } = render(railA("/n/conseil/grille"))
    const sansTitre = () => within(screen.getByRole("navigation", { hidden: true })).queryAllByRole("link", { name: "Sans titre" })
    fireEvent.click(screen.getByRole("button", { name: "Créer dans Ventes" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Une page" }))

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/ventes/sans_titre"))
    // La relecture demandée n'est pas encore là : l'arbre servi est celui d'avant.
    expect(sansTitre().map((lien) => lien.getAttribute("href"))).toEqual(["/n/ventes/sans_titre"])

    const relu = [
      noeud("guide", "page", "Guide de Démo", [
        ...ARBRE[0].children.filter((enfant) => enfant.path !== "ventes"),
        noeud("ventes", "page", "Ventes", [noeud("ventes/contexte", "context", "Contexte"), noeud("ventes/sans_titre", "page", "Sans titre")]),
      ]),
    ]
    rerender(railA("/n/ventes/sans_titre", { arbre: { data: { tree: relu, truncated: false } } }))
    expect(sansTitre().map((lien) => lien.getAttribute("href"))).toEqual(["/n/ventes/sans_titre"])
    expect(sansTitre()[0]).toHaveAttribute("aria-current", "page")
    expect(within(screen.getByRole("navigation", { hidden: true })).queryByRole("link", { name: "Qualifier un prospect" })).toBeNull()
  })

  // Jamais une procédure sous une procédure : ses sous-étapes sont des pages sous elle (1.4.11).
  it("should give a procedure its « + », to create a page or a table under it, never a procedure (AC-b1)", async () => {
    const appels = simulerLAPI({ data: { path: "ventes/qualifier/sans_titre" } })
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Ajouter dans Qualifier un prospect" }))
    expect(itemsDuMenu()).toEqual(["Une page", "Un tableau", "Importer un fichier…"])
    fireEvent.click(menu().getByRole("menuitem", { name: "Une page" }))

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/ventes/qualifier/sans_titre"))
    expect(appels).toEqual([{ url: "/api/platform/nodes", methode: "POST", corps: { path: "ventes/qualifier/sans_titre", ...NEUF, summary: RESUMES.page, kind: "page" } }])
  })

  // E10-S01 (AC-a5) : « Télécharger » (.md) s'ajoute, et c'est le seul geste du « ⋯ » d'un Contexte.
  it("should offer « Déplacer », « Dupliquer », « Télécharger » (.md) and « Supprimer » in the « ⋯ » of a content, no « Renommer », and only the download on a Contexte (AC-b8)", () => {
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Autres actions sur Contexte · Tout le monde" }))
    expect(itemsDuMenu()).toEqual(["Télécharger fichier texte (.md)"])
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    fireEvent.click(within(rail).getByRole("button", { name: "Autres actions sur Conseil" }))

    // Conseil a un sous-contenu : il peut s'afficher seul. Les favoris, cet hôte ne les sert pas.
    expect(itemsDuMenu()).toEqual(["N'afficher que ce dossier", "Déplacer", "Dupliquer", "Télécharger fichier texte (.md)", "Supprimer"])
  })
})

describe("RailApplication, files (E10-S01, AC-a3, AC-a5, AC-b1, AC-b6)", () => {
  it("should download a table as .csv from its « ⋯ », by GET tables/export, and say a refusal", async () => {
    const appels = simulerLAPI({ data: { filename: "grille.csv", content: "nom\r\n" } }, { error: { code: "not_found", message: "Unknown path." } })
    const creer = vi.fn(() => "blob:fichier")
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: creer, revokeObjectURL: vi.fn() }))
    const clic = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined)
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Autres actions sur Grille tarifaire" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Télécharger pour tableur (.csv)" }))
    await waitFor(() => expect(clic).toHaveBeenCalledTimes(1))
    expect(appels).toEqual([{ url: "/api/platform/tables/export?path=conseil%2Fgrille", methode: "GET", corps: undefined }])
    expect(creer).toHaveBeenCalledWith(expect.objectContaining({ type: "text/csv;charset=utf-8" }))

    fireEvent.click(within(rail).getByRole("button", { name: "Autres actions sur Contexte · Tout le monde" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Télécharger fichier texte (.md)" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("Ce contenu n'est plus visible.")
    expect(appels[1].url).toMatch(/^\/api\/platform\/nodes\/export\?path=/)
  })

  it("should open the import dialog from « Importer un fichier… » of a « + », and from a file dropped on a line", async () => {
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Ajouter dans Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Importer un fichier…" }))
    expect(screen.getByRole("dialog", { name: "Importer un fichier" })).toBeInTheDocument()
    // Le dialogue se charge à son ouverture : son attente porte le même titre.
    fireEvent.click(await screen.findByRole("button", { name: "Annuler" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    const ligne = within(rail).getByRole("link", { name: "Conseil" })
    const fichier = new File(["a;b\n1;2"], "notes.txt")
    const transfert = { types: ["Files"], files: [fichier], dropEffect: "none" }
    expect(fireEvent.dragOver(ligne, { dataTransfer: transfert })).toBe(false)
    fireEvent.drop(ligne, { dataTransfer: transfert })
    expect(screen.getByRole("dialog", { name: "Importer un fichier" })).toBeInTheDocument()
  })
})

describe("RailApplication keyboard (AC-x3)", () => {
  it("should open a menu with ↓, name its highlighted line, choose with Entrée, and give the focus back to its trigger after a choice as on Échap", () => {
    const rail = monter()
    const compte = within(rail).getByRole("button", { name: "Compte : Claire Morel. Ouvrir le menu" })
    fireEvent.keyDown(compte, { key: "ArrowDown" })
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    expect(compte).toHaveFocus()
    expect(screen.queryByRole("menu")).toBeNull()

    fireEvent.keyDown(compte, { key: "ArrowDown" })
    const ouvert = screen.getByRole("menu")
    expect(ouvert).toHaveFocus()
    fireEvent.keyDown(ouvert, { key: "ArrowDown" })
    expect(ouvert).toHaveAttribute("aria-activedescendant", within(ouvert).getByRole("menuitem", { name: "Mes instructions" }).id)
    fireEvent.keyDown(ouvert, { key: "Enter" })
    expect(hote.naviguer).toHaveBeenCalledWith(`${ADRESSES.pages}private/claire/contexte`)
    // Le menu part avec le focus : il revient au déclencheur, jamais sur la page.
    expect(compte).toHaveFocus()
  })

  it("should create from the keyboard, say a refusal in the rail by the table of messages, and keep the focus on its « + » (AC-b3)", async () => {
    const appels = simulerLAPI(REFUS)
    const rail = monter()
    const plus = within(rail).getByRole("button", { name: "Ajouter dans Conseil" })
    choisirAuClavier(plus)

    // H04 : jamais le texte anglais du service ; aucune page ouverte, rien de relu.
    expect(await within(rail).findByRole("alert")).toHaveTextContent("Vous n'avez pas le droit de faire cela.")
    expect(appels).toEqual([{ url: "/api/platform/nodes", methode: "POST", corps: { path: "conseil/sans_titre", ...NEUF, summary: RESUMES.page, kind: "page" } }])
    expect(plus).toHaveFocus()
    expect(hote.naviguer).not.toHaveBeenCalled()
    expect(hote.rafraichir).not.toHaveBeenCalled()
  })

  it("should take the closed drawer out of the tab order under 768 px, where it is off screen", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }))

    const tiroir = monter()

    expect(tiroir).toHaveAttribute("aria-hidden", "true")
    // `inert` retire ses liens et ses boutons de la tabulation : le navigateur l'applique, jsdom ne le simule pas.
    expect(tiroir).toHaveAttribute("inert")
  })

  // Fiche D90 B (M39) : le design system n'affiche « Menu » que sous 768 px (contrôle visuel à 375 px).
  it("should open the drawer from « Menu » under 768 px, let Échap close a menu of the drawer first, then the drawer, giving the focus back to « Menu », and close it on navigation", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    const tiroir = monter()
    const bouton = screen.getByRole("button", { name: "Menu" })
    expect(bouton).toHaveAttribute("aria-controls", tiroir.id)

    fireEvent.click(bouton)
    expect(bouton).toHaveAttribute("aria-expanded", "true")
    expect(tiroir).toHaveAttribute("data-open")
    expect(tiroir).not.toHaveAttribute("inert")

    const compte = within(tiroir).getByRole("button", { name: "Compte : Claire Morel. Ouvrir le menu" })
    fireEvent.keyDown(compte, { key: "ArrowDown" })
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    expect(screen.queryByRole("menu")).toBeNull()
    expect(tiroir).toHaveAttribute("data-open")

    fireEvent.keyDown(compte, { key: "Escape" })
    expect(tiroir).not.toHaveAttribute("data-open")
    expect(tiroir).toHaveAttribute("inert")
    expect(bouton).toHaveAttribute("aria-expanded", "false")
    expect(bouton).toHaveFocus()
    cleanup()

    // Une ligne du rail choisie : l'hôte donne la nouvelle adresse, le tiroir se referme sur la page.
    const { rerender } = render(railA("/n/conseil/grille"))
    fireEvent.click(screen.getByRole("button", { name: "Menu" }))
    expect(screen.getByRole("navigation")).toHaveAttribute("data-open")
    rerender(railA("/n/ventes/qualifier"))
    expect(screen.getByRole("navigation", { hidden: true })).not.toHaveAttribute("data-open")
  })
})

describe("RailApplication tree (AC-a5, AC-a6)", () => {
  it("should put a procedure in the tree at its node address, draw every line with the host's link, and mark the current one inside its opened branch", () => {
    const rail = monter()

    expect(within(rail).getByRole("link", { name: "Qualifier un prospect" })).toHaveAttribute("href", "/n/ventes/qualifier")
    expect(rail.querySelector('a[href="/procedures"]')).toBeNull()
    const lignes = within(rail).getAllByRole("link")
    expect(lignes.every((ligne) => ligne.getAttribute("data-lien") === "hote")).toBe(true)
    expect(within(rail).getByRole("link", { name: "Grille tarifaire" })).toHaveAttribute("aria-current", "page")
    expect(within(rail).getByRole("button", { name: "Replier Conseil" })).toHaveAttribute("aria-expanded", "true")
    expect(within(rail).getByRole("link", { name: "Conseil" })).not.toHaveAttribute("aria-current")
  })
})

/** Glisse une ligne sur une autre, comme la souris : départ, survol, dépôt ; rend `false` si le survol n'est pas accepté. */
function glisserSur(source: HTMLElement, cible: HTMLElement): boolean {
  const dataTransfer = { clearData: vi.fn(), setData: vi.fn(), effectAllowed: "", dropEffect: "" }
  fireEvent.dragStart(source, { dataTransfer })
  // `fireEvent` rend `false` quand le gestionnaire a annulé l'évènement : le survol est accepté.
  const accepte = !fireEvent.dragOver(cible, { dataTransfer })
  if (accepte) fireEvent.drop(cible, { dataTransfer })
  fireEvent.dragEnd(source, { dataTransfer })
  return accepte
}

describe("RailApplication, moving from the rail (E05-S10, AC-b7)", () => {
  const lien = (rail: HTMLElement, nom: string) => within(rail).getByRole("link", { name: nom })

  it("should drop a line on another one, read what the move changes first, confirm who gains, loses or changes access, then move it with its sub-contents and open it (b2)", async () => {
    const qui = impact({ lost: [membre("Ada", 1, 0), membre("Léo", 1, 0)], changed: [membre("Claire", 1, 3)], totals: { gained: 0, lost: 5, changed: 1 } })
    const appels = simulerLAPI(qui, { data: { path: "private/claire/notes/grille", moves: [] } })
    const rail = monter()
    expect(lien(rail, "Grille tarifaire")).toHaveAttribute("draggable", "true")
    expect(glisserSur(lien(rail, "Grille tarifaire"), lien(rail, "Notes"))).toBe(true)

    // Ce qui change se dit avant l'envoi, sur l'aperçu du service, avec les mots de « Partager ».
    const dialogue = within(await screen.findByRole("dialog", { name: "Déplacer « Grille tarifaire » ?" }))
    expect(dialogue.queryByText(/^Il quitte/)).toBeNull()
    expect(dialogue.getByText("Perdent l'accès : Ada, Léo et 3 autres.")).toBeInTheDocument()
    expect(dialogue.getByText("Leur accès change : Claire (Peut lire → Accès complet - Responsable).")).toBeInTheDocument()
    expect(appels).toEqual([{ url: "/api/platform/nodes/impact?path=conseil%2Fgrille&new_path=private%2Fclaire%2Fnotes%2Fgrille", methode: "GET", corps: undefined }])
    fireEvent.click(dialogue.getByRole("button", { name: "Déplacer" }))

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/private/claire/notes/grille"))
    expect(appels[1]).toEqual({ url: "/api/platform/nodes/move", methode: "POST", corps: { path: "conseil/grille", new_path: "private/claire/notes/grille" } })
    expect(hote.rafraichir).toHaveBeenCalledTimes(1)
  })

  // E05-S12 (AC-26, fiche D110 a) : le dépôt sur la ligne d'un Contexte range sous lui, plus à la racine de son espace.
  it("should move without a question when the preview changes nothing, the Contexte line taking it under the Contexte, and keep it visible and selected under its line", async () => {
    const appels = simulerLAPI(impact({ changes: false }), { data: { path: "contexte/grille", moves: [] } })
    const { rerender } = render(railA("/n/conseil/grille"))
    const rail = () => screen.getByRole("navigation", { hidden: true })
    expect(glisserSur(lien(rail(), "Grille tarifaire"), lien(rail(), "Contexte · Tout le monde"))).toBe(true)

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/contexte/grille"))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(appels.map((appel) => appel.url)).toEqual(["/api/platform/nodes/impact?path=conseil%2Fgrille&new_path=contexte%2Fgrille", "/api/platform/nodes/move"])
    expect(appels[1].corps).toEqual({ path: "conseil/grille", new_path: "contexte/grille" })

    // La relecture de l'hôte, à la nouvelle adresse : la ligne déplacée est sous le Contexte, déplié, sélectionnée.
    const sousLeContexte = (un: TreeNode) => (un.path === "contexte" ? { ...un, children: [noeud("contexte/grille", "table", "Grille tarifaire")] } : un)
    const deplace = [noeud("guide", "page", "Guide de Démo", ARBRE[0].children.map((un) => (un.path === "conseil" ? { ...un, children: [] } : sousLeContexte(un))))]
    rerender(railA("/n/contexte/grille", { arbre: { data: { tree: deplace, truncated: false } } }))
    expect(lien(rail(), "Grille tarifaire")).toHaveAttribute("aria-current", "page")
    expect(within(rail()).getByRole("button", { name: "Replier Contexte · Tout le monde" })).toHaveAttribute("aria-expanded", "true")
  })

  it("should refuse a drop on the line itself, under it, or on its own parent, and never drag a Contexte", () => {
    const appels = simulerLAPI()
    const rail = monter()
    expect(glisserSur(lien(rail, "Conseil"), lien(rail, "Grille tarifaire"))).toBe(false)
    expect(glisserSur(lien(rail, "Conseil"), lien(rail, "Conseil"))).toBe(false)
    expect(glisserSur(lien(rail, "Grille tarifaire"), lien(rail, "Conseil"))).toBe(false)
    expect(lien(rail, "Contexte · Ventes")).not.toHaveAttribute("draggable", "true")
    expect(glisserSur(lien(rail, "Contexte · Ventes"), lien(rail, "Notes"))).toBe(false)
    expect(appels).toEqual([])
  })

  it("should say a refusal of the preview or of the move in the rail, move nothing and send nothing more on « Annuler » of the confirmation", async () => {
    const appels = simulerLAPI(impact({ lost: [membre("Ada", 1, 0)], totals: { gained: 0, lost: 1, changed: 0 } }), impact({ changes: false }), REFUS, {
      error: { code: "not_found", message: "Cannot move conseil/grille to private/claire/notes/grille: private/claire/notes does not exist." },
    })
    const rail = monter()
    glisserSur(lien(rail, "Grille tarifaire"), lien(rail, "Notes"))
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Déplacer « Grille tarifaire » ?" })).getByRole("button", { name: "Annuler" }))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(appels).toHaveLength(1)

    glisserSur(lien(rail, "Grille tarifaire"), lien(rail, "Contexte · Tout le monde"))
    expect(await within(rail).findByRole("alert")).toHaveTextContent("Ce déplacement vous est refusé : il faut la gestion de la page et l'écriture sous le nouveau parent.")
    expect(hote.naviguer).not.toHaveBeenCalled()

    // L'aperçu refusé : la destination n'est plus visible, rien ne part, le rail se relit.
    glisserSur(lien(rail, "Grille tarifaire"), lien(rail, "Notes"))
    await waitFor(() => expect(within(rail).getByRole("alert")).toHaveTextContent("Ce contenu ou sa destination n'est plus visible."))
    expect(appels.map((appel) => appel.url.split("?")[0])).toEqual(["/api/platform/nodes/impact", "/api/platform/nodes/impact", "/api/platform/nodes/move", "/api/platform/nodes/impact"])
    expect(hote.rafraichir).toHaveBeenCalledTimes(1)
  })

  it("should offer « Déplacer » in the « ⋯ » of a line, towards the choice of the header's « Déplacer », confirmed on the preview", async () => {
    const appels = simulerLAPI(impact({ gained: [membre("Bob", 0, 2)], totals: { gained: 1, lost: 0, changed: 0 } }), { data: { path: "ventes/conseil", moves: [] } })
    const rail = monter()
    choisirAuClavier(within(rail).getByRole("button", { name: "Autres actions sur Conseil" }), 1)

    const choix = within(screen.getByRole("dialog", { name: "Déplacer « Conseil »" }))
    choisirDansLaListe(choix.getByRole("combobox", { name: "Nouveau parent" }), "Ventes (ventes)")
    expect(choix.getByText("Nouveau chemin : ventes/conseil")).toBeInTheDocument()
    expect(choix.getByText("Sa sous-page suit.")).toBeInTheDocument()
    fireEvent.click(choix.getByRole("button", { name: "Déplacer ici" }))

    const confirmation = within(await screen.findByRole("dialog", { name: "Déplacer « Conseil » ?" }))
    expect(confirmation.queryByText(/^Il quitte/)).toBeNull()
    expect(confirmation.getByText("Gagnent l'accès : Bob (Peut modifier).")).toBeInTheDocument()
    expect(confirmation.getByText("Son sous-contenu le suit.")).toBeInTheDocument()
    fireEvent.click(confirmation.getByRole("button", { name: "Déplacer" }))
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/ventes/conseil"))
    expect(appels[1]).toEqual({ url: "/api/platform/nodes/move", methode: "POST", corps: { path: "conseil", new_path: "ventes/conseil" } })
  })

  // Décidé par JB le 17/12/2026 : vers le dossier d'une équipe, l'aperçu propose de passer dans son espace, toujours demandé.
  it("should ask « Passer dans Ventes ? » when the preview proposes it, sending the pass, keeping it private, or nothing", async () => {
    const prive = { space: "private", owner: "Claire Morel (personal)" } as const
    const pass = { space: "team", name: "Ventes", viewers: 3, gained: 3, heirs: 2, blocked: null } as const
    const proposee = impact({ changes: false, before: prive, after: prive, pass })
    const appels = simulerLAPI(proposee, { data: { path: "ventes/conseil", moves: [] } }, proposee, { data: { path: "ventes/conseil", moves: [] } }, proposee)
    const rail = monter()
    const deplacer = () => {
      choisirAuClavier(within(rail).getByRole("button", { name: "Autres actions sur Conseil" }), 1)
      const choix = within(screen.getByRole("dialog", { name: "Déplacer « Conseil »" }))
      choisirDansLaListe(choix.getByRole("combobox", { name: "Nouveau parent" }), "Ventes (ventes)")
      fireEvent.click(choix.getByRole("button", { name: "Déplacer ici" }))
    }

    deplacer()
    const question = within(await screen.findByRole("dialog", { name: "Passer dans Ventes ?" }))
    expect(question.getByText("3 personnes la verront ; ses 2 sous-pages à vous la suivent.")).toBeInTheDocument()
    expect(question.getAllByRole("button").map((bouton) => bouton.textContent).slice(-3)).toEqual(["Annuler", "Laisser privée", "Passer dans Ventes"])
    // À la largeur d'un `Dialog` (520 px) : dans les 400 px de `sm`, ces trois boutons débordaient et « Annuler » était rogné.
    expect(screen.getByRole("dialog", { name: "Passer dans Ventes ?" })).toHaveAttribute("data-size", "md")
    fireEvent.click(question.getByRole("button", { name: "Passer dans Ventes" }))
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledTimes(1))
    expect(appels[1]).toEqual({ url: "/api/platform/nodes/move", methode: "POST", corps: { path: "conseil", new_path: "ventes/conseil", space: "destination" } })

    deplacer()
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Passer dans Ventes ?" })).getByRole("button", { name: "Laisser privée" }))
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledTimes(2))
    expect(appels[3]).toEqual({ url: "/api/platform/nodes/move", methode: "POST", corps: { path: "conseil", new_path: "ventes/conseil" } })

    deplacer()
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Passer dans Ventes ?" })).getByRole("button", { name: "Annuler" }))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(appels).toHaveLength(5)
  })

  it("should not offer the pass a sub-page blocks, keeping the choice to leave it private", async () => {
    const prive = { space: "private", owner: "Claire Morel (personal)" } as const
    simulerLAPI(impact({ changes: false, before: prive, after: prive, pass: { space: "all", name: "Démo", viewers: 9, gained: 9, heirs: 0, blocked: "heirs" } }))
    const rail = monter()
    glisserSur(lien(rail, "Grille tarifaire"), lien(rail, "Notes"))
    const question = within(await screen.findByRole("dialog", { name: "Passer dans Tout le monde ?" }))
    expect(question.getByText("Elle ne peut pas y passer : une de ses sous-pages du même espace ne vous est pas gérée. Demandez à qui la gère.")).toBeInTheDocument()
    expect(question.getByRole("button", { name: "Passer dans Tout le monde" })).toBeDisabled()
    expect(question.getByRole("button", { name: "Laisser privée" })).toBeEnabled()
  })

  it("should not offer the pass of another person's private page, keeping the choice to leave it private", async () => {
    const prive = { space: "private", owner: "Léa Martin (personal)" } as const
    simulerLAPI(impact({ changes: false, before: prive, after: prive, pass: { space: "all", name: "Démo", viewers: 9, gained: 9, heirs: 0, blocked: "owner" } }))
    const rail = monter()
    glisserSur(lien(rail, "Grille tarifaire"), lien(rail, "Notes"))
    const question = within(await screen.findByRole("dialog", { name: "Passer dans Tout le monde ?" }))
    expect(question.getByText("Elle ne peut pas y passer : elle est dans le Privé d'une autre personne, et seule cette personne en change l'espace.")).toBeInTheDocument()
    expect(question.getByRole("button", { name: "Passer dans Tout le monde" })).toBeDisabled()
    expect(question.getByRole("button", { name: "Laisser privée" })).toBeEnabled()
  })

  it("should say that nobody gains nor loses access, the space and owner kept", async () => {
    simulerLAPI(impact({}), { data: { path: "private/claire/notes/grille", moves: [] } })
    const rail = monter()
    glisserSur(lien(rail, "Grille tarifaire"), lien(rail, "Notes"))

    const dialogue = within(await screen.findByRole("dialog", { name: "Déplacer « Grille tarifaire » ?" }))
    expect(dialogue.getByText("Personne ne gagne ni ne perd l'accès : il garde son espace et son propriétaire.")).toBeInTheDocument()
  })
})

// L'arbre d'un rangement : trois frères dans Tout le monde (Offres, Conseil et ses deux sous-pages, Tarifs), dans
// l'ordre servi, qui n'est pas celui des chemins.
const ORDRE: TreeNode[] = [
  noeud("guide", "page", "Guide de Démo", [
    noeud("contexte", "context", "Contexte de l'organisation"),
    noeud("offres", "page", "Offres"),
    noeud("conseil", "page", "Conseil", [noeud("conseil/grille", "table", "Grille tarifaire"), noeud("conseil/devis", "page", "Devis")]),
    noeud("tarifs", "page", "Tarifs"),
  ]),
]

/** Un survol à cette hauteur d'une ligne de 20 px (0 en haut) : le quart haut range avant, le quart bas après. */
function survoler(evenement: "dragOver" | "drop", cible: HTMLElement, hauteur: number): boolean {
  vi.spyOn(cible, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, top: 0, left: 0, bottom: 20, right: 200, width: 200, height: 20, toJSON: () => ({}) })
  const survol = createEvent[evenement](cible, { dataTransfer: { clearData: vi.fn(), setData: vi.fn(), effectAllowed: "", dropEffect: "" } })
  // jsdom n'a pas de `DragEvent` : l'évènement créé n'a pas de `clientY`, posé ici comme le navigateur le pose.
  Object.defineProperty(survol, "clientY", { value: hauteur })
  return fireEvent(cible, survol)
}

/** Glisse une ligne entre deux autres, à cette hauteur de la ligne visée ; rend `false` si le survol n'est pas accepté. */
function glisserA(source: HTMLElement, cible: HTMLElement, hauteur: number): boolean {
  fireEvent.dragStart(source, { dataTransfer: { clearData: vi.fn(), setData: vi.fn(), effectAllowed: "", dropEffect: "" } })
  const accepte = !survoler("dragOver", cible, hauteur)
  if (accepte) survoler("drop", cible, hauteur)
  fireEvent.dragEnd(source)
  return accepte
}

describe("RailApplication, ordering siblings (E05-S10, b2, AC-b9)", () => {
  const rangees = (chemin: string) => railA(chemin, { arbre: { data: { tree: ORDRE, truncated: false } } })
  const lien = (nom: string) => within(screen.getByRole("navigation", { hidden: true })).getByRole("link", { name: nom })

  it("should show where a line would fall between two others, then put it there among its siblings for everyone, without a question", async () => {
    const appels = simulerLAPI({ data: { path: "tarifs", after: null } })
    render(rangees("/"))
    const transfert = { clearData: vi.fn(), setData: vi.fn(), effectAllowed: "", dropEffect: "" }
    fireEvent.dragStart(lien("Tarifs"), { dataTransfer: transfert })
    // RET-011 : l'adresse que le navigateur joint au lien glissé est retirée, seul le type du rail voyage.
    expect(transfert.clearData.mock.invocationCallOrder[0]).toBeLessThan(transfert.setData.mock.invocationCallOrder[0])
    expect(transfert.setData.mock.calls.map(([type]) => type)).toEqual(["application/x-oto-chemin"])
    expect(survoler("dragOver", lien("Offres"), 2)).toBe(false)
    expect(lien("Offres")).toHaveAttribute("data-rang", "avant")
    expect(lien("Offres")).not.toHaveAttribute("data-depot")
    survoler("drop", lien("Offres"), 2)

    await waitFor(() => expect(hote.rafraichir).toHaveBeenCalledTimes(1))
    expect(appels).toEqual([{ url: "/api/platform/nodes/position", methode: "POST", corps: { path: "tarifs", after: null } }])
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(hote.naviguer).not.toHaveBeenCalled()
    expect(screen.getByText("« Tarifs » a changé de place.")).toHaveAttribute("role", "status")
  })

  it("should put a line after a sibling from the bottom quarter, and refuse a drop that leaves it in place", async () => {
    const appels = simulerLAPI({ data: {} })
    render(rangees("/"))
    expect(glisserA(lien("Conseil"), lien("Offres"), 18)).toBe(false)
    expect(glisserA(lien("Conseil"), lien("Tarifs"), 2)).toBe(false)
    expect(glisserA(lien("Offres"), lien("Conseil"), 18)).toBe(true)

    await waitFor(() => expect(appels).toHaveLength(1))
    expect(appels[0].corps).toEqual({ path: "offres", after: "conseil" })
  })

  it("should drop into an unfolded branch from its bottom quarter, its children following it on screen", () => {
    simulerLAPI()
    render(rangees("/n/conseil/devis"))
    fireEvent.dragStart(lien("Tarifs"), { dataTransfer: { clearData: vi.fn(), setData: vi.fn(), effectAllowed: "", dropEffect: "" } })
    expect(survoler("dragOver", lien("Conseil"), 18)).toBe(false)
    expect(lien("Conseil")).toHaveAttribute("data-depot")
    expect(lien("Conseil")).not.toHaveAttribute("data-rang")
  })

  it("should move a line dropped between the lines of another parent first, on the preview, then put it at that place and open it", async () => {
    // `devis` est pris à la racine (fiche D125) : le service pose le nœud au premier chemin libre, que le rail range et ouvre.
    const appels = simulerLAPI(impact({ changes: false }), { data: { path: "devis_2", moves: [] } }, { data: {} })
    render(rangees("/n/conseil/devis"))
    expect(glisserA(lien("Devis"), lien("Tarifs"), 2)).toBe(true)

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/devis_2"))
    expect(appels.map((appel) => [appel.url.split("?")[0], appel.corps])).toEqual([
      ["/api/platform/nodes/impact", undefined],
      ["/api/platform/nodes/move", { path: "conseil/devis", new_path: "devis" }],
      ["/api/platform/nodes/position", { path: "devis_2", after: "conseil" }],
    ])
  })

  it("should say « Rangement… » while a step is sent, then keep the focus on the « ⋯ » of the line moved once the tree is re-read", async () => {
    let repondre = () => {}
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            repondre = () => resolve(new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } }))
          }),
      ),
    )
    const { rerender } = render(rangees("/"))
    choisirAuClavier(screen.getByRole("button", { name: "Autres actions sur Offres" }), 1)
    expect(await screen.findByText("Rangement…")).toHaveAttribute("role", "status")
    repondre()
    await waitFor(() => expect(hote.rafraichir).toHaveBeenCalledTimes(1))

    // Le navigateur ôte le focus d'une ligne que React déplace dans la liste (jsdom le garde) : ôté ici avant la relecture.
    const [racine] = ORDRE
    const [contexte, offres, conseil, tarifs] = racine.children
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Autres actions sur Offres" }))
    ;(document.activeElement as HTMLElement).blur()
    rerender(railA("/", { arbre: { data: { tree: [{ ...racine, children: [contexte, conseil, offres, tarifs] }], truncated: false } } }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Autres actions sur Offres" })))
  })

  it("should offer « Monter » and « Descendre » in the « ⋯ » when a sibling is on that side, and say a refusal", async () => {
    const appels = simulerLAPI({ data: {} }, { error: { code: "forbidden", message: "Only a manager of tarifs can order it." } })
    render(rangees("/"))
    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Offres" }))
    expect(itemsDuMenu()).toEqual(["Déplacer", "Descendre", "Dupliquer", "Télécharger fichier texte (.md)", "Supprimer"])
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })

    choisirAuClavier(screen.getByRole("button", { name: "Autres actions sur Conseil" }), 2)
    await waitFor(() => expect(appels).toHaveLength(1))
    expect(appels[0].corps).toEqual({ path: "conseil", after: null })

    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Tarifs" }))
    expect(itemsDuMenu()).toEqual(["Déplacer", "Monter", "Dupliquer", "Télécharger fichier texte (.md)", "Supprimer"])
    fireEvent.click(menu().getByRole("menuitem", { name: "Monter" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("Ranger ce contenu vous est refusé : il faut pouvoir écrire dans son dossier.")
    expect(appels[1].corps).toEqual({ path: "tarifs", after: "offres" })
  })
})

describe("RailApplication, duplicating and deleting (E05-S10, b2, AC-b10, AC-b11)", () => {
  const lien = (nom: string) => within(screen.getByRole("navigation", { hidden: true })).getByRole("link", { name: nom })

  it("should duplicate a content through the duplicate service, then open the copy, selected in the rail", async () => {
    const appels = simulerLAPI({ data: { path: "conseil_copie", from: "conseil", count: 2 } })
    const { rerender } = render(railA("/n/conseil/grille"))
    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Dupliquer" }))

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/conseil_copie"))
    expect(hote.rafraichir).toHaveBeenCalledTimes(1)
    expect(appels).toEqual([{ url: "/api/platform/nodes/duplicate", methode: "POST", corps: { path: "conseil" } }])
    const avecLaCopie = [noeud("guide", "page", "Guide de Démo", [...ARBRE[0].children, noeud("conseil_copie", "page", "Conseil (copie)")])]
    rerender(railA("/n/conseil_copie", { arbre: { data: { tree: avecLaCopie, truncated: false } } }))
    expect(lien("Conseil (copie)")).toHaveAttribute("aria-current", "page")
  })

  it("should say how many sources of the copy the person does not read, until the next gesture, and nothing without one", async () => {
    simulerLAPI({ data: { path: "conseil_copie", from: "conseil", count: 1, sources_hidden: 2 } }, { data: { path: "conseil_copie_2", from: "conseil", count: 1 } })
    render(railA("/"))
    const dupliquer = () => {
      fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Conseil" }))
      fireEvent.click(menu().getByRole("menuitem", { name: "Dupliquer" }))
    }
    dupliquer()
    const phrase = await screen.findByText("La copie reprend 2 sources que vous ne lisez pas.")
    // Dans la région de statut déjà montée, visible et annoncée une fois.
    expect(phrase.closest('[role="status"]')).toHaveClass("sticky")
    dupliquer()
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/conseil_copie_2"))
    expect(screen.queryByText(/La copie reprend/)).toBeNull()
  })

  it("should still say it once the copy is open, when the rail is a drawer that the navigation closes, and give the focus to « Menu » when it is dismissed", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    simulerLAPI({ data: { path: "conseil_copie", from: "conseil", count: 1, sources_hidden: 2 } })
    const { rerender } = render(railA("/n/conseil"))
    fireEvent.click(screen.getByRole("button", { name: "Menu" }))
    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Dupliquer" }))
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/conseil_copie"))
    rerender(railA("/n/conseil_copie"))
    expect(screen.getByRole("navigation", { hidden: true })).toHaveAttribute("inert")
    const phrase = screen.getByText("La copie reprend 2 sources que vous ne lisez pas.")
    expect(phrase.closest("[inert], [aria-hidden]")).toBeNull()
    expect(phrase.closest('[role="status"]')).not.toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Fermer" }))
    expect(screen.queryByText(/La copie reprend/)).toBeNull()
    expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus()
  })

  it("should show one message at a time: a later import replaces the one of the copy", async () => {
    // jsdom ne lit pas un `Blob` en octets, comme dans le test du dialogue d'import.
    Blob.prototype.arrayBuffer ??= function arrayBuffer(this: Blob) {
      return new Promise<ArrayBuffer>((resolve) => {
        const lecteur = new FileReader()
        lecteur.onload = () => resolve(lecteur.result as ArrayBuffer)
        lecteur.readAsArrayBuffer(this)
      })
    }
    simulerLAPI({ data: { path: "conseil_copie", from: "conseil", count: 1, sources_hidden: 2 } }, { data: { path: "conseil/note", sources_left: 2 } })
    const { rerender } = render(railA("/n/conseil"))
    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Dupliquer" }))
    await screen.findByText("La copie reprend 2 sources que vous ne lisez pas.")

    fireEvent.click(screen.getByRole("button", { name: "Ajouter dans Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Importer un fichier…" }))
    fireEvent.change(await screen.findByLabelText(new RegExp(LIBELLES_DE_LA_COQUE.IMPORT.zone)), { target: { files: [new File(["# Note\n\nCorps."], "note.md")] } })
    fireEvent.click(await screen.findByRole("button", { name: LIBELLES_DE_LA_COQUE.IMPORT.importer }))
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/conseil/note"))
    rerender(railA("/n/conseil/note"))

    expect(screen.getByRole("note")).toHaveTextContent("2 sources du fichier non reprises")
    expect(screen.queryByText(/La copie reprend/)).toBeNull()
  })

  it("should say a refused duplication in the rail and open nothing", async () => {
    simulerLAPI(REFUS)
    render(railA("/"))
    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Dupliquer" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("Dupliquer ce contenu vous est refusé : il faut le lire et pouvoir écrire sous son parent.")
    expect(hote.naviguer).not.toHaveBeenCalled()
  })

  it("should ask before deleting, saying how many sub-contents go with it and who loses access, send nothing on « Annuler », then put it in the bin, open its parent and focus the line before it", async () => {
    const appels = simulerLAPI(SANS_PARTAGE, partage({ teams: [{ name: "Support", level: "read" }, { name: "Ventes", level: "write" }], people: 2, org: false }), { data: { path: "conseil", count: 2 } })
    const envois = () => appels.filter((appel) => appel.methode === "POST")
    render(railA("/n/conseil/grille"))
    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Supprimer" }))
    const question = within(await screen.findByRole("dialog", { name: "Supprimer « Conseil » ?" }))
    expect(question.getByText("Son sous-contenu part avec lui.")).toBeInTheDocument()
    // Personne d'autre ne le lit : la question d'avant, sans phrase de plus.
    expect(question.queryByText(/plus accès/)).toBeNull()
    fireEvent.click(question.getByRole("button", { name: "Annuler" }))
    expect(appels).toEqual([{ url: "/api/platform/trash/impact?path=conseil", methode: "GET", corps: undefined }])

    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Supprimer" }))
    const partagee = within(await screen.findByRole("dialog", { name: "Supprimer « Conseil » ?" }))
    expect(partagee.getByText("Support, Ventes et 2 personnes n'y auront plus accès.")).toBeInTheDocument()
    fireEvent.click(partagee.getByRole("button", { name: "Supprimer" }))

    // La page ouverte (sa grille) partie avec lui : le parent s'ouvre, la racine menant au Contexte.
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/guide"))
    expect(envois()).toEqual([{ url: "/api/platform/trash", methode: "POST", corps: { path: "conseil" } }])
    expect(hote.rafraichir).toHaveBeenCalledTimes(1)
    expect(screen.getByText("« Conseil » est à la corbeille.")).toHaveAttribute("role", "status")
    await waitFor(() => expect(lien("Contexte · Tout le monde")).toHaveFocus())
  })

  // Le chemin vers la corbeille, depuis le menu du compte (E05-S11, AC-e22) : `RailApplication menus`.
  it("should say a refused deletion in the rail and open nothing", async () => {
    // La lecture du partage refusée : la question d'avant, la suppression reste décidée par le service.
    simulerLAPI(REFUS, { error: { code: "conflict", message: "A content was put under conseil meanwhile." } })
    render(railA("/trash"))
    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Supprimer" }))
    const question = within(await screen.findByRole("dialog", { name: "Supprimer « Conseil » ?" }))
    expect(question.queryByText(/plus accès/)).toBeNull()
    fireEvent.click(question.getByRole("button", { name: "Supprimer" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("Un contenu vient d'être rangé dessous : rien n'est parti. Réessayez.")
    expect(hote.naviguer).not.toHaveBeenCalled()
  })
})

describe("RailApplication, unfolding on click (E05-S10, AC-b2)", () => {
  it("should open and unfold a node with sub-nodes on a click on its name, keep what was unfolded, and unfold the ancestors of a page opened elsewhere", () => {
    const { rerender } = render(railA("/"))
    const rail = () => screen.getByRole("navigation", { hidden: true })
    expect(within(rail()).getByRole("button", { name: "Déplier Conseil" })).toHaveAttribute("aria-expanded", "false")
    expect(within(rail()).queryByRole("link", { name: "Grille tarifaire" })).toBeNull()

    const conseil = within(rail()).getByRole("link", { name: "Conseil" })
    // jsdom ne navigue pas : l'ancre du test n'a pas à le tenter, c'est l'hôte qui navigue.
    conseil.addEventListener("click", (evenement) => evenement.preventDefault())
    fireEvent.click(conseil)
    expect(within(rail()).getByRole("button", { name: "Replier Conseil" })).toHaveAttribute("aria-expanded", "true")
    expect(within(rail()).getByRole("link", { name: "Grille tarifaire" })).toBeInTheDocument()
    // L'hôte navigue, puis rend la nouvelle adresse : la branche reste ouverte.
    rerender(railA("/n/conseil"))
    expect(within(rail()).getByRole("button", { name: "Replier Conseil" })).toHaveAttribute("aria-expanded", "true")

    // Le chevron garde son geste.
    fireEvent.click(within(rail()).getByRole("button", { name: "Replier Conseil" }))
    expect(within(rail()).getByRole("button", { name: "Déplier Conseil" })).toHaveAttribute("aria-expanded", "false")
    // Une page ouverte d'ailleurs (le fil, la palette) : ses ancêtres se déplient.
    rerender(railA("/n/conseil/grille"))
    expect(within(rail()).getByRole("button", { name: "Replier Conseil" })).toHaveAttribute("aria-expanded", "true")
    expect(within(rail()).getByRole("link", { name: "Grille tarifaire" })).toHaveAttribute("aria-current", "page")
  })
})

// E05-S12, lot D (fiche D110 a) : un Contexte reçoit des contenus comme une page. L'arbre : le Contexte de Tout le
// monde porte une page et une procédure, dans l'ordre servi ; Conseil est à côté.
const SOUS_CONTEXTE: TreeNode[] = [
  noeud("guide", "page", "Guide de Démo", [
    noeud("contexte", "context", "Contexte de l'organisation", [noeud("contexte/tarifs", "page", "Tarifs"), noeud("contexte/relance", "procedure", "Relancer les devis")]),
    noeud("conseil", "page", "Conseil"),
  ]),
]

describe("RailApplication, contents under a Contexte (E05-S12, AC-25 to AC-27)", () => {
  const rail = () => screen.getByRole("navigation", { hidden: true })
  const lien = (nom: string) => within(rail()).getByRole("link", { name: nom })
  const sousContexte = (chemin: string) => railA(chemin, { arbre: { data: { tree: SOUS_CONTEXTE, truncated: false } } })

  it.each([
    ["Contexte · Tout le monde", "contexte/sans_titre"],
    ["Contexte · Ventes", "ventes/contexte/sans_titre"],
    ["Mes instructions", "private/claire/contexte/sans_titre"],
  ])("should create a page, a table or a procedure under the Contexte from the « + » of « %s », open it and show it under that line (AC-25)", async (ligne, chemin) => {
    const appels = simulerLAPI({ data: { path: chemin } })
    const { rerender } = render(railA("/n/conseil/grille"))
    fireEvent.click(within(rail()).getByRole("button", { name: `Ajouter dans ${ligne}` }))
    expect(menu().getByText(`Dans ${ligne}`)).toBeInTheDocument()
    expect(itemsDuMenu()).toEqual(["Une page", "Un tableau", "Une procédure", "Importer un fichier…"])
    fireEvent.click(menu().getByRole("menuitem", { name: "Une procédure" }))

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith(`/n/${chemin}`))
    expect(appels).toEqual([{ url: "/api/platform/nodes", methode: "POST", corps: { path: chemin, ...NEUF, summary: RESUMES.procedure, kind: "procedure" } }])
    // L'hôte ouvre la page créée, pas encore relue : sa ligne est sous celle du Contexte, dépliée.
    rerender(railA(`/n/${chemin}`))
    const pli = within(rail()).getByRole("button", { name: `Replier ${ligne}` })
    expect(document.getElementById(pli.getAttribute("aria-controls") ?? "")).toContainElement(lien("Sans titre"))
    expect(lien("Sans titre")).toHaveAttribute("aria-current", "page")
  })

  it("should ask on the preview before putting a line dropped on a Contexte under it, the whole line receiving it, and refuse a line already under it (AC-26)", async () => {
    const appels = simulerLAPI(impact({ gained: [membre("Bob", 0, 1)], totals: { gained: 1, lost: 0, changed: 0 } }), { data: { path: "ventes/contexte/notes", moves: [] } })
    render(railA("/n/conseil/grille"))
    // Le haut de la ligne d'un Contexte reçoit dedans : rien ne se range avant lui, il reste en tête.
    fireEvent.dragStart(lien("Notes"), { dataTransfer: { clearData: vi.fn(), setData: vi.fn(), effectAllowed: "", dropEffect: "" } })
    expect(survoler("dragOver", lien("Contexte · Ventes"), 2)).toBe(false)
    expect(lien("Contexte · Ventes")).toHaveAttribute("data-depot")
    expect(lien("Contexte · Ventes")).not.toHaveAttribute("data-rang")
    survoler("drop", lien("Contexte · Ventes"), 2)

    const dialogue = within(await screen.findByRole("dialog", { name: "Déplacer « Notes » ?" }))
    expect(dialogue.queryByText(/^Il quitte/)).toBeNull()
    expect(appels[0].url).toBe("/api/platform/nodes/impact?path=private%2Fclaire%2Fnotes&new_path=ventes%2Fcontexte%2Fnotes")
    fireEvent.click(dialogue.getByRole("button", { name: "Déplacer" }))
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/ventes/contexte/notes"))
    expect(appels[1]).toEqual({ url: "/api/platform/nodes/move", methode: "POST", corps: { path: "private/claire/notes", new_path: "ventes/contexte/notes" } })
    cleanup()

    simulerLAPI()
    render(sousContexte("/n/contexte/tarifs"))
    expect(glisserSur(lien("Tarifs"), lien("Contexte · Tout le monde"))).toBe(false)
  })

  it("should put a line dropped on the bottom quarter of a Contexte just after it, first of its section, and refuse a line already first there", async () => {
    const appels = simulerLAPI(impact({ changes: false }), { data: { path: "ventes/notes", moves: [] } }, { data: {} })
    render(railA("/n/conseil/grille"))
    expect(glisserA(lien("Qualifier un prospect"), lien("Contexte · Ventes"), 18)).toBe(false)
    fireEvent.dragStart(lien("Notes"), { dataTransfer: { clearData: vi.fn(), setData: vi.fn(), effectAllowed: "", dropEffect: "" } })
    expect(survoler("dragOver", lien("Contexte · Ventes"), 18)).toBe(false)
    expect(lien("Contexte · Ventes")).toHaveAttribute("data-rang", "apres")
    expect(lien("Contexte · Ventes")).not.toHaveAttribute("data-depot")
    survoler("drop", lien("Contexte · Ventes"), 18)

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/ventes/notes"))
    expect(appels.map((appel) => [appel.url.split("?")[0], appel.corps])).toEqual([
      ["/api/platform/nodes/impact", undefined],
      ["/api/platform/nodes/move", { path: "private/claire/notes", new_path: "ventes/notes" }],
      ["/api/platform/nodes/position", { path: "ventes/notes", after: null }],
    ])
  })

  it("should show the children of a Contexte under its line, unfolded when the open screen is under it, foldable like a page's (AC-27)", () => {
    render(sousContexte("/n/contexte/relance"))
    const pli = within(rail()).getByRole("button", { name: "Replier Contexte · Tout le monde" })
    expect(pli).toHaveAttribute("aria-expanded", "true")
    const enfants = document.getElementById(pli.getAttribute("aria-controls") ?? "")
    expect(enfants).toContainElement(lien("Tarifs"))
    expect(enfants).toContainElement(lien("Relancer les devis"))
    expect(enfants).not.toContainElement(lien("Conseil"))

    fireEvent.click(pli)
    expect(within(rail()).getByRole("button", { name: "Déplier Contexte · Tout le monde" })).toHaveAttribute("aria-expanded", "false")
    expect(within(rail()).queryByRole("link", { name: "Tarifs" })).toBeNull()
  })

  it("should order the children of a Contexte from the « ⋯ », « Monter » off for the first one, and move a line under a Contexte from « Déplacer » (AC-27)", async () => {
    const appels = simulerLAPI({ data: {} }, impact({ changes: false }), { data: { path: "contexte/conseil", moves: [] } })
    render(sousContexte("/n/contexte/relance"))
    fireEvent.click(within(rail()).getByRole("button", { name: "Autres actions sur Tarifs" }))
    expect(itemsDuMenu()).toEqual(["Déplacer", "Descendre", "Dupliquer", "Télécharger fichier texte (.md)", "Supprimer"])
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })

    choisirAuClavier(within(rail()).getByRole("button", { name: "Autres actions sur Relancer les devis" }), 1)
    await waitFor(() => expect(appels).toHaveLength(1))
    expect(appels[0]).toEqual({ url: "/api/platform/nodes/position", methode: "POST", corps: { path: "contexte/relance", after: null } })

    choisirAuClavier(within(rail()).getByRole("button", { name: "Autres actions sur Conseil" }), 0)
    const choix = within(screen.getByRole("dialog", { name: "Déplacer « Conseil »" }))
    choisirDansLaListe(choix.getByRole("combobox", { name: "Nouveau parent" }), "Contexte (contexte)")
    expect(choix.getByText("Nouveau chemin : contexte/conseil")).toBeInTheDocument()
    fireEvent.click(choix.getByRole("button", { name: "Déplacer ici" }))
    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/n/contexte/conseil"))
    expect(appels[2]).toEqual({ url: "/api/platform/nodes/move", methode: "POST", corps: { path: "conseil", new_path: "contexte/conseil" } })
  })

  it("should give the focus back to the Contexte line once its first child is in the bin (AC-27)", async () => {
    simulerLAPI(SANS_PARTAGE, { data: { path: "contexte/tarifs", count: 0 } })
    render(sousContexte("/n/contexte/relance"))
    fireEvent.click(within(rail()).getByRole("button", { name: "Autres actions sur Tarifs" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Supprimer" }))
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Supprimer « Tarifs » ?" })).getByRole("button", { name: "Supprimer" }))

    await waitFor(() => expect(lien("Contexte · Tout le monde")).toHaveFocus())
    expect(hote.naviguer).not.toHaveBeenCalled()
  })
})

describe("RailApplication search (AC-a7)", () => {
  it("should open the palette from Rechercher and ⌘K, find a title, then content through the package search, and open the node chosen", async () => {
    // L'extrait tel que la recherche le rend : les mots trouvés entre `**`, parfois long.
    const trouve = { path: "ventes/qualifier", kind: "procedure", title: "Qualifier un prospect", snippet: "Appliquer la **grille** tarifaire à chaque prospect avant le premier rendez-vous" }
    const appels = simulerLAPI({ data: { matches: [trouve], more: 0 } })
    const rail = monter()
    fireEvent.click(within(rail).getByRole("button", { name: "Rechercher" }))
    const palette = within(screen.getByRole("dialog", { name: "Palette de commandes" }))
    fireEvent.click(palette.getByRole("option", { name: "Accueil" }))
    expect(hote.naviguer).toHaveBeenCalledWith("/")
    await waitFor(() => expect(paletteOuverte()).toBe(false))

    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    const rouverte = within(screen.getByRole("dialog", { name: "Palette de commandes" }))
    fireEvent.change(rouverte.getByRole("combobox"), { target: { value: "grille" } })
    expect(within(rouverte.getByRole("group", { name: "Tableaux" })).getByRole("option", { name: "Grille tarifaire" })).toBeInTheDocument()

    const dansLeContenu = await rouverte.findByRole("group", { name: "Dans le contenu" })
    expect(appels).toEqual([{ url: "/api/platform/search?q=grille", methode: "GET", corps: undefined }])
    // Le titre reste lisible : l'extrait, sans marques, est coupé court en fin de ligne.
    expect(within(dansLeContenu).getByText("Appliquer la grille tarifaire à chaque prospect…")).toBeInTheDocument()
    fireEvent.click(within(dansLeContenu).getByRole("option", { name: /Qualifier un prospect/ }))
    expect(hote.naviguer).toHaveBeenLastCalledWith("/n/ventes/qualifier")
  })

  it("should say that no content found holds the word, never that other pages contain it", async () => {
    simulerLAPI({ data: { matches: [{ path: "ventes/brevets", kind: "page", title: "Brevets", snippet: "Déposer une **invention**" }], more: 2, absent: ["subvention"] } })
    monter()
    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    const palette = within(screen.getByRole("dialog", { name: "Palette de commandes" }))
    fireEvent.change(palette.getByRole("combobox"), { target: { value: "subvention" } })
    expect(await palette.findByRole("option", { name: /Brevets/ })).toBeInTheDocument()
    expect(palette.getByRole("status")).toHaveTextContent(/^Aucun de ces contenus ne contient « subvention » : voici les plus proches\.$/)
  })
})

describe("RailApplication, the tree kept up to date (E11-S20)", () => {
  const rail = () => screen.getByRole("navigation", { hidden: true })
  const lien = (nom: string) => within(rail()).queryByRole("link", { name: nom })
  const titre = (tree: TreeNode[], chemin: string, nouveau: string): TreeNode[] =>
    tree.map((lu) => ({ ...lu, title: lu.path === chemin ? nouveau : lu.title, children: titre(lu.children, chemin, nouveau) }))
  // « Conseil » renommé par un assistant, dans un autre onglet.
  const RELU = titre(ARBRE, "conseil", "Conseil et devis")
  const NON_ACTUALISE = "L'arbre n'a pas pu être actualisé."
  let horloge: { maintenant: number; restaurer: () => void } | null = null

  /** L'heure du rail, avancée à la main (le délai de 5 s d'AC-4), et l'onglet visible ou caché. */
  function arreterLHorloge(visible: { etat: DocumentVisibilityState }) {
    const now = vi.spyOn(Date, "now").mockImplementation(() => horloge?.maintenant ?? 0)
    const visibilite = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible.etat)
    horloge = {
      maintenant: 1_000_000,
      restaurer: () => {
        now.mockRestore()
        visibilite.mockRestore()
      },
    }
    return horloge
  }

  afterEach(() => {
    horloge?.restaurer()
    horloge = null
  })

  it("should re-read its tree when the address changes and show it in place, the tree shown meanwhile, a folded section staying folded (AC-3)", async () => {
    simulerLAPI()
    relectures.reponses.push(arbreRelu(RELU))
    const { rerender } = render(railA("/n/conseil/grille"))
    fireEvent.click(within(rail()).getByRole("button", { name: "Replier Ventes" }))
    expect(relectures.nombre).toBe(0)

    rerender(railA("/n/conseil"))
    expect(lien("Conseil")).toBeInTheDocument()
    await waitFor(() => expect(lien("Conseil et devis")).toHaveAttribute("aria-current", "page"))
    expect(relectures.nombre).toBe(1)
    expect(within(rail()).getByRole("button", { name: "Déplier Ventes" })).toHaveAttribute("aria-expanded", "false")
  })

  it("should re-read its tree when the tab is visible again or the window takes the focus, 5 s at least after the last read (AC-4)", async () => {
    simulerLAPI()
    relectures.reponses.push(arbreRelu(RELU))
    const onglet: { etat: DocumentVisibilityState } = { etat: "hidden" }
    const temps = arreterLHorloge(onglet)
    render(railA("/n/conseil/grille"))

    // Moins de 5 s après le montage, ou l'onglet caché : rien ne part.
    temps.maintenant += 4_999
    onglet.etat = "visible"
    fireEvent(document, new Event("visibilitychange"))
    fireEvent.focus(window)
    temps.maintenant += 1
    onglet.etat = "hidden"
    fireEvent(document, new Event("visibilitychange"))
    expect(relectures.nombre).toBe(0)

    onglet.etat = "visible"
    fireEvent(document, new Event("visibilitychange"))
    await waitFor(() => expect(lien("Conseil et devis")).toBeInTheDocument())
    // La fenêtre reprend le focus avec l'onglet : moins de 5 s après la relecture, rien ne part.
    fireEvent.focus(window)
    expect(relectures.nombre).toBe(1)
    temps.maintenant += 5_000
    fireEvent.focus(window)
    await waitFor(() => expect(relectures.nombre).toBe(2))
  })

  it("should re-read its tree after a gesture, with the page (AC-5)", async () => {
    const appels = simulerLAPI({ data: { path: "conseil_copie", from: "conseil", count: 2 } })
    relectures.reponses.push(arbreRelu([{ ...ARBRE[0], children: [...ARBRE[0].children, noeud("conseil_copie", "page", "Conseil (copie)")] }]))
    render(railA("/n/conseil/grille"))
    fireEvent.click(screen.getByRole("button", { name: "Autres actions sur Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Dupliquer" }))

    await waitFor(() => expect(lien("Conseil (copie)")).toBeInTheDocument())
    expect(hote.rafraichir).toHaveBeenCalledTimes(1)
    expect(relectures.nombre).toBe(1)
    expect(appels).toEqual([{ url: "/api/platform/nodes/duplicate", methode: "POST", corps: { path: "conseil" } }])
  })

  it("should keep the tree shown when a re-read fails, without an alert, say it quietly after three failures in a row, and drop it on success (AC-6)", async () => {
    simulerLAPI()
    // Une réponse sans arbre compte comme un échec, comme une panne.
    relectures.reponses.push(PANNE, { data: {} })
    const { rerender } = render(railA("/n/conseil/grille"))
    rerender(railA("/n/conseil"))
    await waitFor(() => expect(relectures.nombre).toBe(1))
    rerender(railA("/n/conseil/grille"))
    await waitFor(() => expect(relectures.nombre).toBe(2))
    expect(lien("Conseil")).toBeInTheDocument()
    expect(within(rail()).queryByText(NON_ACTUALISE)).toBeNull()

    rerender(railA("/n/conseil"))
    // Dit par une région de statut montée vide : annoncé sans alerte (`accessibility-patterns.md § Régions dynamiques`).
    expect(await within(rail()).findByText(NON_ACTUALISE)).toHaveAttribute("role", "status")
    expect(lien("Conseil")).toBeInTheDocument()
    expect(within(rail()).queryByRole("alert")).toBeNull()

    relectures.reponses.push(arbreRelu(RELU))
    rerender(railA("/n/conseil/grille"))
    await waitFor(() => expect(lien("Conseil et devis")).toBeInTheDocument())
    expect(within(rail()).queryByText(NON_ACTUALISE)).toBeNull()
  })

  it("should send one re-read at a time, and a single one after it whatever was asked meanwhile (AC-7)", async () => {
    const enAttente: ((reponse: Response) => void)[] = []
    const lire = vi.fn(() => new Promise<Response>((resolve) => enAttente.push(resolve)))
    vi.stubGlobal("fetch", lire)
    const { rerender } = render(railA("/n/conseil/grille"))
    rerender(railA("/n/conseil"))
    rerender(railA("/n/guide"))
    rerender(railA("/n/contexte"))
    expect(lire).toHaveBeenCalledTimes(1)

    enAttente[0](repondre(PANNE))
    await waitFor(() => expect(lire).toHaveBeenCalledTimes(2))
    enAttente[1](repondre(arbreRelu(RELU)))
    await waitFor(() => expect(lien("Conseil et devis")).toBeInTheDocument())
    expect(lire).toHaveBeenCalledTimes(2)
  })

  it("should take a tree served again by the layout in place of the one re-read (AC-8)", async () => {
    simulerLAPI()
    relectures.reponses.push(arbreRelu(RELU))
    const { rerender } = render(railA("/n/conseil/grille"))
    rerender(railA("/n/conseil"))
    await waitFor(() => expect(lien("Conseil et devis")).toBeInTheDocument())

    rerender(railA("/n/conseil", { arbre: { data: { tree: titre(ARBRE, "conseil", "Conseil 2027"), truncated: false } } }))
    expect(lien("Conseil 2027")).toBeInTheDocument()
    expect(lien("Conseil et devis")).toBeNull()
  })
})

describe("SectionsDuRail in the sidebar of an ERP (AC-a8)", () => {
  it("should show a single coque, the ERP's, navigate by the ERP's link and create through the package API", async () => {
    const appels = simulerLAPI({ data: { path: "conseil/sans_titre" } })
    render(
      <aside aria-label="Barre de l'ERP">
        <nav aria-label="Menu de l'ERP">
          <a href="/erp/clients">Clients</a>
        </nav>
        <CoquilleOto>
          <ContexteDeRafraichissement.Provider value={hote.rafraichir}>
            <ContexteDeLHote.Provider value={{ Lien: LienDeLHote, chemin: "/erp/plateforme/n/contexte", naviguer: hote.naviguer }}>
              <SectionsDuRail arbre={ARBRE} equipes={EQUIPES} handle="claire" prefixe="/erp/plateforme/n/" />
            </ContexteDeLHote.Provider>
          </ContexteDeRafraichissement.Provider>
        </CoquilleOto>
      </aside>,
    )

    expect(screen.getAllByRole("navigation").map((nav) => nav.getAttribute("aria-label"))).toEqual(["Menu de l'ERP"])
    expect(document.querySelector(".oto-desk, .oto-rail")).toBeNull()
    const contexte = screen.getByRole("link", { name: "Contexte · Tout le monde" })
    expect(contexte).toHaveAttribute("href", "/erp/plateforme/n/contexte")
    expect(contexte).toHaveAttribute("data-lien", "hote")
    expect(contexte).toHaveAttribute("aria-current", "page")

    fireEvent.click(screen.getByRole("button", { name: "Ajouter dans Conseil" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Une page" }))

    await waitFor(() => expect(hote.naviguer).toHaveBeenCalledWith("/erp/plateforme/n/conseil/sans_titre"))
    expect(appels[0]).toMatchObject({ url: "/api/platform/nodes", methode: "POST", corps: { path: "conseil/sans_titre", kind: "page" } })
    // E11-S20 : l'arbre de l'ERP est le sien ; seul `RailApplication` relit le sien.
    expect(relectures.nombre).toBe(0)
  })
})

// E05-S13, lot B (retours du soir de JB) : le titre d'une section du rail qui la plie (AC-12).
describe("RailSection, folded by its title (AC-12)", () => {
  const AJOUTS = [{ label: "Page", onSelect: vi.fn() }]

  it("should fold and unfold by its title, one button carrying the chevron and the title, the « + » apart", () => {
    const plier = vi.fn()
    const { rerender } = render(<RailSection label="Ventes" expanded onToggle={plier} controls="arbre-ventes" addItems={AJOUTS} />)

    const pli = screen.getByRole("button", { name: "Replier Ventes" })
    // Un seul contrôle : le titre visible est dans le bouton, atteint au clavier comme tout bouton natif.
    expect(pli.tagName).toBe("BUTTON")
    expect(pli).toHaveTextContent("Ventes")
    expect(pli).not.toHaveAttribute("tabindex")
    expect(pli).toHaveAttribute("aria-expanded", "true")
    expect(pli).toHaveAttribute("aria-controls", "arbre-ventes")
    // Le « + » reste un bouton à part, hors du pli.
    const plus = screen.getByRole("button", { name: "Créer dans Ventes" })
    expect(pli).not.toContainElement(plus)
    expect(screen.getAllByRole("button")).toHaveLength(2)

    fireEvent.click(within(pli).getByText("Ventes"))
    expect(plier).toHaveBeenCalledWith(false)

    rerender(<RailSection label="Ventes" expanded={false} onToggle={plier} controls="arbre-ventes" addItems={AJOUTS} />)
    const replie = screen.getByRole("button", { name: "Déplier Ventes" })
    expect(replie).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(replie)
    expect(plier).toHaveBeenLastCalledWith(true)
  })

  it("should keep the link of a title that opens a page, the chevron alone folding", () => {
    const plier = vi.fn()
    render(<RailSection label="Ventes" to="/n/ventes" expanded onToggle={plier} controls="arbre-ventes" />)

    expect(screen.getByRole("link", { name: "Ventes" })).toHaveAttribute("href", "/n/ventes")
    const pli = screen.getByRole("button", { name: "Replier Ventes" })
    expect(pli).not.toHaveTextContent("Ventes")
    fireEvent.click(pli)
    expect(plier).toHaveBeenCalledWith(false)
  })
})

// E05-S11 (lot e) : la coque sans tiret cadratin (AC-18 : les tables de libellés de `ui/coque/`, et le rail
// rendu), la procédure au glyphe `Play` partout où la table nature → glyphe sert (AC-35 : rail, palette,
// création, navigateur d'arbre ; « Contenus liés », l'accueil et le fil lisent la table du rail, `GLYPHES`).
// E11-S05 (AC-h2) : le tableau au glyphe `Table`, aux mêmes endroits. Le sélecteur d'organisation du menu de
// l'entreprise. Un arbre à lui, où Ventes porte une procédure et un tableau.
describe("the coque (E05-S11, lot e ; E11-S05)", () => {
  const ARBRE_DE_LA_COQUE: TreeNode[] = [
    noeud("guide", "page", "Guide de Démo", [
      noeud("contexte", "context", "Contexte de l'organisation"),
      noeud("private", "page", "Espaces personnels", [noeud("private/claire", "page", "Claire", [noeud("private/claire/contexte", "context", "Contexte")])]),
      noeud("ventes", "page", "Ventes", [
        noeud("ventes/contexte", "context", "Contexte"),
        noeud("ventes/qualifier", "procedure", "Qualifier un prospect"),
        noeud("ventes/suivi", "table", "Suivi des prospects"),
      ]),
    ]),
  ]

  const PROPS_DE_LA_COQUE: RailApplicationProps = {
    entreprise: { nom: "Démo", logo: null },
    arbre: { data: { tree: ARBRE_DE_LA_COQUE, truncated: false } },
    equipes: { data: [{ slug: "ventes", name: "Ventes" }] },
    handle: "claire",
    compte: "Claire Morel",
    administre: true,
    adresses: { pages: "/n/", accueil: "/", journal: "/journal", equipes: "/teams", usage: "/admin/usage", organisation: "/admin/organization", connecteurs: "/admin/connectors", corbeille: "/trash", profil: "/profile" },
  }

  function Lien({ href, children, ...reste }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children?: ReactNode }) {
    return (
      <a href={href} {...reste}>
        {children}
      </a>
    )
  }

  function monterLeRail(props: Partial<RailApplicationProps> = {}) {
    render(
      <CoquilleOto pleinePage>
        <ContexteDeRafraichissement.Provider value={vi.fn()}>
          <ContexteDeLHote.Provider value={{ Lien, chemin: "/n/ventes/qualifier", naviguer: vi.fn(), deconnecter: vi.fn() }}>
            <RailApplication {...PROPS_DE_LA_COQUE} {...props} />
          </ContexteDeLHote.Provider>
        </ContexteDeRafraichissement.Provider>
      </CoquilleOto>,
    )
    return screen.getByRole("navigation", { hidden: true })
  }

  /** Tous les textes d'une table de libellés : chaînes, objets imbriqués, et fonctions appelées sur des valeurs d'exemple. */
  function textesDe(valeur: unknown): string[] {
    if (typeof valeur === "string") return [valeur]
    if (typeof valeur === "function") return textesDe(valeur("Exemple", 2))
    if (valeur !== null && typeof valeur === "object") return Object.values(valeur).flatMap(textesDe)
    return []
  }

  /** Le tracé du glyphe dans un élément : celui de son premier `<path>`. */
  const traceDans = (element: Element) => element.querySelector("svg path")?.getAttribute("d")

  let TRACE_DU_PLAY: string | null | undefined
  let TRACE_DE_TABLE: string | null | undefined

  beforeAll(() => {
    const { container, unmount } = render(<Play />)
    TRACE_DU_PLAY = traceDans(container)
    unmount()
    const table = render(<Table />)
    TRACE_DE_TABLE = traceDans(table.container)
    table.unmount()
  })

  describe("the coque without an em dash (E05-S11, AC-18)", () => {
    it("should carry no « — » in any label table of the coque, nor in the text and names of the rendered rail", () => {
      const textes = Object.values(LIBELLES_DE_LA_COQUE).flatMap(textesDe)
      expect(textes.length).toBeGreaterThan(40)
      expect(textes.filter((texte) => texte.includes("—"))).toEqual([])

      const rail = monterLeRail()
      expect(within(rail).getByRole("link", { name: "Contexte · Ventes" })).toBeInTheDocument()
      expect(rail.textContent).not.toContain("—")
      const noms = [...rail.querySelectorAll("[aria-label]")].map((element) => element.getAttribute("aria-label") ?? "")
      expect(noms.filter((nom) => nom.includes("—"))).toEqual([])
    })
  })

  describe("the glyphs of a procedure and a table (E05-S11, AC-35 ; E11-S05, AC-h2)", () => {
    it("should draw a procedure with Play and a table with Table in the rail, the palette, the creation menu and the tree browser", () => {
      const natures = [
        { nature: "procedure", trace: TRACE_DU_PLAY, titre: "Qualifier un prospect", chemin: "ventes/qualifier", creation: "Une procédure", groupe: "Procédures", navigateur: "procedure" },
        { nature: "table", trace: TRACE_DE_TABLE, titre: "Suivi des prospects", chemin: "ventes/suivi", creation: "Un tableau", groupe: "Tableaux", navigateur: "tableau" },
      ] as const
      const verdicts: Record<string, Record<string, boolean>> = {}
      for (const { nature, trace, titre, chemin, creation, groupe, navigateur } of natures) {
        const rail = monterLeRail()
        const dansLeRail = traceDans(within(rail).getByRole("link", { name: titre }))
        fireEvent.click(within(rail).getByRole("button", { name: "Créer dans Ventes" }))
        const dansLaCreation = traceDans(within(screen.getByRole("menu")).getByRole("menuitem", { name: creation }))
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
        fireEvent.click(within(rail).getByRole("button", { name: "Rechercher" }))
        const dansLaPalette = traceDans(within(screen.getByRole("group", { name: groupe })).getByRole("option", { name: titre }))
        cleanup()
        render(<NavigateurDArbre resultat={{ data: [{ chemin, titre, nature: navigateur }] }} hrefDuNoeud={(n) => `/n/${n.chemin}`} Lien={Lien} />)
        const dansLeNavigateur = traceDans(screen.getByRole("link", { name: titre }))
        cleanup()
        verdicts[nature] = { drawn: Boolean(trace), rail: dansLeRail === trace, creation: dansLaCreation === trace, palette: dansLaPalette === trace, navigateur: dansLeNavigateur === trace }
      }
      const partout = { drawn: true, rail: true, creation: true, palette: true, navigateur: true }
      expect(verdicts).toEqual({ procedure: partout, table: partout })
    })
  })

  describe("« Changer d'espace », right of the organisation (several organisations per person)", () => {
    const ORGANISATIONS = [
      { id: "org-a", name: "Atelier", host: "atelier.oto.test", current: false },
      { id: "org-d", name: "Démo", host: "demo.oto.test", current: true },
      { id: "org-s", name: "Sans adresse", host: null, current: false },
    ]
    const lignes = () => [...screen.getByRole("menu").querySelectorAll("[role^='menuitem']")].map((item) => item.textContent)

    it("should list the reachable organisations of the person, the current one checked, and leave for the address of the chosen one", () => {
      const assign = vi.fn()
      vi.stubGlobal("location", { ...window.location, protocol: "https:", assign })
      const rail = monterLeRail({ organisations: ORGANISATIONS })
      fireEvent.click(within(rail).getByRole("button", { name: "Changer d'espace" }))
      const choix = within(screen.getByRole("menu")).getAllByRole("menuitemradio")
      expect(choix.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
        ["Atelier", "false"],
        ["Démo", "true"],
      ])
      fireEvent.click(choix[0])
      expect(assign).toHaveBeenCalledWith("https://atelier.oto.test/")
    })

    it("should offer to create an organisation in its menu when the host gives its signup address, with a single organisation too, and not otherwise", () => {
      const avec = { ...PROPS_DE_LA_COQUE.adresses, inscription: "/signup" }
      const verdicts = [
        { organisations: ORGANISATIONS, adresses: avec },
        { organisations: [ORGANISATIONS[1]], adresses: avec },
        { organisations: ORGANISATIONS, adresses: PROPS_DE_LA_COQUE.adresses },
      ].map((props) => {
        const rail = monterLeRail(props)
        fireEvent.click(within(rail).getByRole("button", { name: "Changer d'espace" }))
        const vues = lignes()
        cleanup()
        return vues
      })
      expect(verdicts).toEqual([["Atelier", "Démo", "Créer une organisation"], ["Créer une organisation"], ["Atelier", "Démo"]])
    })

    it("should leave for the link the host builds for an organisation (href), before its address, and offer none it does not serve", () => {
      const assign = vi.fn()
      vi.stubGlobal("location", { ...window.location, protocol: "https:", assign })
      const designees = [
        { ...ORGANISATIONS[0], href: "https://desk.example.test/?espace=atelier" },
        { ...ORGANISATIONS[1], href: "https://desk.example.test/?espace=demo" },
        { ...ORGANISATIONS[2], href: "https://desk.example.test/?espace=sans-adresse" },
        { id: "org-n", name: "Non servie", host: "non-servie.oto.test", current: false, href: null },
      ]
      const rail = monterLeRail({ organisations: designees })
      fireEvent.click(within(rail).getByRole("button", { name: "Changer d'espace" }))
      const choix = within(screen.getByRole("menu")).getAllByRole("menuitemradio")
      expect(choix.map((item) => item.textContent)).toEqual(["Atelier", "Démo", "Sans adresse"])
      fireEvent.click(choix[2])
      expect(assign).toHaveBeenCalledWith("https://desk.example.test/?espace=sans-adresse")
    })

    it("should show no « Changer d'espace » with a single organisation, nor with a second one that has no address", () => {
      for (const organisations of [[ORGANISATIONS[1]], [ORGANISATIONS[1], ORGANISATIONS[2]]]) {
        const rail = monterLeRail({ organisations })
        expect(within(rail).queryByRole("button", { name: "Changer d'espace" })).toBeNull()
        cleanup()
      }
    })
  })
})

describe("the teams where the person is a guest", () => {
  const INVITEE = [
    noeud("guide", "page", "Guide de Démo", [
      ...ARBRE[0].children,
      noeud("support/faq", "page", "FAQ"),
      noeud("finance/mandat", "page", "Mandat SEPA"),
    ]),
  ]
  const TOUTES = [...EQUIPES, { slug: "support", name: "Support", folder: "support" }, { slug: "finance", name: "Finance", folder: "finance" }]
  const donnees = { arbre: { data: { tree: INVITEE, truncated: false } }, equipes: { data: TOUTES } }

  it("should group them after Privé under one heading that names their group, each saying the person is not a member, without a « + » of section", () => {
    const rail = monter({ ...donnees, equipesDeLaPersonne: ["ventes"] })

    const groupe = within(rail).getByRole("group", { name: LIBELLES_DE_LA_COQUE.SECTIONS_INVITEES.titre })
    expect(within(groupe).getAllByRole("button", { name: /^Replier / }).map((bouton) => bouton.getAttribute("aria-label"))).toEqual(["Replier Finance", "Replier Support"])
    // Après « Privé », la dernière section de la personne.
    expect(within(rail).getByRole("button", { name: "Replier Privé" }).compareDocumentPosition(groupe) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // L'intertitre coiffe les sections : ni pli ni bouton.
    const intertitre = within(groupe).getByText(LIBELLES_DE_LA_COQUE.SECTIONS_INVITEES.titre)
    expect([intertitre.tagName, intertitre.querySelector("button")]).toEqual(["P", null])
    expect(within(groupe).getByText("Vous n'êtes pas membre de Finance : vous y voyez ce qu'elle partage avec vous.")).toBeInTheDocument()
    expect(within(groupe).getByRole("button", { name: "Replier Finance" }).closest("[title]")).toHaveAttribute("title", "Vous n'êtes pas membre de Finance : vous y voyez ce qu'elle partage avec vous.")
    // Rien ne se crée à la racine d'une équipe dont on n'est pas membre ; les « + » de ses lignes restent.
    expect(within(rail).getAllByRole("button", { name: /^Créer dans / }).map((bouton) => bouton.getAttribute("aria-label"))).toEqual(["Créer dans Tout le monde", "Créer dans Ventes", "Créer dans Privé"])
    expect(within(groupe).getByRole("button", { name: "Ajouter dans FAQ" })).toBeInTheDocument()
  })

  it("should keep the rail as before for a host that does not name the person's teams", () => {
    const rail = monter(donnees)

    expect(within(rail).queryByRole("group", { name: LIBELLES_DE_LA_COQUE.SECTIONS_INVITEES.titre })).toBeNull()
    // Les sections seules : une ligne dépliée de l'arbre porte aussi un bouton « Replier ».
    const sections = within(rail).getAllByRole("button", { name: /^Replier (Tout le monde|Finance|Support|Ventes|Privé)$/ })
    expect(sections.map((bouton) => bouton.getAttribute("aria-label"))).toEqual(["Replier Tout le monde", "Replier Finance", "Replier Support", "Replier Ventes", "Replier Privé"])
    expect(within(rail).getByRole("button", { name: "Créer dans Support" })).toBeInTheDocument()
  })

  // Le layout n'est pas rejoué à la navigation client : les équipes se relisent avec l'arbre (`include=teams`).
  describe("re-read with the tree", () => {
    const rail = () => screen.getByRole("navigation", { hidden: true })
    const invitees = () => within(rail()).queryByRole("group", { name: LIBELLES_DE_LA_COQUE.SECTIONS_INVITEES.titre })
    // Les mêmes objets à chaque rendu, comme les props d'un layout qui n'est pas rejoué.
    const servies = { ...donnees, equipesDeLaPersonne: ["ventes"] }

    it("should move a team the person joined since the page opened out of « Partagé avec vous », among her teams", async () => {
      simulerLAPI()
      relectures.reponses.push({ data: { tree: INVITEE, truncated: false, teams: TOUTES, memberOf: ["support", "ventes"] } })
      const { rerender } = render(railA("/n/conseil/grille", servies))
      expect(within(invitees()!).getByRole("button", { name: "Replier Support" })).toBeInTheDocument()

      rerender(railA("/n/conseil", servies))

      await waitFor(() => expect(within(invitees()!).queryByRole("button", { name: "Replier Support" })).toBeNull())
      expect(within(rail()).getByRole("button", { name: "Replier Support" }).compareDocumentPosition(within(rail()).getByRole("button", { name: "Replier Privé" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(within(rail()).getByRole("button", { name: "Créer dans Support" })).toBeInTheDocument()
      expect(within(invitees()!).getByRole("button", { name: "Replier Finance" })).toBeInTheDocument()
    })

    it("should give a team created since the page opened its own section, instead of « Tout le monde »", async () => {
      const AVEC_MARKETING = [noeud("guide", "page", "Guide de Démo", [...INVITEE[0].children, noeud("marketing", "page", "Marketing", [noeud("marketing/plan", "page", "Plan de campagne")])])]
      simulerLAPI()
      relectures.reponses.push({ data: { tree: AVEC_MARKETING, truncated: false, teams: [...TOUTES, { slug: "marketing", name: "Marketing", folder: "marketing" }], memberOf: ["marketing", "ventes"] } })
      const { rerender } = render(railA("/n/conseil/grille", servies))
      expect(within(rail()).queryByRole("button", { name: "Replier Marketing" })).toBeNull()

      rerender(railA("/n/conseil", servies))

      await waitFor(() => expect(within(rail()).getByRole("button", { name: "Créer dans Marketing" })).toBeInTheDocument())
      expect(within(invitees()!).queryByRole("button", { name: "Replier Marketing" })).toBeNull()
      // Le dossier de l'équipe n'est pas une ligne : ses contenus le sont, dans sa section.
      expect(within(rail()).queryByRole("link", { name: "Marketing" })).toBeNull()
      expect(within(rail()).getByRole("link", { name: "Plan de campagne" })).toBeInTheDocument()
    })

    it("should keep the rail as before after a re-read for a host that does not name the person's teams", async () => {
      simulerLAPI()
      const RENOMMEE = [noeud("guide", "page", "Guide de Démo", [...ARBRE[0].children, noeud("support/faq", "page", "FAQ du support"), noeud("finance/mandat", "page", "Mandat SEPA")])]
      relectures.reponses.push({ data: { tree: RENOMMEE, truncated: false, teams: TOUTES, memberOf: ["ventes"] } })
      const { rerender } = render(railA("/n/conseil/grille", donnees))

      rerender(railA("/n/conseil", donnees))

      await waitFor(() => expect(within(rail()).getByRole("link", { name: "FAQ du support" })).toBeInTheDocument())
      expect(invitees()).toBeNull()
      expect(within(rail()).getByRole("button", { name: "Créer dans Support" })).toBeInTheDocument()
    })
  })
})

describe("« Les partages de … » a team, from the « ⋯ » of its section", () => {
  const INVITEE = [noeud("guide", "page", "Guide de Démo", [...ARBRE[0].children, noeud("support/faq", "page", "FAQ")])]
  const donnees = { arbre: { data: { tree: INVITEE, truncated: false } }, equipes: { data: [...EQUIPES, { slug: "support", name: "Support" }] }, equipesDeLaPersonne: ["ventes"] }
  const PARTAGES = {
    team: { slug: "ventes", name: "Ventes" },
    // 2026-12-15 : les invités de l'équipe, en tête.
    guests: [
      { kind: "person", id: "u-marc", name: "Marc Petit", level: "read", ruleId: "r-marc" },
      { kind: "team", id: "t-support", name: "Support", level: "write", ruleId: "r-support" },
      { kind: "organisation", id: "o-demo", name: "Démo", level: "read", ruleId: "r-org" },
    ],
    opened: [
      {
        path: "ventes/devis",
        title: "Devis",
        kind: "page",
        subjects: [
          { kind: "team", name: "Support", level: "read" },
          { kind: "org", name: "", level: "read" },
          { kind: "user", name: "Paul Girard", level: "write" },
        ],
      },
    ],
    received: [{ team: { slug: "support", name: "Support" }, entries: [{ path: "support/dossier", title: "Dossier", kind: "page", under: 4 }, { path: "support/faq", title: "FAQ", kind: "page", under: 0 }] }],
    brokenLinks: [{ from: { path: "ventes/devis", title: "Devis" }, to: { path: "private/claire/notes", title: null } }],
    brokenTotal: 1,
  }
  const ouvrir = async (rail: HTMLElement) => {
    fireEvent.click(within(rail).getByRole("button", { name: "Actions sur l'équipe Ventes" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Partages de l'équipe…" }))
    // Le dialogue d'attente, puis celui des partages : un autre élément, relu une fois ses sections rendues.
    await screen.findAllByRole("heading", { level: 3 })
    return within(screen.getByRole("dialog", { name: "Les partages de Ventes" }))
  }
  const lignes = (liste: HTMLElement) => within(liste).getAllByRole("listitem").map((ligne) => ligne.textContent)

  it("should offer it to the members of the team and to an administrator, never on a team the person is only a guest of", () => {
    const rail = monter({ ...donnees, administre: false })
    fireEvent.click(within(rail).getByRole("button", { name: "Actions sur l'équipe Support" }))
    expect(itemsDuMenu()).toEqual(["Les personnes de Support"])
    cleanup()

    const admin = monter({ ...donnees, administre: true })
    fireEvent.click(within(admin).getByRole("button", { name: "Actions sur l'équipe Support" }))
    expect(itemsDuMenu()).toContain("Partages de l'équipe…")
  })

  it("should read the shares by GET teams/<slug>/shares and say what the team shares outside, with whom and at which level, what others share with it, and the links its members cannot open", async () => {
    const appels = simulerLAPI({ data: PARTAGES })
    const dialogue = await ouvrir(monter(donnees))

    await waitFor(() => expect(dialogue.getByRole("list", { name: "Les contenus de Ventes partagés hors de l'équipe" })).toBeInTheDocument())
    expect(appels).toEqual([{ url: "/api/platform/teams/ventes/shares", methode: "GET", corps: undefined }])
    // En tête, ses invités : qui lit toute l'équipe sans en être membre, et à quel niveau.
    expect(dialogue.getAllByRole("heading", { level: 3 })[0]).toHaveTextContent("Invités · 3")
    expect(lignes(dialogue.getByRole("list", { name: "Les invités de Ventes" }))).toEqual(["MPMarc PetitMarc PetitPeut lire", "Support· équipePeut modifier", "Toute l'organisationPeut lire"])
    expect(dialogue.getByRole("heading", { level: 3, name: "1 contenu partagé hors de l'équipe" })).toBeInTheDocument()
    expect(lignes(dialogue.getByRole("list", { name: "Les contenus de Ventes partagés hors de l'équipe" }))).toEqual(["Devisavec Support, toute l'organisationPeut lireavec Paul GirardPeut modifier"])
    expect(dialogue.getAllByRole("link", { name: "Devis" }).map((lien) => lien.getAttribute("href"))).toEqual(["/n/ventes/devis", "/n/ventes/devis"])
    expect(dialogue.getByRole("heading", { level: 3, name: "2 contenus partagés par d'autres équipes" })).toBeInTheDocument()
    // Le compte d'un dossier suit son titre ; « · » ne les sépare que sur un écran étroit.
    expect(lignes(dialogue.getByRole("list", { name: "Les contenus que d'autres équipes partagent avec Ventes" }))).toEqual(["Dossieret 4 contenus dessous·par Support", "FAQpar Support"])
    // Le titre d'une cible que la personne ne lit pas n'est pas servi : son chemin, sans lien.
    const note = within(dialogue.getByRole("note", { name: "1 lien à vérifier" }))
    expect(note.getByText("Ce lien mène à un contenu que les membres de Ventes ne peuvent pas ouvrir.")).toBeInTheDocument()
    expect(note.getByRole("listitem").textContent).toBe("Devis mène à private/claire/notes")
    expect(note.getAllByRole("link").map((lien) => lien.getAttribute("href"))).toEqual(["/n/ventes/devis"])
  })

  it("should say under each count, in one line, how to share when nothing is shared outside, and nothing more when no team shares with it, without a note", async () => {
    simulerLAPI({ data: { ...PARTAGES, guests: [], opened: [], received: [], brokenLinks: [], brokenTotal: 0 } })
    const dialogue = await ouvrir(monter(donnees))

    expect(dialogue.getAllByRole("heading", { level: 3 }).map((titre) => titre.textContent)).toEqual(["0 contenu partagé hors de l'équipe", "0 contenu partagé par d'autres équipes"])
    expect(dialogue.getByText("Pour partager un contenu : son menu « Partager ».")).toBeInTheDocument()
    expect(dialogue.queryByRole("note")).toBeNull()
    expect(dialogue.queryByRole("list")).toBeNull()
  })

  it("should read the shares again with the rail while the dialog is open, never once closed", async () => {
    const appels = simulerLAPI({ data: PARTAGES }, { data: { ...PARTAGES, opened: [] } })
    const dialogue = await ouvrir(monter(donnees))
    expect(dialogue.getByRole("heading", { level: 3, name: "1 contenu partagé hors de l'équipe" })).toBeInTheDocument()

    act(() => relireLeRail())
    expect(await dialogue.findByRole("heading", { level: 3, name: "0 contenu partagé hors de l'équipe" })).toBeInTheDocument()
    expect(appels.map((appel) => appel.url)).toEqual(["/api/platform/teams/ventes/shares", "/api/platform/teams/ventes/shares"])

    fireEvent.click(dialogue.getAllByRole("button", { name: "Fermer" })[0])
    expect(screen.queryByRole("dialog", { name: "Les partages de Ventes" })).toBeNull()
    act(() => relireLeRail())
    expect(appels).toHaveLength(2)
  })

  it("should say a refused read in the dialog, with « Réessayer »", async () => {
    simulerLAPI(REFUS)
    fireEvent.click(within(monter(donnees)).getByRole("button", { name: "Actions sur l'équipe Ventes" }))
    fireEvent.click(menu().getByRole("menuitem", { name: "Partages de l'équipe…" }))

    const alerte = await screen.findByRole("alert")
    expect(alerte).toHaveTextContent("Les partages n'ont pas pu être lus")
    expect(alerte).toHaveTextContent("Les partages d'une équipe sont réservés à ses membres et aux administrateurs.")
    expect(within(alerte).getByRole("button", { name: "Réessayer" })).toBeInTheDocument()
  })
})
