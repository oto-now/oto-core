// Ce que le modèle recevra (E05-S04, AC12 ; P39 ; E05-S09, partie c1) : les blocs servis dans leur ordre (nom,
// taille, état), le Contexte ouvert marqué, puis le total du texte que `context` servirait à la personne, sur
// le budget. Calculé par `previewContext` sans phrase (E03-S08) : même moteur et même rendu que `context`,
// aucun `ctx` émis ni journal ; l'écran ne recompose rien. Server Component. Sans lui, personne ne sait ce
// que son assistant lit de ce Contexte.
//
// 2026-10-20 (décidé par JB) : `whole` porte le poids sans plafond que lit la jauge du budget (`JaugeDuBudget`), montée tout
// en bas de la colonne par l'hôte ; elle reprend les chiffres qu'E05-S13 avait retirés.
//
// E05-S11 (retour 4 de JB, AC-9 à AC-11) : « Voici ce que votre agent va lire », « Ordre de lecture », le
// total en dernière ligne ; le texte servi replié part (il se lit dans la vue « Contexte » de l'accueil), et
// chaque ligne y mène, ouverte sur la même partie (`/context#<ancre>`, E11-S10). E05-S13 (retour 7, AC-13) : plus
// aucun chiffre (taille, état, total), ni note des versions, ni légende visible. E11-S10 (AC-g1, AC-g2) : ni titre
// visible, le nom accessible gardé, ni « Règles Oto » (le bloc `code`).
//
// Porté d'oto-frontend (`contexte/annexes-du-contexte.tsx`, DS `context.jsx` `NotePanel`, `LayerStack`,
// `LayerLink`) : les couches empilées et leur poids, la couche regardée marquée (`data-here`,
// `aria-current`), chaque couche un lien. Changé : le poids se compte en caractères, la mesure du budget,
// chaque couche dit son état. Repris d'Oto (`capabilities/agent_context.py` l. 1-17, 44-52) : « exactement ce
// que son Claude reçoit », mesuré par couche, dans l'ordre d'injection ; retiré : la notice, la toolbox, les
// déroulés. Refonte #216 : une liste simple, celle du pied (`.oto-node-foot-list`), ni note encadrée (`NotePanel`) ni
// carte par couche (`LayerLink`) ; la couche ouverte se marque par « (cette page) » en demi-gras et `aria-current`.
// Retours de JB du 03/12/2026 : une liste ordonnée, chaque couche précédée de son rang (sans trou, « Règles Oto » ôté),
// sur trois colonnes remplies l'une après l'autre dès 768 px ; chaque nom sur une ligne, entier au survol.
import type { Resultat } from "../api/resultat"
import type { LienDeLHote } from "../arbre/navigateur-d-arbre"
import { LIEN } from "../components/classes"
import { ErreurDeLecture } from "../components/erreur-de-lecture"
import { APERCU_DU_CONTEXTE, nomDuBloc, type EquipesNommees } from "./libelles"
import { ancreDeLaPartie } from "./parties-du-contexte"

/**
 * Ce que `previewContext` rend et que l'aperçu lit (E03-S08, AC8). La forme servie (`ContextPreview`)
 * vit dans `server/`, que `ui/` n'importe pas ; tsc la confronte à celle-ci sur la page de l'hôte.
 */
export type DonneesDeLApercu = {
  text: string
  /**
   * `head` (E05-S12, AC-4) : les caractères de la tête d'une partie de Contexte (en-tête, faits, connecteurs),
   * 0 ailleurs ; facultatif comme au moteur (HN-E05S12-A1), lu `head ?? 0`.
   */
  blocks: readonly { name: string; chars: number; status: string; path: string | null; head?: number }[]
  budget: number
  /** Le poids sans plafond de chaque bloc et leur total (`WholeWeights`, 2026-10-20) : la jauge du budget ; absent d'un hôte qui ne le sert pas. */
  whole?: { total: number; blocks: readonly { name: string; chars: number }[] }
  /**
   * Le vrai pire cas d'une demande (`WorstCase`, 2026-12-14) : les trois Contextes d'équipe les plus lourds en entier, les autres
   * en résumé (`summarised`) ; la première ligne de la jauge. Absent d'un hôte qui ne le sert pas : la jauge lit `whole`.
   */
  worst?: { total: number; blocks: readonly { name: string; chars: number }[]; summarised: readonly string[] }
  /** Ce que le routage a trouvé pour la demande testée (`ContextPreview`) : la procédure décidée, puis les candidates ; absents d'un hôte qui ne les sert pas. */
  served?: { path: string; score: number } | null
  /** `words` : les mots de la demande trouvés dans le titre ou le résumé, pour l'auteur (le texte servi ne les porte pas). */
  candidates?: readonly { path: string; title: string; score: number; words?: readonly string[] }[]
  /** Les pages et tableaux proches de la demande testée, avec leur score et leurs mots en commun ; absents d'un hôte qui ne les sert pas. */
  related?: readonly { path: string; title: string; kind: string; score: number; words: readonly string[] }[]
}

