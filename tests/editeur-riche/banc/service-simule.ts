// Le service simulé du banc de l'éditeur riche : l'API du paquet (`/api/platform/…`) tenue en mémoire dans la page, sans
// base, sans serveur ni authentification. Il répond à ce que l'éditeur appelle, avec les règles du vrai service qui
// comptent pour la synchronisation :
// - `POST nodes` : les opérations par bloc, appliquées tout ou rien, chacune refusée si la révision lue du bloc a changé
//   (`stale_revision`) ; chaque bloc écrit change de révision ; `publish: true` publie le brouillon ;
// - `GET nodes/view` et `GET nodes/revision` : la page, son brouillon, sa révision publiée ;
// - `GET search` et `GET search/recent` : les pages de l'espace, pour « @ » ;
// - `GET nodes?path=` et `POST tables/import` : l'en-tête de la page et la création d'un tableau de données, pour
//   « Convertir en tableau de données » ; chaque lot reçu est gardé dans `tableaux`.
// `ecrireCommeLAssistant` change un bloc de l'extérieur et publie, comme un assistant par l'outil `write`.
import type { BlockView, NodeView } from "../../../packages/plateforme/schemas"
import { PLATFORM_API_PREFIX } from "../../../packages/plateforme/schemas/api"
import { BLOCS_D_EXEMPLE, PAGES_DE_L_ESPACE, type BlocDExemple } from "./page-d-exemple"

export const CHEMIN_DE_LA_PAGE = "rh/accueil"

type Operation = { op: string; block?: string; after_block?: string | null; revision?: number; input?: { type: string; text?: string | null; data?: Record<string, unknown>; key?: string | null } }

/** Une écriture reçue, pour le journal du banc. */
export type Ecriture = { numero: number; quand: string; ops: Operation[]; publier: boolean; refus: string | null; par: "editeur" | "assistant" }

let compteur = 0
const nouvelId = () => {
  compteur += 1
  return `00000000-0000-4000-8000-${String(compteur).padStart(12, "0")}`
}

const enVue = (bloc: BlocDExemple, position: number): BlockView => {
  const id = nouvelId()
  return { id, ref: id.slice(-8), type: bloc.type, text: bloc.text, data: bloc.data, key: bloc.key ?? null, position, revision: 1, provenance: {} }
}

const copie = <T>(valeur: T): T => structuredClone(valeur)

export class ServiceSimule {
  /** Les blocs du brouillon (ou de la version publiée, sans brouillon), dans l'ordre. */
  blocs: BlockView[]
  publies: BlockView[]
  revision = 1
  tampon: string | null = null
  journal: Ecriture[] = []
  /** Les fichiers confirmés du stockage simulé. */
  readonly fichiers = new Map<string, { id: string; name: string; size: number; mime: string }>()
  /** Le refus que recevra la prochaine écriture (403, 401…), pour éprouver les alertes de l'éditeur. */
  prochainRefus: { code: string; statut: number } | null = null
  /** Les lots reçus par `POST tables/import`, dans l'ordre. */
  tableaux: { table: string; create?: { title: string; summary: string }; converted_from?: string; columns: string[]; rows: string[][] }[] = []
  /** Les fils de commentaires ouverts dans le banc. */
  fils: unknown[] = []
  private readonly abonnes = new Set<() => void>()

  constructor(blocs: readonly BlocDExemple[] = BLOCS_D_EXEMPLE) {
    this.blocs = blocs.map(enVue)
    this.publies = copie(this.blocs)
  }

  abonner(abonne: () => void): () => void {
    this.abonnes.add(abonne)
    return () => void this.abonnes.delete(abonne)
  }

  private changer(): void {
    for (const abonne of this.abonnes) abonne()
  }

  vue(): NodeView {
    return {
      id: "10000000-0000-4000-8000-000000000001",
      path: CHEMIN_DE_LA_PAGE,
      title: "Accueil d'un nouveau collaborateur",
      summary: "Le déroulé de l'accueil, de la signature à la fin de la première semaine.",
      kind: "page",
      status: "published",
      revision: this.revision,
      updatedAt: new Date().toISOString(),
      updatedByName: null,
      owner: { kind: "org" },
      level: 2,
      parent: null,
      children: [],
      childrenTotal: 0,
      blocks: copie(this.publies),
      outline: [],
      draft: this.tampon ? { baseRevision: this.revision, savedAt: this.tampon, draftStamp: this.tampon, blocks: copie(this.blocs), title: null, summary: null, kind: null, meta: null } : null,
      meta: {},
    }
  }

