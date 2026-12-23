"use client"

// Les blocs composés dans l'éditeur riche (étape 6) : tableau simple, menu dépliant, image et fichier s'écrivent avec les
// composants de l'éditeur actuel (`TableauEdite`, `RepliEdite`, `FichierEdite`), montés dans la vue de leur atome. Ils
// appellent les gestes de l'éditeur actuel (`useGestes`) ; ce module les leur sert, traduits en transactions du document :
// `modifierLeBloc` pose le nouveau bloc sur le nœud de l'atome (son identité gardée), et la synchronisation l'envoie
// comme une frappe ; la sortie d'un champ enregistre ; Échap sélectionne le bloc ; ⌥↑ et ⌥↓ le déplacent. Les gestes
// que ces composants n'appellent pas ne font rien ici. Sans ce pont, chaque bloc composé serait écrit une seconde fois.
import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import type { Editor } from "@tiptap/core"
import { ContexteDesGestes, type Gestes } from "../editeur/gestes"
import type { BlocEdite } from "../editeur/modele"
import type { Position } from "../editeur/blocs-de-page"
import { deplacerDUnRang, rangDe } from "./gestes-des-blocs"
import { plage, poser } from "./selection-de-blocs"

/** Un atome monté : sa position dans le document, et, pour un tableau, sa cellule courante (le menu de la poignée y agit). */
type Inscrit = { position: () => number | undefined; cellule: Position }

/** Les atomes montés, par la clé que leur vue leur donne ; lue par les gestes et par le menu de la poignée. */
export class RegistreDesAtomes {
  private readonly inscrits = new Map<string, Inscrit>()
  private compteur = 0

  /** Une clé neuve, pour la vue d'un atome. */
  nouvelleCle(): string {
    return `atome-${++this.compteur}`
  }

  inscrire(cle: string, position: () => number | undefined): void {
    this.inscrits.set(cle, { position, cellule: this.inscrits.get(cle)?.cellule ?? { ligne: 0, colonne: 0 } })
  }

  retirer(cle: string): void {
    this.inscrits.delete(cle)
  }

  position(cle: string): number | undefined {
    return this.inscrits.get(cle)?.position()
  }

  /** La clé de l'atome posé en `position`, s'il est monté. */
  cleEn(position: number): string | null {
    for (const [cle, inscrit] of this.inscrits) if (inscrit.position() === position) return cle
    return null
  }

  suivre(cle: string, cellule: Position): void {
    const inscrit = this.inscrits.get(cle)
    if (inscrit) inscrit.cellule = cellule
  }

  cellule(cle: string): Position {
    return this.inscrits.get(cle)?.cellule ?? { ligne: 0, colonne: 0 }
  }
}

export const ContexteDuRegistre = createContext<RegistreDesAtomes | null>(null)

/** La clé d'un atome monté, inscrite le temps de sa vue. */
export function useCleDeLAtome(position: () => number | undefined): { cle: string; registre: RegistreDesAtomes | null } {
  const registre = useContext(ContexteDuRegistre)
  const [cle] = useState(() => registre?.nouvelleCle() ?? "atome")
  // Inscrite dans l'effet, et retirée à son nettoyage : un double montage (mode strict) la réinscrit.
  const derniere = useRef(position)
  useEffect(() => {
    derniere.current = position
  })
  useEffect(() => {
    registre?.inscrire(cle, () => derniere.current())
    return () => registre?.retirer(cle)
  }, [registre, cle])
  return { cle, registre }
}

/** Le bloc d'un atome remplacé par `bloc` : même nœud, même identité, nouvelles données ; dans l'historique. */
export function modifierLAtome(editor: Editor, position: number, bloc: BlocEdite): void {
  const noeud = editor.state.doc.nodeAt(position)
  if (!noeud) return
  editor.view.dispatch(editor.state.tr.setNodeMarkup(position, undefined, { ...noeud.attrs, type: bloc.type, texte: bloc.text, donnees: bloc.data }))
}

type Ponts = {
  /** L'éditeur, lu à chaque geste : il naît après le premier rendu. */
  lire: () => Editor | null
  registre: RegistreDesAtomes
  enregistrer: () => void
  annoncer: (message: string) => void
  /** Les gestes propres à un écran (dialogue d'un cadre, envoi d'un fichier), ajoutés à ceux des blocs. */
  autres?: Partial<Gestes>
}

/** Les gestes de l'éditeur actuel que les blocs composés appellent, traduits en transactions ; les autres ne font rien. */
export function gestesDesBlocsComposes({ lire, registre, enregistrer, annoncer, autres = {} }: Ponts): Gestes {
  const position = (cle: string) => registre.position(cle)
  const propres: Partial<Gestes> = {
    modifierLeBloc: (cle, bloc) => {
      const editor = lire()
      const ici = position(cle)
      if (editor && ici !== undefined) modifierLAtome(editor, ici, bloc)
    },
    annoncer,
    quitterLeChamp: () => enregistrer(),
    // Un bloc composé n'est jamais en conflit sans que la vue le dise : rien à annoncer en plus.
    annoncerLeConflit: () => {},
    toucher: (cle, evenement: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      const editor = lire()
      const ici = position(cle)
      if (!editor || ici === undefined) return
      const rang = rangDe(editor.state.doc, ici)
      if ((evenement.metaKey || evenement.ctrlKey) && evenement.key.toLowerCase() === "s") {
        evenement.preventDefault()
        return enregistrer()
      }
      if (evenement.key === "Escape") {
        // Échap : le texte part, et le bloc est sélectionné, comme dans l'éditeur actuel.
        evenement.preventDefault()
        enregistrer()
        editor.view.dispatch(poser(editor.state.tr, plage(editor.state, rang, rang)))
        return editor.view.focus()
      }
      if (evenement.altKey && (evenement.key === "ArrowUp" || evenement.key === "ArrowDown")) {
        evenement.preventDefault()
        const tr = deplacerDUnRang(editor.state, rang, evenement.key === "ArrowUp" ? -1 : 1)
        if (tr) editor.view.dispatch(tr)
      }
    },
    ...autres,
  }
  return new Proxy(propres, { get: (cible, nom: string) => cible[nom as keyof Gestes] ?? (() => {}) }) as Gestes
}

/** Les gestes des blocs composés et le registre de leurs atomes, servis à leurs vues. */
export function FournisseurDesBlocsComposes({ gestes, registre, children }: { gestes: Gestes; registre: RegistreDesAtomes; children: ReactNode }) {
  return (
    <ContexteDuRegistre.Provider value={registre}>
      <ContexteDesGestes.Provider value={gestes}>{children}</ContexteDesGestes.Provider>
    </ContexteDuRegistre.Provider>
  )
}