type ApercuDuContexteProps = {
  apercu: Resultat<DonneesDeLApercu>
  cheminCourant: string
  equipes: EquipesNommees
  /** L'adresse de la vue « Contexte » (`/context`) : chaque ligne y mène, à son ancre. */
  hrefDuContexteServi: string
  /** L'adresse de la page, pour « Réessayer ». */
  ici: string
  Lien: LienDeLHote
}

type CouchesProps = Pick<ApercuDuContexteProps, "cheminCourant" | "equipes" | "hrefDuContexteServi" | "Lien"> & { apercu: DonneesDeLApercu }

/**
 * Les couches servies, dans l'ordre, chacune son rang puis un lien vers sa partie ; le Contexte ouvert marqué. Sans
 * taille ni état (E05-S13, AC-13) ; « Ordre de lecture » reste le nom accessible de la liste. Sans « Règles Oto »
 * (E11-S10, AC-g2) : les rangs se suivent sans trou, chaque ligne garde l'ancre de son rang d'origine.
 */
function Couches({ apercu, cheminCourant, equipes, hrefDuContexteServi, Lien }: CouchesProps) {
  // Un bloc servi n'a pas d'identité propre : son rang dans l'ordre servi, que rien ne réordonne.
  const lues = apercu.blocks.map((bloc, rang) => ({ bloc, rang })).filter(({ bloc }) => bloc.name !== "code")
  return (
    <ol className="oto-node-foot-list oto-reading-order" aria-label={APERCU_DU_CONTEXTE.legende}>
      {lues.map(({ bloc, rang }, place) => {
        // Par le nom, le chemin du Contexte même quand il n'est pas servi (brouillon, vide : E05-S12, AC-8).
        const ici = bloc.name === cheminCourant
        const nom = nomDuBloc(bloc, equipes)
        return (
          <li key={rang} className="oto-node-foot-item">
            {/* Le rang se lit à l'œil ; la liste ordonnée le dit déjà au lecteur d'écran. */}
            <span className="oto-reading-rank" aria-hidden="true">
              {place + 1}
            </span>
            <Lien href={`${hrefDuContexteServi}#${ancreDeLaPartie(bloc, rang)}`} className={LIEN} aria-current={ici ? "page" : undefined}>
              <span className="oto-node-foot-name" title={ici ? `${nom} ${APERCU_DU_CONTEXTE.ceContexte}` : nom}>
                {nom}
              </span>
              {/* Le Contexte ouvert se marque par ces seuls mots, en demi-gras : ni fond ni bordure ; hors du nom, qui se coupe, pour rester lus. */}
              {ici && <span className="oto-node-foot-here"> {APERCU_DU_CONTEXTE.ceContexte}</span>}
            </Lien>
          </li>
        )
      })}
    </ol>
  )
}

export function ApercuDuContexte({ apercu, cheminCourant, equipes, hrefDuContexteServi, ici, Lien }: ApercuDuContexteProps) {
  if (apercu.error !== undefined) return <ErreurDeLecture titre={APERCU_DU_CONTEXTE.echec} message={apercu.error} href={ici} Lien={Lien} />
  return <Couches apercu={apercu.data} cheminCourant={cheminCourant} equipes={equipes} hrefDuContexteServi={hrefDuContexteServi} Lien={Lien} />
}
