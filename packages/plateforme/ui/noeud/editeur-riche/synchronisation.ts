// La synchronisation du document de l'éditeur riche (étape 2, `docs/conception/editeur-de-blocs.md § Éditeur riche`) :
// le contrôleur qui relie le document d'une page à la file d'opérations actuelle (`file-d-operations.tsx`) et aux écritures
// venues d'ailleurs. Sans React ni DOM : l'éditeur (étape 3) lui donne sa vue (`state`, `dispatch`), lui passe chaque
// transaction appliquée (`apresTransaction`) et lit son état (`abonner`, `lire`).
//
// Envoi : la différence entre le document et les blocs servis (`differenceDuDocument`) part par la file, dans une seule
// écriture à la fois, son corps calculé au départ ; la structure (bloc ajouté, retiré, déplacé, changé de forme) part
// aussitôt, le texte après 1 200 ms sans frappe, sur ⌘S (`enregistrer`) ou quand la publication seule le demande. La
// réponse fait adopter à chaque bloc son `id`, sa référence et sa révision, hors historique.
//
// Écritures venues d'ailleurs : la veille de la page lui est confiée (`confierLaVeille`) ; une révision changée fait
// relire la page (`lire`, par défaut `GET nodes/view`), quand aucune écriture de l'éditeur n'est en vol, et la relecture
// se fond dans le document (`fusion.ts`). Un bloc touché des deux côtés passe en conflit : rien ne part tant qu'un
// conflit reste ouvert, comme dans l'éditeur actuel (HN-E05S08-3) ; il se règle par `enregistrerLeTexteFinal`,
// `reinsererMonTexte` ou `abandonnerMonTexte`, ou se lève quand une édition de texte efface le bloc : sa version
// enregistrée reparaît (`EDITEUR.blocGarde`). Un refus de révision fait relire la page, puis repartir.
import type { Node as Noeud } from "@tiptap/pm/model"
import type { EditorState, Transaction } from "@tiptap/pm/state"
import type { BlockView, NodeView } from "../../../schemas"
import { appelerPlateforme, type ErreurPlateforme } from "../../api/client"
import { messageDErreur } from "../../api/messages"
import type { CorpsDEnvoi, File, IssueDEnvoi } from "../editeur/file-d-operations"
import { avecTexte, type BlocEdite } from "../editeur/modele"
import { alerteDuRefus, type AlerteDeRefus } from "../editeur/operations"
import { EDITEUR } from "../libelles"
import { EDITEUR_RICHE } from "./libelles"
import { adopter, placesSuivies, positionDuRang, type EnVol } from "./adoption"
import { blocDuNoeud, differenceDuDocument, noeudDuBloc, structureChangee, type BlocRetenu } from "./document"
import { avecIdentite, conflitsEffaces, fusionner, leverLesEffaces, META_EXTERNE, trouver, type ConflitDuBloc, type Servi, type Tenu } from "./fusion"

/** 1 200 ms sans frappe : le différé de l'éditeur actuel (HN-E05S08-1). */
export const DIFFERE_MS = 1_200

/** La vue du document : l'éditeur TipTap (`editor.state`, `editor.view.dispatch`), ou un état seul dans les tests. */
export type Vue = { readonly state: EditorState; dispatch: (tr: Transaction) => void }

/** Une page relue : ses blocs (ceux du brouillon s'il est ouvert), sa révision publiée et le tampon du brouillon. */
export type PageLue = { blocs: readonly (BlockView | Servi)[]; revision: number; tampon: string | null }

/** Ce que la synchronisation prend de la file de la page. */
export type FileDeLaSynchronisation = Pick<File, "envoyer" | "relancer" | "remplacerLArret" | "frapper" | "recevoirServi" | "participer" | "confierLaVeille">

/** Ce que l'éditeur montre : les conflits ouverts, l'alerte d'un refus, les blocs retenus par le contrôle, une annonce. */
export type EtatDeLaSynchronisation = {
  conflits: readonly ConflitDuBloc[]
  alerte: AlerteDeRefus | null
  retenus: readonly BlocRetenu[]
  annonce: { id: number; message: string } | null
  /** Une modification attend de partir ou est en route : quitter l'onglet demande confirmation. */
  occupee: boolean
}

type Dependances = {
  vue: Vue
  file: FileDeLaSynchronisation
  /** Relit la page ; `null` : la lecture a échoué, la veille réessaiera. */
  lire: () => Promise<PageLue | null>
  /** Les blocs servis avec la page, ceux dont le document est fait (`documentDesBlocs`). */
  servis: readonly (BlockView | Servi)[]
}

const servisDe = (blocs: readonly (BlockView | Servi)[]): Servi[] => blocs.map(({ id, ref, revision, type, text, data, key }) => ({ id, ref, revision, type, text, data, key }))

