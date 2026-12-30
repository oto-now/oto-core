// Le rappel d'un compte branché qui sert sans l'accord de sa personne au texte courant de l'hôte (`termsPending`,
// `connecteurs-et-comptes.md` § Texte à accepter) : rien n'est bloqué, et la page de connexion prend l'accord sans
// reconnecter. Montré à cette personne seule, en tête du détail.
import { LIEN } from "../../components/classes"
import { Alert } from "../../ds/react/primitives"

/** La phrase courte de la liste. */
export const TEXTE_A_ACCEPTER = "Un texte est à accepter."

/** L'adresse de la page de connexion où le texte s'accepte : pour soi, ou pour un compte nommé, dont elle prend la clé. */
export function pageDeLAccord(connecteur: string, { acces, compte }: { acces?: string; compte?: string }): string {
  const parametres = new URLSearchParams({ ...(compte ? {} : { space: "me" }), ...(acces !== undefined ? { access: acces } : {}), ...(compte ? { account_id: compte } : {}) })
  return `/connect/${encodeURIComponent(connecteur)}?${parametres.toString()}`
}

/** `partageRetenu` : un compte rattaché ; ses partages en place continuent, il ne s'ouvre pas davantage. */
export function TexteAAccepter({ connecteur, acces, outil, partageRetenu }: { connecteur: string; acces?: string; outil: string; partageRetenu: boolean }) {
  return (
    <Alert
      tone="review"
      title={`Un texte est à accepter pour votre compte ${outil}`}
      actions={
        <a className={LIEN} href={pageDeLAccord(connecteur, { acces })}>
          Lire et accepter
        </a>
      }
    >
      Votre compte continue de servir, et vous n&apos;aurez rien à reconnecter.
      {partageRetenu && <span className="block">Tant que ce texte n&apos;est pas accepté et ses partages confirmés, il ne se partage pas davantage ; vous pouvez retirer un partage.</span>}
    </Alert>
  )
}
