"use client"

// La bulle d'édition d'un lien de l'éditeur riche, ouverte par « Modifier » de la barre d'un lien, ⌘K ou Alt+Entrée
// (`bulle-du-lien.tsx`) : le texte et l'adresse d'une adresse web ; le texte et la page d'une page citée, cherchée comme
// dans le panneau « Lien » de l'éditeur actuel (`ChoixDeLaPage`, `lien-du-bloc.tsx`) ; « Appliquer », « Retirer ».
// Comme ce panneau : le texte perd `[`, `]` et ses sauts de ligne ; un lien de page sans libellé montre le titre de sa
// page et s'écrit sans libellé tant qu'on n'en écrit pas un (HN-E11S06-14) ; la clé `#…` d'une page est gardée si la page
// ne change pas (HN-E11S06-6) ; un lien qui ne se relirait pas tel quel à sa place est refusé (HN-E11S06-9, `lienSeRelit`),
// au lieu d'être réécrit en sûreté. Une adresse web n'est écrite que si `en-ligne.ts` la relit telle quelle (`adresseSure`,
// `security-patterns.md § XSS Prevention`). Un appui hors de la bulle enregistre ce qui est valide, comme Entrée, et
// abandonne le reste ; Échap la ferme sans rien enregistrer, le curseur rendu au lien.
import { useContext, useEffect, useId, useRef, useState, type FormEvent, type MutableRefObject } from "react"
import { posToDOMRect, type Editor } from "@tiptap/core"
import { NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state"
import { ChoixDeLaPage, type Page } from "../editeur/lien-du-bloc"
import { titreDuLien } from "../en-ligne"
import { LIEN_DU_BLOC } from "../libelles"
import { lienSeRelit } from "./ecriture"
import { EDITEUR_RICHE } from "./libelles"
import { remplacerLeLien, type LienAuCurseur } from "./liens"
import { adresseSure } from "./schema"
import { ContexteDesLiens } from "./vues-de-noeud"

/** Le lien visé par une bulle : un lien du texte, ou `null` pour un lien à insérer à la sélection. */
export type Cible = LienAuCurseur | null

/**
 * Ce que montre le formulaire : le texte écrit (`null` : un lien de page sans libellé, que son titre nomme), l'adresse
 * web ou la page citée, et le refus à dire sous le champ qu'il concerne.
 */
type Saisie = { ecrit: string | null; adresse: string; page: Page | null; refus: { message: string; champ: "texte" | "adresse" } | null }

/** L'étendue d'un lien dans le document. */
export const etendue = (lien: LienAuCurseur) => (lien.genre === "web" ? { from: lien.de, to: lien.a } : { from: lien.position, to: lien.position + lien.noeud.nodeSize })

/** Le texte tel qu'il part, comme dans le panneau « Lien » (`libelleEcrit`) : `[`, `]` et les sauts de ligne en espaces, sans blancs de bord. */
const texteEcrit = (texte: string) => texte.replace(/[[\]\r\n]/gu, " ").trim()

/** Ferme sur un appui hors de `zone`, pendant que `actif` ; `surAppui` reçoit la fermeture. */
export function useAppuiDehors(zone: MutableRefObject<HTMLElement | null>, actif: boolean, surAppui: () => void) {
  const rappel = useRef(surAppui)
  useEffect(() => {
    rappel.current = surAppui
  })
  useEffect(() => {
    if (!actif) return
    const appui = (evenement: PointerEvent) => {
      if (zone.current && evenement.target instanceof Node && !zone.current.contains(evenement.target)) rappel.current()
    }
    document.addEventListener("pointerdown", appui, true)
    return () => document.removeEventListener("pointerdown", appui, true)
  }, [zone, actif])
}

/** Ce que le formulaire montre d'abord. */
function saisieDe(lien: Cible, titreDe: (chemin: string) => string): Saisie {
  if (!lien) return { ecrit: "", adresse: "", page: null, refus: null }
  if (lien.genre === "web") return { ecrit: lien.texte, adresse: lien.href, page: null, refus: null }
  const chemin = String(lien.noeud.attrs.chemin)
  const libelle = String(lien.noeud.attrs.libelle ?? "")
  return { ecrit: libelle === "" ? null : libelle, adresse: "", page: { chemin, titre: titreDe(chemin) }, refus: null }
}

/** Ce que la saisie écrit, si elle est valide : la transaction et la sélection qui la suit ; sinon le refus à dire. */
function ecritureDe(editor: Editor, cible: Cible, saisie: Saisie): { tr: Transaction } | { refus: NonNullable<Saisie["refus"]> } {
  const etat = editor.state
  const illisible = { refus: { message: LIEN_DU_BLOC.illisible, champ: "texte" as const } }
  if (cible?.genre === "page" && saisie.page) {
    const { chemin } = saisie.page
    const reference: unknown = chemin === cible.noeud.attrs.chemin ? cible.noeud.attrs.reference : null
    const tr = etat.tr.setNodeMarkup(cible.position, undefined, { ...cible.noeud.attrs, chemin, reference, libelle: texteEcrit(saisie.ecrit ?? ""), ecrit: null })
    return lienSeRelit(tr.doc, cible.position, cible.position + 1) ? { tr: tr.setSelection(NodeSelection.create(tr.doc, cible.position)) } : illisible
  }
  const adresse = saisie.adresse.trim()
  const href = adresseSure(adresse) ?? adresseSure(`https://${adresse}`)
  if (!href) return { refus: { message: EDITEUR_RICHE.adresseRefusee, champ: "adresse" } }
  const texte = texteEcrit(saisie.ecrit ?? "")
  const ecrit = texte === "" ? href : texte
  const [de, a] = cible?.genre === "web" ? [cible.de, cible.a] : [etat.selection.from, etat.selection.to]
  const tr = remplacerLeLien(etat, { de, a, texte: ecrit, href })
  return lienSeRelit(tr.doc, de, de + ecrit.length) ? { tr: tr.setSelection(TextSelection.create(tr.doc, de + ecrit.length)) } : illisible
}

/** La bulle d'édition d'un lien : texte et adresse (texte et page d'une page citée), « Appliquer », « Retirer ». */
export function EditionDuLien({ editor, cible, fermer }: { editor: Editor; cible: Cible; fermer: () => void }) {
  const id = useId()
  const { cibles } = useContext(ContexteDesLiens)
  const bulle = useRef<HTMLDivElement>(null)
  const champ = useRef<HTMLInputElement>(null)
  const titreDe = (chemin: string) => titreDuLien({ chemin, libelle: "" }, cibles)
  const [saisie, setSaisie] = useState<Saisie>(() => saisieDe(cible, titreDe))
  useEffect(() => champ.current?.focus(), [])
  const texte = saisie.ecrit ?? saisie.page?.titre ?? ""

  /** Échap, « Annuler » : rien ne s'écrit, et le curseur revient dans le lien. */
  const abandonner = () => {
    fermer()
    if (cible?.genre === "page") editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, cible.position)))
    else if (cible) editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, cible.a)))
    editor.view.focus()
  }
  const appliquer = (evenement: FormEvent) => {
    evenement.preventDefault()
    const lue = ecritureDe(editor, cible, saisie)
    if ("refus" in lue) return setSaisie({ ...saisie, refus: lue.refus })
    editor.view.dispatch(lue.tr)
    fermer()
    editor.view.focus()
  }
  // Un appui hors de la bulle : ce qui est valide s'enregistre, comme Entrée ; le reste est abandonné sans rien changer.
  useAppuiDehors(bulle, true, () => {
    const lue = ecritureDe(editor, cible, saisie)
    if ("tr" in lue && (saisie.adresse.trim() !== "" || cible?.genre === "page")) editor.view.dispatch(lue.tr)
    fermer()
  })
  const retirer = () => {
    if (!cible) return abandonner()
    const etat = editor.state
    if (cible.genre === "web") editor.view.dispatch(etat.tr.removeMark(cible.de, cible.a, etat.schema.marks.lien))
    else editor.view.dispatch(etat.tr.replaceWith(cible.position, cible.position + cible.noeud.nodeSize, etat.schema.text(titreDuLien({ chemin: String(cible.noeud.attrs.chemin), libelle: String(cible.noeud.attrs.libelle ?? "") }, cibles))))
    fermer()
    editor.view.focus()
  }
  const refus = (champDuRefus: "texte" | "adresse") =>
    saisie.refus?.champ === champDuRefus ? (
      <p id={`${id}-refus`} role="alert" className="oto-field-error">
        {saisie.refus.message}
      </p>
    ) : null

  const { from, to } = cible ? etendue(cible) : editor.state.selection
  const cadre = posToDOMRect(editor.view, from, to)
  const debut = editor.view.coordsAtPos(from, 1)
  return (
    <div
      ref={bulle}
      role="dialog"
      aria-label={EDITEUR_RICHE.bulleDuLien}
      className="oto-pop oto-editeur-bulle"
      style={{ top: cadre.bottom + 6, left: Math.min(Math.max(debut.left, 8), window.innerWidth - 340) }}
      onKeyDown={(evenement) => {
        if (evenement.key !== "Escape") return
        evenement.preventDefault()
        abandonner()
      }}
    >
      <form className="oto-editeur-bulle-saisie" onSubmit={appliquer}>
        <p className="oto-caption">{cible ? EDITEUR_RICHE.modifier : EDITEUR_RICHE.nouveauLien}</p>
        <label htmlFor={`${id}-texte`} className="oto-field-label">
          {EDITEUR_RICHE.texteDuLien}
        </label>
        <input
          ref={champ}
          id={`${id}-texte`}
          className="oto-input"
          spellCheck={false}
          value={texte}
          aria-invalid={saisie.refus?.champ === "texte" ? true : undefined}
          aria-describedby={saisie.refus?.champ === "texte" ? `${id}-refus` : undefined}
          onChange={(evenement) => setSaisie({ ...saisie, ecrit: evenement.target.value, refus: null })}
        />
        {refus("texte")}
        {saisie.page ? (
          <ChoixDeLaPage page={saisie.page} choisir={(page) => setSaisie({ ...saisie, page, refus: null })} erreur={null} />
        ) : (
          <>
            <label htmlFor={`${id}-adresse`} className="oto-field-label">
              {EDITEUR_RICHE.adresse}
            </label>
            <input
              id={`${id}-adresse`}
              className="oto-input"
              inputMode="url"
              spellCheck={false}
              placeholder="https://"
              value={saisie.adresse}
              aria-invalid={saisie.refus?.champ === "adresse" ? true : undefined}
              aria-describedby={saisie.refus?.champ === "adresse" ? `${id}-refus` : undefined}
              onChange={(evenement) => setSaisie({ ...saisie, adresse: evenement.target.value, refus: null })}
            />
            {refus("adresse")}
          </>
        )}
        <div className="oto-editeur-bulle-gestes">
          <button type="submit" className="oto-editeur-menu-bouton" data-principal="">
            {EDITEUR_RICHE.appliquer}
          </button>
          {cible && (
            <button type="button" className="oto-editeur-menu-bouton" onClick={retirer}>
              {EDITEUR_RICHE.retirer}
            </button>
          )}
          <button type="button" className="oto-editeur-menu-bouton" onClick={abandonner}>
            Annuler
          </button>
        </div>
      </form>
    </div>
  )
}