/** La page relue par l'API (`GET nodes/view`), pour un hôte dont la synchronisation n'a pas d'autre lecture. */
export async function lireLaPage(chemin: string): Promise<PageLue | null> {
  const lue = await appelerPlateforme<NodeView>({ methode: "GET", ressource: `nodes/view?path=${encodeURIComponent(chemin)}` })
  if (lue.erreur) return null
  return { blocs: lue.data.draft ? lue.data.draft.blocks : lue.data.blocks, revision: lue.data.revision, tampon: lue.data.draft?.draftStamp ?? null }
}

export class SynchronisationDuDocument {
  private base: Map<string, Tenu>
  private conflits = new Map<string, ConflitDuBloc>()
  private vol: EnVol | null = null
  private enFile = false
  private lecture = false
  private aRelire = false
  private aEnvoyerApresLecture = false
  /** Un refus de révision qui attend la relecture de la page. */
  private refus: { erreur: ErreurPlateforme; revisionEnvoyee: number } | null = null
  /** Une écriture refusée pour elle-même : rien ne part plus avant un rechargement. */
  private bloquee = false
  private differe: ReturnType<typeof setTimeout> | null = null
  private alerte: AlerteDeRefus | null = null
  private retenus: BlocRetenu[] = []
  private annonce: EtatDeLaSynchronisation["annonce"] = null
  private numero = 0
  private etat: EtatDeLaSynchronisation
  private readonly abonnes = new Set<() => void>()
  private readonly suiveurs = new Set<() => void>()
  private readonly retraits: (() => void)[]

  constructor(private readonly dependances: Dependances) {
    const schema = dependances.vue.state.schema
    this.base = new Map(servisDe(dependances.servis).map((bloc) => [bloc.id, { bloc, noeud: noeudDuBloc(bloc, schema) }]))
    this.etat = this.photo()
    this.retraits = [
      dependances.file.participer({ vider: () => this.enregistrer(), retient: () => this.retient() }),
      dependances.file.confierLaVeille(() => void this.synchroniser()),
    ]
  }

  abonner = (abonne: () => void) => {
    this.abonnes.add(abonne)
    return () => void this.abonnes.delete(abonne)
  }

  lire = () => this.etat

  /** Prévient à chaque changement du document tant qu'un conflit est ouvert : son panneau suit la frappe, sans un nouvel état. */
  suivreLesTextes = (suiveur: () => void) => {
    this.suiveurs.add(suiveur)
    return () => void this.suiveurs.delete(suiveur)
  }

  /** Le bloc d'ici d'un bloc servi, tel que le document le montre ; `null` : il n'y est plus. */
  local(id: string): BlocEdite | null {
    const place = trouver(this.dependances.vue.state.doc, id)
    return place ? blocDuNoeud(place.noeud) : null
  }

  /** Chaque transaction appliquée au document, celles de la synchronisation comprises : la frappe part d'ici. */
  apresTransaction(tr: Transaction): void {
    if (this.vol && tr.docChanged) this.vol.positions = placesSuivies(this.vol.positions, tr)
    if (tr.docChanged && this.conflits.size > 0) for (const suiveur of this.suiveurs) suiveur()
    if (!tr.docChanged || tr.getMeta(META_EXTERNE) === true) return
    // Après la transaction en cours : la vue finit de l'appliquer avant d'en recevoir une autre.
    if (conflitsEffaces(tr.doc, this.conflits).length > 0) queueMicrotask(() => this.leverLesConflitsEffaces())
    this.dependances.file.frapper()
    if (structureChangee(tr.before, tr.doc)) this.envoyer()
    else this.differer()
  }

  /** ⌘S, la sortie de l'éditeur, la publication seule : la modification en attente part tout de suite. */
  enregistrer(): void {
    this.envoyer()
  }

  /** « Réessayer » après un refus sans relecture (réseau, session, trop long) : l'écriture refusée repart, recalculée. */
  relancer(): void {
    this.alerte = null
    this.publier()
    this.dependances.file.relancer()
  }

  /** L'éditeur se démonte : le texte en attente part, la veille et la publication sont rendues. */
  detruire(): void {
    if (this.differe !== null) this.envoyer()
    for (const retrait of this.retraits) retrait()
    this.abonnes.clear()
  }

  /** Relit la page et la fond dans le document ; attend qu'aucune écriture de l'éditeur ne soit en vol. */
  async synchroniser(): Promise<void> {
    if (this.lecture || this.vol) {
      this.aRelire = true
      return
    }
    this.lecture = true
    let lue: PageLue | null
    try {
      lue = await this.dependances.lire()
    } catch {
      // Une lecture qui échoue se tait, comme celle de la veille : la suivante réessaiera.
      lue = null
    }
    this.lecture = false
    const change = lue ? this.fondre(lue) : false
    this.apresRefus(lue !== null, change)
    if (this.aEnvoyerApresLecture) {
      this.aEnvoyerApresLecture = false
      this.envoyer()
    }
    this.publier()
    if (this.aRelire) {
      this.aRelire = false
      await this.synchroniser()
    }
  }