  /** Les opérations, toutes ou aucune ; un refus rend son code, comme le vrai service. */
  ecrire(corps: { ops?: Operation[]; publish?: boolean }, par: Ecriture["par"] = "editeur"): { touched: { op: string; blocks: { id: string; ref: string; revision: number }[] }[] } | { refus: string } {
    const ops = corps.ops ?? []
    const blocs = copie(this.blocs)
    const touched: { op: string; blocks: { id: string; ref: string; revision: number }[] }[] = []
    const rang = (id: string | undefined) => blocs.findIndex((bloc) => bloc.id === id)
    for (const op of ops) {
      const ici = rang(op.block)
      if (op.op === "insert_after") {
        const bloc = enVue({ type: op.input?.type as BlockView["type"], text: op.input?.text ?? null, data: op.input?.data ?? {}, key: op.input?.key ?? null }, 0)
        blocs.splice(op.block === undefined ? 0 : ici + 1, 0, bloc)
        touched.push({ op: op.op, blocks: [{ id: bloc.id, ref: bloc.ref, revision: bloc.revision }] })
        continue
      }
      if (ici < 0) return this.refuser(ops, corps.publish === true, "not_found", par)
      const bloc = blocs[ici]
      if (op.revision !== undefined && op.revision !== bloc.revision) return this.refuser(ops, corps.publish === true, "stale_revision", par)
      if (op.op === "delete_block") {
        blocs.splice(ici, 1)
        touched.push({ op: op.op, blocks: [] })
      } else if (op.op === "move_block") {
        blocs.splice(ici, 1)
        blocs.splice(op.after_block ? rang(op.after_block) + 1 : 0, 0, bloc)
        bloc.revision += 1
        touched.push({ op: op.op, blocks: [{ id: bloc.id, ref: bloc.ref, revision: bloc.revision }] })
      } else if (op.op === "replace_block" && op.input) {
        Object.assign(bloc, { type: op.input.type, text: op.input.text ?? null, data: op.input.data ?? {}, key: op.input.key === undefined ? bloc.key : op.input.key, revision: bloc.revision + 1 })
        touched.push({ op: op.op, blocks: [{ id: bloc.id, ref: bloc.ref, revision: bloc.revision }] })
      }
    }
    this.blocs = blocs.map((bloc, position) => ({ ...bloc, position }))
    if (corps.publish === true) {
      this.publies = copie(this.blocs)
      this.revision += 1
      this.tampon = null
    } else if (ops.length > 0) this.tampon = new Date().toISOString()
    this.journal = [{ numero: this.journal.length + 1, quand: new Date().toLocaleTimeString("fr-FR"), ops, publier: corps.publish === true, refus: null, par }, ...this.journal]
    this.changer()
    return { touched }
  }

  private refuser(ops: Operation[], publier: boolean, code: string, par: Ecriture["par"]): { refus: string } {
    this.journal = [{ numero: this.journal.length + 1, quand: new Date().toLocaleTimeString("fr-FR"), ops, publier, refus: code, par }, ...this.journal]
    this.changer()
    return { refus: code }
  }

  /**
   * Un assistant réécrit un bloc et publie : le bloc `id`, ou le Texte réservé à l'assistant. Rend l'`id` écrit.
   * Le texte dit l'heure, pour qu'on voie le changement arriver.
   */
  ecrireCommeLAssistant(id?: string): string | null {
    const cible = id ? this.blocs.find((bloc) => bloc.id === id) : this.blocs.find((bloc) => bloc.text?.startsWith("Écrit par l'assistant"))
    if (!cible) return null
    const heure = new Date().toLocaleTimeString("fr-FR")
    const text = cible.type === "paragraph" || cible.type === "heading" || cible.type === "callout" ? (id ? `${cible.text ?? ""} (relu par l'assistant à ${heure})` : `Écrit par l'assistant : **mis à jour à ${heure}**.`) : cible.text
    const data = cible.type === "list" || cible.type === "checklist" ? { ...cible.data, items: [...(cible.data.items as unknown[]), cible.type === "list" ? `Ajouté par l'assistant à ${heure}` : { text: `Ajouté par l'assistant à ${heure}`, checked: false }] } : cible.data
    const reponse = this.ecrire({ ops: [{ op: "replace_block", block: cible.id, revision: cible.revision, input: { type: cible.type, text, data } }], publish: true }, "assistant")
    return "refus" in reponse ? null : cible.id
  }

