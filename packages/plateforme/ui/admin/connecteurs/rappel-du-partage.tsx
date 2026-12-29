"use client"

// Le rappel de l'hôte avant de partager un compte personnel (`droits-d-acces.md` § Rappel avant un partage) : le service
// refuse la règle tant que la personne ne l'a pas confirmé (`needs_confirmation`, raison `sharing_notice`) et rend le texte
// au nom du bénéficiaire. Tout partage posé par l'écran Connecteurs passe ici : le détail, l'ajout, le retour du tiers.
import { useCallback, useState } from "react"
import { appelerPlateforme } from "../../api/client"
import { ConfirmDialog } from "../../ds/react/confirm-dialog"
import { Button } from "../../ds/react/primitives"

/** Montre un rappel et attend la réponse : `true`, partager. */
export type DemanderLeRappel = (texte: string) => Promise<boolean>

type Rappel = { texte: string; repondre: (oui: boolean) => void }

/** Le rappel en cours, à rendre (`RappelDuPartage`), et de quoi le poser. */
export function useRappelDuPartage() {
  const [rappel, setRappel] = useState<Rappel | null>(null)
  const demander = useCallback<DemanderLeRappel>(
    (texte) =>
      new Promise((resoudre) =>
        setRappel({
          texte,
          repondre: (oui) => {
            setRappel(null)
            resoudre(oui)
          },
        }),
      ),
    [],
  )
  return { rappel, demander }
}

/** Le texte du rappel que porte un refus ; `null` : un autre refus. */
function texteDuRappel(details: Readonly<Record<string, unknown>> | undefined): string | null {
  const notice = details?.reason === "sharing_notice" ? details.notice : null
  return typeof notice === "object" && notice !== null && "fr" in notice && typeof notice.fr === "string" ? notice.fr : null
}

/** Pose une règle de compte (`POST admin/account-rules`) ; un rappel de l'hôte se montre d'abord. `null` : la personne a renoncé. */
export async function poserLaRegle(corps: object, demander: DemanderLeRappel) {
  const poser = (confirme: object) => appelerPlateforme({ methode: "POST", ressource: "admin/account-rules", corps: { ...corps, ...confirme } })
  const reponse = await poser({})
  const texte = texteDuRappel(reponse.erreur?.details)
  if (texte === null) return reponse
  return (await demander(texte)) ? poser({ confirm: true }) : null
}

export function RappelDuPartage({ rappel }: { rappel: Rappel | null }) {
  if (rappel === null) return null
  return (
    <ConfirmDialog
      open
      role="alertdialog"
      aria-describedby="rappel-du-partage"
      title="Partager ce compte ?"
      size="md"
      onCancel={() => rappel.repondre(false)}
      footer={
        <>
          <Button variant="secondary" onClick={() => rappel.repondre(false)}>
            Annuler
          </Button>
          <Button variant="primary" onClick={() => rappel.repondre(true)}>
            Partager
          </Button>
        </>
      }
    >
      <p id="rappel-du-partage">{rappel.texte}</p>
    </ConfirmDialog>
  )
}