  /** « Enregistrer le texte final » d'un bloc changé ailleurs : il part sur la révision enregistrée ; `texte` le remplace. */
  enregistrerLeTexteFinal(id: string, texte?: string): void {
    const conflit = this.conflits.get(id)
    const place = trouver(this.dependances.vue.state.doc, id)
    if (!conflit?.servi || !place) return
    const { servi } = conflit
    const schema = this.dependances.vue.state.schema
    // Le texte final se repose dans le bloc comme dans l'éditeur actuel (`avecTexte`) : une liste, un tableau, un repli le lisent à leur façon.
    const final = texte === undefined ? avecIdentite(place.noeud, servi) : noeudDuBloc(avecTexte(servi, texte), schema)
    this.base.set(id, { bloc: servi, noeud: noeudDuBloc(servi, schema) })
    this.regler(id, (tr) => tr.replaceWith(place.pos, place.pos + place.noeud.nodeSize, final))
  }

  /** « Réinsérer mon texte » d'un bloc supprimé ailleurs : il devient un bloc neuf, qui part en insertion. */
  reinsererMonTexte(id: string): void {
    const place = trouver(this.dependances.vue.state.doc, id)
    if (this.conflits.get(id)?.nature !== "supprime" || !place) return
    this.base.delete(id)
    this.regler(id, (tr) => tr.setNodeMarkup(place.pos, undefined, { ...place.noeud.attrs, id: null, ref: null, revision: null, cle: null }))
  }

  /** « Abandonner mon texte » : la version enregistrée reprend sa place, ou le bloc supprimé ailleurs s'en va. */
  abandonnerMonTexte(id: string): void {
    const conflit = this.conflits.get(id)
    const etat = this.dependances.vue.state
    const place = trouver(etat.doc, id)
    if (!conflit || !place) return
    const fin = place.pos + place.noeud.nodeSize
    if (conflit.servi) {
      const noeud = noeudDuBloc(conflit.servi, etat.schema)
      this.base.set(id, { bloc: conflit.servi, noeud })
      return this.regler(id, (tr) => tr.replaceWith(place.pos, fin, noeud))
    }
    this.base.delete(id)
    this.regler(id, (tr) => (etat.doc.childCount === 1 ? tr.replaceWith(place.pos, fin, etat.schema.nodes.paragraph.create()) : tr.delete(place.pos, fin)))
  }

  /** Le nœud tenu d'un bloc servi (sa version enregistrée), `null` pour un bloc neuf : « Annuler les modifications du bloc ». */
  noeudTenu(id: string): Noeud | null {
    return this.base.get(id)?.noeud ?? null
  }

  /** Un bloc en conflit que l'édition de texte a effacé : le conflit se lève, la version enregistrée reparaît, et le reste part. */
  private leverLesConflitsEffaces(): void {
    const { base, conflits, transaction } = leverLesEffaces(this.dependances.vue.state, this.base, this.conflits)
    this.base = base
    this.conflits = conflits
    if (transaction) this.annonce = { id: ++this.numero, message: EDITEUR.blocGarde }
    if (transaction) this.dependances.vue.dispatch(transaction)
    this.publier()
    if (this.conflits.size === 0) this.envoyer()
  }

  private regler(id: string, changer: (tr: Transaction) => void): void {
    const tr = this.dependances.vue.state.tr
    changer(tr)
    this.appliquer(tr)
    this.conflits.delete(id)
    this.publier()
    if (this.conflits.size === 0) this.envoyer()
  }

  private appliquer(tr: Transaction): void {
    if (!tr.docChanged) return
    this.dependances.vue.dispatch(tr.setMeta(META_EXTERNE, true).setMeta("addToHistory", false))
  }

  private retient(): boolean {
    return this.conflits.size > 0 || this.bloquee || this.refus !== null || this.retenus.length > 0
  }

  private differer(): void {
    if (this.differe !== null) clearTimeout(this.differe)
    this.differe = setTimeout(() => {
      this.differe = null
      this.envoyer()
    }, DIFFERE_MS)
    this.publier()
  }

  private envoyer(): void {
    if (this.differe !== null) clearTimeout(this.differe)
    this.differe = null
    if (this.bloquee) return this.publier()
    if (this.lecture) {
      this.aEnvoyerApresLecture = true
      return this.publier()
    }
    if (this.enFile) return
    this.enFile = true
    this.dependances.file.envoyer({ corps: () => this.corps(), issue: (issue) => this.issue(issue) })
    this.publier()
  }

