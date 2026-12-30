// Ce qu'une fonction demande, sur sa carte : chaque paramètre, son type, s'il est obligatoire, sa description ; pour une
// fonction changée par le document, ceux qui sont ajoutés, retirés ou réécrits. Replié quand c'est long, mais annoncé. Sans
// lui, cocher une fonction se ferait sur son seul nom.
import { Tag } from "../../../ds/react/tag"
import { nombreDeParametres, parametresCompares, parametresDe, type Changement, type ParametreCompare } from "./parametres"
import { compte } from "./phrases"

const CHANGEMENTS: Readonly<Record<Changement, string>> = { ajoute: "Ajouté", retire: "Retiré", reecrit: "Réécrit" }
/** Au-delà, la liste arrive repliée. */
const LIGNES_OUVERTES = 4

/** « 6 paramètres », puis ce que le document y change. */
function annonce(entree: unknown, lignes: ParametreCompare[], change: boolean): string {
  const dits = (["ajoute", "retire", "reecrit"] as const).flatMap((changement) => {
    const nombre = lignes.filter((ligne) => ligne.changement === changement).length
    return nombre > 0 ? [compte(nombre, CHANGEMENTS[changement].toLowerCase())] : []
  })
  return [compte(nombreDeParametres(entree), "paramètre"), ...(dits.length > 0 ? dits : change ? ["aucun ne change"] : [])].join(" · ")
}

function Ligne({ ligne: { chemin, type, obligatoire, description, changement } }: { ligne: ParametreCompare }) {
  return (
    <li className="flex flex-col gap-0.5">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="break-all font-mono font-semibold text-ink">{chemin}</span>
        <span className="oto-caption break-words">{`${type}, ${obligatoire ? "obligatoire" : "facultatif"}`}</span>
        {changement && <Tag>{CHANGEMENTS[changement]}</Tag>}
      </span>
      {description && <span className="break-words text-ink">{description}</span>}
    </li>
  )
}

type ListeDesParametresProps = {
  nom: string
  entree: unknown
  /** Ce que la fonction servie attend, quand le document le change. */
  servie?: unknown
}

export function ListeDesParametres({ nom, entree, servie }: ListeDesParametresProps) {
  const change = servie !== undefined
  const lignes = change ? parametresCompares(servie, entree) : parametresDe(entree).map((ligne): ParametreCompare => ({ ...ligne, changement: null }))
  if (lignes.length === 0) return <p className="oto-caption">Aucun paramètre</p>
  const dit = annonce(entree, lignes, change)
  return (
    <details open={lignes.length <= LIGNES_OUVERTES} className="text-sm">
      <summary aria-label={`${dit} de ${nom}`} className="oto-caption focus-visible:ring-2 focus-visible:ring-ink">
        {dit}
      </summary>
      <ul className="flex flex-col gap-2 pt-2">
        {lignes.map((ligne) => (
          <Ligne key={`${ligne.chemin} ${ligne.changement ?? ""}`} ligne={ligne} />
        ))}
      </ul>
    </details>
  )
}
