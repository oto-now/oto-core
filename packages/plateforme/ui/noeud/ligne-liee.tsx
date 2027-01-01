// Une ligne de liens du pied d'un contenu : le glyphe de son genre, son nom en lien, sa note. À part de `pied-du-noeud.tsx`, qui
// la rend au serveur : l'îlot `citants-suivants.tsx` rend les mêmes lignes dans le navigateur. Sans directive.
import type { LienDeLHote } from "../arbre/navigateur-d-arbre"
import type { NatureDeNoeud } from "../arbre/types"
import { LIEN } from "../components/classes"
import type { LienDuRail } from "../hote/navigation"
import { GlypheDeNature } from "./glyphes"

/** Le lien de l'hôte : reçu par props au serveur, lu par `useHote` dans l'îlot. */
type LienDUneLigne = LienDeLHote | LienDuRail | "a"

/** Une ligne du pied ou du popover des liens : `href` nul, un contenu cité introuvable, lu en texte, sa note dessous. */
export type LigneLiee = { chemin: string; nom: string; nature: NatureDeNoeud; href: string | null; note?: string }

/** Le nom d'une ligne : sur une ligne, coupé par « … », entier au survol et pour un lecteur d'écran. */
function NomDeLaLigne({ ligne, Lien }: { ligne: LigneLiee; Lien: LienDUneLigne }) {
  const nom = (
    <span className="oto-node-foot-name" title={ligne.nom}>
      {ligne.nom}
    </span>
  )
  return ligne.href === null ? (
    nom
  ) : (
    <Lien href={ligne.href} className={LIEN}>
      {nom}
    </Lien>
  )
}

export function Ligne({ ligne, Lien, suite }: { ligne: LigneLiee; Lien: LienDUneLigne; suite?: boolean }) {
  return (
    <li className="oto-node-foot-item" data-suite={suite ? "" : undefined} data-note={ligne.note ? "" : undefined}>
      <GlypheDeNature nature={ligne.nature} />
      {ligne.note ? (
        // La note sous le nom, chacun sur sa ligne : le nom d'un contenu introuvable est son chemin, souvent long.
        <span className="oto-node-foot-text">
          <NomDeLaLigne ligne={ligne} Lien={Lien} />
          <span className="oto-caption">{ligne.note}</span>
        </span>
      ) : (
        <NomDeLaLigne ligne={ligne} Lien={Lien} />
      )}
    </li>
  )
}
