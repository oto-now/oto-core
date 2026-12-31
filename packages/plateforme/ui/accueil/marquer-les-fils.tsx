"use client"

// Marquer un fil de l'accueil comme lu, ou de nouveau comme non lu, sans ouvrir sa page ; et « Tout marquer comme lu »,
// qui marque aussi les fils que l'îlot ne montre pas. Chaque marque s'arrête à la dernière écriture montrée : un
// commentaire arrivé depuis reste non lu. Un refus se dit sous le geste. Îlots client de `CommentairesSuivis`, un Server
// Component. Sans eux, un fil traité ailleurs resterait « Non lu » jusqu'à la visite de sa page.
import { useRef, useState } from "react"
import { EnvelopeSimple } from "@phosphor-icons/react/dist/csr/EnvelopeSimple"
import { EnvelopeSimpleOpen } from "@phosphor-icons/react/dist/csr/EnvelopeSimpleOpen"
import type { HomeComments, HomeCommentThread } from "../../schemas"
import { messageDErreur } from "../api/messages"
import { Icon } from "../ds/react/icon"
import { Button, IconButton } from "../ds/react/primitives"
import { Tooltip } from "../ds/react/tooltip"
import { useRafraichir } from "../hote/rafraichir"
import { marquerLesFils } from "../noeud/commentaires/api"
import { SUIVI } from "./libelles"

/** L'envoi d'une marque : la page se relit une fois la marque prise ; un refus se garde pour se dire. */
function useMarque() {
  const rafraichir = useRafraichir()
  const [envoi, setEnvoi] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const marquer = async (corps: Parameters<typeof marquerLesFils>[0]): Promise<boolean> => {
    if (envoi) return false
    setEnvoi(true)
    setErreur(null)
    const reponse = await marquerLesFils(corps)
    setEnvoi(false)
    if (reponse.erreur) {
      setErreur(messageDErreur(reponse.erreur))
      return false
    }
    rafraichir()
    return true
  }
  return { envoi, erreur, marquer }
}

const Refus = ({ erreur }: { erreur: string | null }) =>
  erreur === null ? null : (
    <p role="alert" className="oto-field-error">
      {erreur}
    </p>
  )

export function MarquerLeFil({ fil }: { fil: Pick<HomeCommentThread, "id" | "title" | "unread" | "writtenAt"> }) {
  const { envoi, erreur, marquer } = useMarque()
  const libelle = fil.unread ? SUIVI.marquerLu : SUIVI.marquerNonLu
  return (
    <>
      <Tooltip content={libelle} side="left">
        <IconButton
          label={SUIVI.duFil(libelle, fil.title)}
          size="sm"
          className="oto-fil-marque"
          aria-disabled={envoi || undefined}
          aria-busy={envoi || undefined}
          onClick={() => void marquer(fil.unread ? { read: true, threads: [{ thread: fil.id, upTo: fil.writtenAt }] } : { read: false, threads: [{ thread: fil.id }] })}
        >
          <Icon as={fil.unread ? EnvelopeSimpleOpen : EnvelopeSimple} size="sm" />
        </IconButton>
      </Tooltip>
      <Refus erreur={erreur} />
    </>
  )
}

export function ToutMarquerCommeLu({ fils }: { fils: HomeComments["unread"] }) {
  const { envoi, erreur, marquer } = useMarque()
  const bouton = useRef<HTMLButtonElement>(null)
  const toutMarquer = async () => {
    // Le bouton part avec les non lus : le focus passe à l'îlot, au lieu de se perdre en tête de page.
    const ilot = bouton.current?.closest<HTMLElement>("section")
    if (await marquer({ read: true, threads: fils })) ilot?.focus()
  }
  return (
    <>
      <Button ref={bouton} size="sm" variant="ghost" className="oto-tout-marquer" aria-disabled={envoi || undefined} aria-busy={envoi || undefined} onClick={() => void toutMarquer()}>
        {SUIVI.toutMarquerLu}
      </Button>
      <Refus erreur={erreur} />
    </>
  )
}
