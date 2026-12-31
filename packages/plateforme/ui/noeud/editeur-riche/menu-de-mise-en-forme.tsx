"use client"

// Le menu de mise en forme de l'éditeur riche (étape 3, plan de `docs/conception/editeur-de-blocs.md`) : sur une
// sélection de texte, même à travers plusieurs blocs, il pose ou retire le gras, l'italique, le barré, le code et un lien
// vers une adresse web. Il flotte au-dessus de la sélection, et dessous au doigt, où le navigateur pose ses propres
// gestes au-dessus. Ses boutons ne prennent pas le focus : la sélection reste celle du document. Le lien n'écrit qu'une
// adresse que relit `en-ligne.ts` (`adresseSure`, `security-patterns.md § XSS Prevention`).
import { useEffect, useId, useRef, useState, type FormEvent, type MutableRefObject } from "react"
import { Code } from "@phosphor-icons/react/dist/csr/Code"
import { LinkSimple } from "@phosphor-icons/react/dist/csr/LinkSimple"
import { TextB } from "@phosphor-icons/react/dist/csr/TextB"
import { TextItalic } from "@phosphor-icons/react/dist/csr/TextItalic"
import { TextStrikethrough } from "@phosphor-icons/react/dist/csr/TextStrikethrough"
import { posToDOMRect, type Editor } from "@tiptap/core"
import { NodeSelection } from "@tiptap/pm/state"
import { Icon, type Glyphe } from "../../ds/react/icon"
import { EDITEUR_RICHE } from "./libelles"
import { adresseSure } from "./schema"

/** Les marques du menu, dans son ordre, et leur raccourci. */
const MARQUES: readonly { nom: string; libelle: string; glyphe: Glyphe; raccourci: string }[] = [
  { nom: "gras", libelle: EDITEUR_RICHE.gras, glyphe: TextB, raccourci: "⌘B" },
  { nom: "italique", libelle: EDITEUR_RICHE.italique, glyphe: TextItalic, raccourci: "⌘I" },
  { nom: "barre", libelle: EDITEUR_RICHE.barre, glyphe: TextStrikethrough, raccourci: "⇧⌘S" },
  { nom: "codeEnLigne", libelle: EDITEUR_RICHE.code, glyphe: Code, raccourci: "⌘E" },
]

type Place = { haut: number; gauche: number; dessous: boolean }

type EtatDuMenu = { place: Place; actives: ReadonlySet<string>; adresse: string | null }

/** La place du menu : centrée sur la sélection, au-dessus, ou dessous au doigt. */
function placeDe(editor: Editor): Place {
  const { from, to } = editor.state.selection
  const cadre = posToDOMRect(editor.view, from, to)
  const dessous = window.matchMedia("(pointer: coarse)").matches || cadre.top < 56
  return { haut: dessous ? cadre.bottom + 8 : cadre.top - 8, gauche: Math.min(Math.max(cadre.left + cadre.width / 2, 120), window.innerWidth - 120), dessous }
}

/** Le menu se montre sur une sélection de texte non vide, tant que l'éditeur ou le menu a le focus. */
function etatDe(editor: Editor, menu: HTMLElement | null, saisieOuverte: boolean): EtatDuMenu | null {
  const { selection } = editor.state
  if (selection.empty || selection instanceof NodeSelection) return null
  if (!editor.view.hasFocus() && !saisieOuverte && !menu?.contains(document.activeElement)) return null
  const actives = new Set(MARQUES.filter(({ nom }) => editor.isActive(nom)).map(({ nom }) => nom))
  const href: unknown = editor.getAttributes("lien").href
  return { place: placeDe(editor), actives, adresse: typeof href === "string" ? href : null }
}

type MenuProps = {
  editor: Editor
  /** ⌘K : ouvre le champ de l'adresse sur la sélection. */
  ouvrirLeLienRef: MutableRefObject<(() => void) | null>
}

