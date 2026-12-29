// Le rappel d'un compte branché qui sert sans l'accord de sa personne au texte courant de l'hôte (`termsPending`,
// `connecteurs-et-comptes.md` § Texte à accepter) : rien n'est bloqué, et la page de connexion prend l'accord sans
// reconnecter. Montré à cette personne seule, en tête du détail.
import { LIEN } from "../../components/classes"
import { Alert } from "../../ds/react/primitives"

/** La phrase courte de la liste. */
export const TEXTE_A_ACCEPTER = "Un texte est à accepter."

export function TexteAAccepter({ connecteur, outil }: { connecteur: string; outil: string }) {
  return (
    <Alert
      tone="review"
      title={`Un texte est à accepter pour votre compte ${outil}`}
      actions={
        <a className={LIEN} href={`/connect/${encodeURIComponent(connecteur)}?space=me`}>
          Lire et accepter
        </a>
      }
    >
      Votre compte continue de servir, et vous n&apos;aurez rien à reconnecter.
    </Alert>
  )
}