  /** Remplace `fetch` pour l'API du paquet ; toute autre adresse passe au vrai `fetch`. */
  brancher(): void {
    const reel = window.fetch.bind(window)
    const repondre = (corps: unknown, statut = 200) => new Response(JSON.stringify(corps), { status: statut, headers: { "content-type": "application/json" } })
    window.fetch = async (entree, init) => {
      const adresse = new URL(typeof entree === "string" ? entree : entree instanceof URL ? entree.href : entree.url, window.location.href)
      if (!adresse.pathname.startsWith(PLATFORM_API_PREFIX)) return reel(entree, init)
      const ressource = adresse.pathname.slice(PLATFORM_API_PREFIX.length)
      // Le réseau prend un peu de temps : l'indication d'enregistrement a le temps de se lire.
      await new Promise((fin) => setTimeout(fin, 120))
      if (ressource === "nodes" && init?.method === "POST") {
        // Un refus forcé par une spec (`refuserLaProchaine`) : la prochaine écriture le reçoit, telle quelle.
        const force = this.prochainRefus
        this.prochainRefus = null
        if (force) return repondre({ error: { code: force.code } }, force.statut)
        const corps = JSON.parse(String(init.body)) as { ops?: Operation[]; publish?: boolean }
        const issue = this.ecrire(corps)
        if ("refus" in issue) return repondre({ error: { code: issue.refus } }, issue.refus === "not_found" ? 404 : 409)
        return repondre({ data: { revision: this.revision, status: this.tampon ? "draft" : "published", draft_stamp: this.tampon, touched: issue.touched } })
      }
      // Les commentaires et l'historique, réduits à ce que montrent les gestes d'un bloc : un fil s'ouvre et se lit.
      // `ressource` est le chemin seul, sans sa requête (`?path=`).
      if (ressource === "comments" && init?.method !== "POST") return repondre({ data: { path: CHEMIN_DE_LA_PAGE, threads: this.fils, readers: [], mailEnabled: false } })
      if (ressource === "comments" && init?.method === "POST") {
        const corps = JSON.parse(String(init.body)) as { block?: string; quote?: string; text: string }
        const quand = new Date().toISOString()
        const fil = { id: nouvelId(), status: "open", anchor: corps.block ? "intact" : "page", block: corps.block ?? null, quote: corps.quote ?? null, section: null, canResolve: true, resolvedBy: null, resolvedAt: null, createdAt: quand, waitingAssistant: false, unread: false, followed: false, writtenAt: quand, assistantReadAt: null, comments: [{ id: nouvelId(), author: "Vous", mine: true, text: corps.text, mentions: [], createdAt: quand, editedAt: null, toAssistant: false, viaAssistant: false }] }
        this.fils = [fil, ...this.fils]
        return repondre({ data: { thread: fil } })
      }
      // L'en-tête de la page, et un tableau de données créé sous elle, à l'adresse demandée.
      if (ressource === "nodes" && init?.method !== "POST") {
        const vue = this.vue()
        return repondre({ data: { id: vue.id, path: vue.path, title: vue.title, summary: vue.summary, kind: vue.kind } })
      }
      if (ressource === "tables/import" && init?.method === "POST") {
        const lot = JSON.parse(String(init.body)) as ServiceSimule["tableaux"][number]
        this.tableaux = [...this.tableaux, lot]
        return repondre({ data: { path: lot.table, inserted: lot.rows.length } })
      }
      if (ressource === "nodes/history") return repondre({ data: { path: CHEMIN_DE_LA_PAGE, kind: "page", revision: this.revision, writable: true, entries: [], next: null } })
      if (ressource === "nodes/view") return repondre({ data: this.vue() })
      if (ressource === "nodes/revision") return repondre({ data: { path: CHEMIN_DE_LA_PAGE, revision: this.revision } })
      if (ressource === "search/recent") return repondre({ data: { matches: PAGES_DE_L_ESPACE.slice(0, 5).map(trouve) } })
      if (ressource === "search") {
        const q = normaliser(adresse.searchParams.get("q") ?? "")
        const matches = PAGES_DE_L_ESPACE.filter((page) => normaliser(`${page.title} ${page.path}`).includes(q)).map(trouve)
        return repondre({ data: { matches, more: 0 } })
      }
      // Le stockage simulé : la demande d'envoi rend l'adresse du dépôt (servie par `vite.config.ts`), puis la confirmation.
      if (ressource === "files" && init?.method === "POST") {
        const demande = JSON.parse(String(init.body)) as { name: string; mime: string; size: number }
        const id = `f${nouvelId().slice(1)}`
        this.fichiers.set(id, { id, name: demande.name, size: demande.size, mime: demande.mime })
        return repondre({ data: { id, upload: { url: `/stockage-simule/${id}`, headers: {} } } })
      }
      const confirme = /^files\/([\w-]+)\/complete$/.exec(ressource)
      if (confirme) return repondre({ data: this.fichiers.get(confirme[1]) })
      if (ressource === "files") return repondre({ data: { enabled: true, hostTypes: [] } })
      if (/^files\/[\w-]+$/.test(ressource)) return repondre({ data: { available: true, origin: null } })
      return repondre({ error: { code: "not_found" } }, 404)
    }
  }
}

const normaliser = (texte: string) =>
  texte
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()

const trouve = (page: (typeof PAGES_DE_L_ESPACE)[number]) => ({ id: page.path, path: page.path, kind: page.kind, title: page.title, snippet: null })