export function MenuDeMiseEnForme({ editor, ouvrirLeLienRef }: MenuProps) {
  const menu = useRef<HTMLDivElement>(null)
  const champ = useRef<HTMLInputElement>(null)
  const id = useId()
  const [saisie, setSaisie] = useState<{ adresse: string; refusee: boolean } | null>(null)
  const [etat, setEtat] = useState<EtatDuMenu | null>(null)
  const saisieOuverte = saisie !== null

  useEffect(() => {
    const suivre = () => setEtat(etatDe(editor, menu.current, saisieOuverte))
    suivre()
    const evenements = ["selectionUpdate", "transaction", "focus", "blur"] as const
    for (const evenement of evenements) editor.on(evenement, suivre)
    window.addEventListener("scroll", suivre, true)
    window.addEventListener("resize", suivre)
    return () => {
      for (const evenement of evenements) editor.off(evenement, suivre)
      window.removeEventListener("scroll", suivre, true)
      window.removeEventListener("resize", suivre)
    }
  }, [editor, saisieOuverte])

  useEffect(() => {
    ouvrirLeLienRef.current = () => {
      if (editor.state.selection.empty) return
      const href: unknown = editor.getAttributes("lien").href
      setSaisie({ adresse: typeof href === "string" ? href : "", refusee: false })
    }
    return () => {
      ouvrirLeLienRef.current = null
    }
  }, [editor, ouvrirLeLienRef])

  useEffect(() => {
    if (saisieOuverte) champ.current?.focus()
  }, [saisieOuverte])

  const fermer = () => {
    setSaisie(null)
    editor.commands.focus()
  }
  const appliquer = (evenement: FormEvent) => {
    evenement.preventDefault()
    const adresse = adresseSure(saisie?.adresse.trim())
    if (!adresse) return setSaisie({ adresse: saisie?.adresse ?? "", refusee: true })
    editor.chain().focus().extendMarkRange("lien").setMark("lien", { href: adresse, forme: "markdown" }).run()
    setSaisie(null)
  }

  // Un appui hors du menu, le champ d'adresse ouvert : une adresse valide s'applique, comme Entrée ; sinon rien ne change.
  const lue = useRef(saisie)
  useEffect(() => {
    lue.current = saisie
  })
  useEffect(() => {
    if (!saisieOuverte) return
    const appui = (evenement: PointerEvent) => {
      if (!(evenement.target instanceof Node) || menu.current?.contains(evenement.target)) return
      const adresse = adresseSure(lue.current?.adresse.trim())
      if (adresse) editor.chain().extendMarkRange("lien").setMark("lien", { href: adresse, forme: "markdown" }).run()
      setSaisie(null)
    }
    document.addEventListener("pointerdown", appui, true)
    return () => document.removeEventListener("pointerdown", appui, true)
  }, [editor, saisieOuverte])

  if (!etat && !saisieOuverte) return null
  const place = etat?.place
  return (
    <div
      ref={menu}
      role="toolbar"
      aria-label={EDITEUR_RICHE.miseEnForme}
      className="oto-pop oto-editeur-menu"
      data-dessous={place?.dessous ? "" : undefined}
      style={place ? { top: place.haut, left: place.gauche } : undefined}
      // L'appui ne prend pas le focus au document : la sélection reste.
      onMouseDown={(evenement) => {
        if (!(evenement.target instanceof HTMLInputElement)) evenement.preventDefault()
      }}
    >
      {saisie ? (
        <form className="oto-editeur-menu-lien" onSubmit={appliquer} onKeyDown={(evenement) => evenement.key === "Escape" && fermer()}>
          <label htmlFor={`${id}-adresse`} className="oto-sr-only">
            {EDITEUR_RICHE.adresse}
          </label>
          <input
            ref={champ}
            id={`${id}-adresse`}
            type="url"
            inputMode="url"
            className="oto-input"
            placeholder="https://"
            value={saisie.adresse}
            aria-invalid={saisie.refusee || undefined}
            aria-describedby={saisie.refusee ? `${id}-refus` : undefined}
            onChange={(evenement) => setSaisie({ adresse: evenement.target.value, refusee: false })}
          />
          <button type="submit" className="oto-editeur-menu-bouton">
            {EDITEUR_RICHE.appliquer}
          </button>
          {saisie.refusee && (
            <p id={`${id}-refus`} role="alert" className="oto-field-error">
              {EDITEUR_RICHE.adresseRefusee}
            </p>
          )}
        </form>
      ) : (
        <>
          {MARQUES.map(({ nom, libelle, glyphe, raccourci }) => (
            <button
              key={nom}
              type="button"
              className="oto-editeur-menu-bouton"
              aria-pressed={etat?.actives.has(nom) ?? false}
              aria-label={libelle}
              title={`${libelle} (${raccourci})`}
              onClick={() => editor.chain().focus().toggleMark(nom).run()}
            >
              <Icon as={glyphe} size="sm" />
            </button>
          ))}
          {etat?.adresse ? (
            <button type="button" className="oto-editeur-menu-bouton" aria-pressed title={etat.adresse} onClick={() => editor.chain().focus().extendMarkRange("lien").unsetMark("lien").run()}>
              {EDITEUR_RICHE.retirerLeLien}
            </button>
          ) : (
            <button type="button" className="oto-editeur-menu-bouton" aria-label={EDITEUR_RICHE.lien} title={`${EDITEUR_RICHE.lien} (⌘K)`} onClick={() => ouvrirLeLienRef.current?.()}>
              <Icon as={LinkSimple} size="sm" />
            </button>
          )}
        </>
      )}
    </div>
  )
}