  /** Le corps de l'écriture, calculé au départ : `null` quand rien ne doit partir (conflit, lecture en cours, rien de changé). */
  private corps(): CorpsDEnvoi | null {
    this.enFile = false
    if (this.lecture) this.aEnvoyerApresLecture = true
    if (this.lecture || this.bloquee || this.conflits.size > 0) {
      this.publier()
      return null
    }
    const doc = this.dependances.vue.state.doc
    const { operations, retenus } = differenceDuDocument(doc, [...this.base.values()].map((tenu) => tenu.bloc), (bloc) => this.base.get(bloc.id)?.noeud ?? noeudDuBloc(bloc, doc.type.schema))
    this.retenus = retenus
    if (operations.length === 0) {
      this.publier()
      return null
    }
    this.vol = {
      operations,
      noeuds: operations.map(({ rang }) => (rang === null ? null : doc.child(rang))),
      positions: operations.map(({ operation, rang }) => (operation.op === "insert_after" && rang !== null ? positionDuRang(doc, rang) : null)),
    }
    this.publier()
    return { ops: operations.map((une) => une.operation) }
  }

  private issue(issue: IssueDEnvoi): void {
    const vol = this.vol
    this.vol = null
    if (issue.erreur) return this.refuser(issue.erreur, issue.revisionEnvoyee)
    this.alerte = null
    if (vol) {
      const tr = this.dependances.vue.state.tr
      this.base = adopter(this.base, vol, issue.data, tr)
      this.appliquer(tr)
    }
    this.publier()
    if (this.aRelire) {
      this.aRelire = false
      void this.synchroniser()
    }
  }

  private refuser(erreur: ErreurPlateforme, revisionEnvoyee: number): void {
    if (erreur.code === "invalid_arguments") {
      this.bloquee = true
      this.alerte = { message: EDITEUR_RICHE.refusee, copier: false, recharger: true, reessayer: false }
      this.dependances.file.remplacerLArret(null)
      return this.publier()
    }
    const lue = alerteDuRefus(erreur)
    if (lue) {
      this.alerte = lue
      return this.publier()
    }
    // Une révision périmée, une page publiée entre-temps : la page relue dit ce qui a changé.
    this.refus = { erreur, revisionEnvoyee }
    void this.synchroniser()
  }

  /** Après la relecture d'un refus : un conflit arrête tout ; une page qui a changé fait repartir ; sinon le refus se dit. */
  private apresRefus(relue: boolean, change: boolean): void {
    const refus = this.refus
    if (!refus) return
    this.refus = null
    if (relue && (this.conflits.size > 0 || change)) {
      this.dependances.file.remplacerLArret(null)
      if (this.conflits.size === 0) this.envoyer()
      return
    }
    this.alerte = { message: relue ? messageDErreur(refus.erreur) : EDITEUR.reseau, copier: false, recharger: false, reessayer: true }
  }

  /** La page relue fondue dans le document ; `true` si un bloc servi a changé. */
  private fondre(lue: PageLue): boolean {
    this.dependances.file.recevoirServi({ revision: lue.revision, tampon: lue.tampon })
    const avant = [...this.base.values()].map((tenu) => `${tenu.bloc.id}:${tenu.bloc.revision}`).join()
    const fusion = fusionner(this.dependances.vue.state, this.base, servisDe(lue.blocs), this.conflits)
    this.base = fusion.base
    this.conflits = fusion.conflits
    if (fusion.transaction) this.dependances.vue.dispatch(fusion.transaction)
    if (fusion.gardes.length > 0) this.annonce = { id: ++this.numero, message: EDITEUR.blocGarde }
    return [...this.base.values()].map((tenu) => `${tenu.bloc.id}:${tenu.bloc.revision}`).join() !== avant
  }

  private photo(): EtatDeLaSynchronisation {
    return {
      conflits: [...this.conflits.values()],
      alerte: this.alerte,
      retenus: this.retenus,
      annonce: this.annonce,
      occupee: this.differe !== null || this.enFile || this.vol !== null || this.lecture,
    }
  }

  /** Un nouvel état pour l'éditeur, seulement s'il a changé : la frappe ne rend pas l'éditeur à chaque touche. */
  private publier(): void {
    const suivant = this.photo()
    const courant = this.etat
    const pareil =
      suivant.alerte === courant.alerte &&
      suivant.retenus === courant.retenus &&
      suivant.annonce === courant.annonce &&
      suivant.occupee === courant.occupee &&
      suivant.conflits.length === courant.conflits.length &&
      suivant.conflits.every((conflit, rang) => conflit === courant.conflits[rang])
    if (pareil) return
    this.etat = suivant
    for (const abonne of this.abonnes) abonne()
  }
}
