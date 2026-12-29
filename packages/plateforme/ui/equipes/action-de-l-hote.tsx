"use client"

// L'action de l'hôte sur un membre : un geste que le paquet ne connaît pas (sur son compte, par exemple,
// chez l'hôte qui tient les comptes), proposé dans le menu « ⋯ » de la ligne. L'hôte apporte ses textes et sa Server
// Action ; le paquet tient l'ordre des dialogues. Un seul est monté à la fois : la question reste ouverte pendant
// l'envoi, inerte, puis laisse la place à la réponse ; un obstacle connu d'avance se dit à la place de la question.
import { useEffect, useState, useTransition } from "react"
import { useRafraichir } from "../hote/rafraichir"
import { Dialog } from "../ds/react/dialog"
import { Button } from "../ds/react/primitives"

export type ReponseDeLAction = {
  /** `reprendre` : le même geste, refait, le termine. */
  etat: "fait" | "refus" | "reprendre"
  titre: string
  message: string
  /** Une adresse de l'hôte, suivie par un vrai chargement de page : elle peut mener à la connexion. */
  lien?: { libelle: string; href: string }
}

/** Les textes sont des chaînes (la page de l'hôte est un Server Component) ; `{nom}` y devient le nom du membre. */
export type ActionSurUnMembre = {
  /** L'entrée du menu. */
  libelle: string
  question: { titre: string; paragraphes: string[]; confirmer: string }
  /** Ce qui empêche déjà le geste : dit à la place de la question. L'action le vérifie de nouveau. */
  obstacle?: ReponseDeLAction | null
  /** Une Server Action, qui décide seule du droit : du navigateur, elle ne reçoit que l'identifiant du membre. */
  executer: (membre: string) => Promise<ReponseDeLAction>
}

const SANS_REPONSE: Omit<ReponseDeLAction, "titre"> = {
  etat: "reprendre",
  message: "Nous ne savons pas si le geste a abouti pour {nom}. Refaites-le depuis son menu : s'il était commencé, il se terminera.",
}

/** Remplacé par découpe : un nom qui porte « $& » ou « {nom} » reste tel quel. */
const nommer = (texte: string, nom: string) => texte.split("{nom}").join(nom)

type Etape = "question" | ReponseDeLAction | null

/** L'état d'une action sur une ligne : l'ouvrir depuis le menu, et le dialogue à rendre à côté. */
export function useActionDeLHote(action: ActionSurUnMembre | undefined, membre: { id: string; nom: string }) {
  const rafraichir = useRafraichir()
  const [etape, setEtape] = useState<Etape>(null)
  const [enCours, demarrer] = useTransition()
  // Un navigateur ferme un `<dialog>` au second Échap, même quand `cancel` est refusé : pendant l'envoi, la touche s'arrête
  // au document, le bouton inerte ayant pu perdre le focus.
  useEffect(() => {
    if (!enCours) return
    const retenir = (evenement: KeyboardEvent) => {
      if (evenement.key === "Escape") evenement.preventDefault()
    }
    document.addEventListener("keydown", retenir, true)
    return () => document.removeEventListener("keydown", retenir, true)
  }, [enCours])
  if (!action) return { ouvrir: () => undefined, dialogue: null }

  const { question, executer } = action
  const executerLeGeste = () => {
    if (enCours) return
    demarrer(async () => {
      const reponse = await executer(membre.id).catch(() => ({ ...SANS_REPONSE, titre: action.libelle }))
      setEtape(reponse)
      if (reponse.etat === "fait") rafraichir()
    })
  }
  const fermer = () => {
    if (!enCours) setEtape(null)
  }

  const dialogue =
    etape === null ? null : etape === "question" ? (
      <Dialog
        key="question"
        open
        size="md"
        onClose={fermer}
        title={nommer(question.titre, membre.nom)}
        footer={
          <>
            <Button variant="secondary" onClick={fermer} disabled={enCours}>
              Annuler
            </Button>
            <Button variant="danger" onClick={executerLeGeste} disabled={enCours} aria-busy={enCours}>
              {question.confirmer}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2">
          {question.paragraphes.map((paragraphe) => (
            <p key={paragraphe}>{nommer(paragraphe, membre.nom)}</p>
          ))}
        </div>
      </Dialog>
    ) : (
      <Dialog
        key="reponse"
        open
        size="md"
        onClose={fermer}
        title={nommer(etape.titre, membre.nom)}
        footer={
          <>
            <Button variant="secondary" onClick={fermer}>
              Fermer
            </Button>
            {etape.lien && (
              <a href={etape.lien.href} className="oto-btn" data-variant="primary" data-size="md">
                <span>{etape.lien.libelle}</span>
              </a>
            )}
          </>
        }
      >
        <p role={etape.etat === "fait" ? "status" : "alert"}>{nommer(etape.message, membre.nom)}</p>
      </Dialog>
    )

  return { ouvrir: () => setEtape(action.obstacle ?? "question"), dialogue }
}
