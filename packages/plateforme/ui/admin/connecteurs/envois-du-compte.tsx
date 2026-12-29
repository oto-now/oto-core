"use client"

// « Envois » d'un compte hébergé, dans son détail (`AccountView.sends`), que l'API ne rend qu'à la personne qui a envoyé : ce qu'elle a
// fait partir par cet outil, lu à la demande par `GET /api/platform/connector-sends/<connecteur>`, page par page.
// Chaque ligne dit quand, quelle fonction, vers qui, l'issue et l'identifiant du message ; jamais le texte, que rien ne garde ; une valeur qui
// ne se déchiffre plus se dit illisible.
import { useState } from "react"
import { SENDS_KEPT_DAYS, type AccountView, type SendsPage, type SendView } from "../../../schemas"
import { appelerPlateforme } from "../../api/client"
import { messageDErreur } from "../../api/messages"
import { Alert, Button } from "../../ds/react/primitives"
import { dateEtHeureLisibles } from "../../format/dates"

const ISSUES: Record<SendView["result"], string> = { sent: "Envoyé", refused: "Refusé", uncertain: "Issue inconnue : il a pu partir" }

/** « 29 décembre 2026 à 09:12 · reply vers c-1 · Envoyé · message m-1 », et le compte quand ce n'est pas celui du détail. */
export function ligneDEnvoi(envoi: SendView, compte: Pick<AccountView, "id">): string {
  const illisible = (champ: "target" | "messageId") => envoi.unreadable?.includes(champ) === true
  const parties = [
    dateEtHeureLisibles(envoi.at) ?? envoi.at,
    `${envoi.function.split(".").at(-1)}${envoi.target === null ? "" : ` vers ${envoi.target}`}`,
    illisible("target") ? "destinataire illisible" : null,
    ISSUES[envoi.result],
    illisible("messageId") ? "identifiant du message illisible" : envoi.messageId === null ? null : `message ${envoi.messageId}`,
    envoi.account === null ? "compte supprimé" : envoi.account.id === compte.id ? null : `compte ${envoi.account.label}`,
  ]
  return parties.filter(Boolean).join(" · ")
}

type Lecture = { envois: SendView[]; suite: string | null; lu: boolean; enCours: boolean; erreur: string | null }

/** `leMien` : le compte est celui de la personne, pas celui qu'on lui partage. */
export function EnvoisDuCompte({ compte, leMien }: { compte: Pick<AccountView, "id" | "connector">; leMien: boolean }) {
  const [lecture, setLecture] = useState<Lecture>({ envois: [], suite: null, lu: false, enCours: false, erreur: null })
  const { envois, suite, lu, enCours, erreur } = lecture

  async function lire() {
    // Jamais `disabled` pendant la lecture : un bouton désactivé perd le focus.
    if (enCours) return
    setLecture((avant) => ({ ...avant, enCours: true, erreur: null }))
    const curseur = suite === null ? "" : `?cursor=${encodeURIComponent(suite)}`
    const reponse = await appelerPlateforme<SendsPage>({ methode: "GET", ressource: `connector-sends/${encodeURIComponent(compte.connector)}${curseur}` })
    setLecture((avant) =>
      reponse.erreur
        ? { ...avant, enCours: false, erreur: messageDErreur(reponse.erreur) }
        : { envois: [...avant.envois, ...reponse.data.sends], suite: reponse.data.nextCursor, lu: true, enCours: false, erreur: null },
    )
  }

  return (
    <>
      <p className="oto-caption">{`Les messages que votre assistant IA a envoyés, ou essayé d'envoyer, depuis ${leMien ? "votre" : "ce"} compte, sans leur texte. Liste visible de vous seul dans le Service ; chaque ligne s'efface après ${SENDS_KEPT_DAYS} jours.`}</p>
      {envois.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Envois">
          {envois.map((envoi) => (
            <li key={envoi.id} className="oto-caption">
              {ligneDEnvoi(envoi, compte)}
            </li>
          ))}
        </ul>
      )}
      {lu && envois.length === 0 && <p className="oto-caption">Aucun envoi.</p>}
      {erreur && <Alert tone="fail" title={erreur} />}
      {(!lu || suite !== null) && (
        <div className="flex">
          <Button variant="secondary" size="sm" aria-busy={enCours} onClick={() => void lire()}>
            {lu ? "Voir plus" : "Voir les envois"}
          </Button>
        </div>
      )}
    </>
  )
}
