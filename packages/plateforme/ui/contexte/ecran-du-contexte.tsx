// L'écran « Contexte » (E11-S10, lot e, AC-e2) : ce que lit l'assistant de la personne, ouvert par le menu du compte
// (`portage-ecrans.md § 0`) ; l'en-tête, puis la vue (`ContexteServi`), montée telle quelle. Server Component ; les
// quatre états (`portage-ecrans.md § 4`) : la vue, l'échec de la lecture de l'identité (« Réessayer »), le
// chargement ; la vue dit elle-même une partie vide. Sans lui, la route n'aurait ni en-tête du paquet ni chargement.
// E11-S15 (AC-a8) : sous le titre, « À quoi sert cette page » explique le contexte ; replié (#270, décidé par JB).
// 1.8.0 : quand l'hôte le demande (`test`), « Tester une demande » en tête, ce que le routage en fait, et le texte exact
// envoyé à l'assistant en bas (`test-d-une-demande.tsx`).
import { Info } from "@phosphor-icons/react/dist/ssr/Info"
import type { Resultat } from "../api/resultat"
import type { LienDeLHote } from "../arbre/navigateur-d-arbre"
import { ErreurDeLecture } from "../components/erreur-de-lecture"
import { RepliDiscret } from "../components/repli-discret"
import { AnimatedIcon, Icon } from "../ds/react/icon"
import { LinkedContent } from "../ds/react/linked-content"
import { ScreenHeader } from "../ds/react/screen-header"
import { Skeleton } from "../ds/react/skeleton"
import { ContexteServi, type DonneesDuContexteServi } from "./contexte-servi"
import { ANNEXES, CONTEXTE_SERVI, EXPLICATION_DU_CONTEXTE } from "./libelles"
import { RoutageDeLaDemande, TesterUneDemande, TexteExact } from "./test-d-une-demande"

export type EcranDuContexteProps = {
  /** Ce que la page a lu ; `{ error }` quand l'identité n'a pas pu l'être. */
  resultat: Resultat<DonneesDuContexteServi>
  Lien: LienDeLHote
  /** Le préfixe des pages de l'arbre (« /n/ ») : les liens de l'éditeur et des listes servies. */
  prefixeDesPages: string
  /** L'adresse de l'écran (`/context`), pour « Réessayer ». */
  ici: string
  /**
   * « Tester une demande » : l'hôte qui lit le paramètre `q` de l'adresse (`contextRequestQuerySchema`) et le passe à
   * `previewContext` le dit ici, avec la demande testée s'il y en a une ; absent, l'écran ne montre ni le champ ni le
   * texte exact.
   */
  test?: { demande?: string }
}

/**
 * « À quoi sert cette page » (E11-S15, AC-a8) : ce qu'est le contexte et quand l'assistant le lit, puis, sous « En savoir
 * plus », son changement en cours de conversation et son ordre ; sans lui, la vue montre des parties sans dire ce
 * qu'elles sont. #270 (option C de JB) : tout replié, avec ou sans demande testée.
 */
function Explication() {
  const { ceQuEst, publication, enSavoirPlus, pendantUneConversation, ordre, etapes, plafond } = EXPLICATION_DU_CONTEXTE
  return (
    // Un `<details>` a le rôle `group` sans nom propre : il prend celui de son titre.
    <LinkedContent aria-label={ANNEXES.titre} title={ANNEXES.titre} icon={<AnimatedIcon as={Info} size="xs" />}>
      <div className="flex flex-col gap-2 text-sm text-ink">
        <p>{ceQuEst}</p>
        <p>{publication}</p>
        {/* Un texte de plus, pas un second encart. */}
        <RepliDiscret resume={enSavoirPlus}>
          <div className="flex flex-col gap-2">
            <p>{pendantUneConversation}</p>
            <p>{ordre}</p>
            <ol className="list-decimal space-y-1 ps-6">
              {etapes.map((etape) => (
                <li key={etape}>{etape}</li>
              ))}
            </ol>
            <p>{plafond}</p>
          </div>
        </RepliDiscret>
      </div>
    </LinkedContent>
  )
}

export function EcranDuContexte({ resultat, Lien, prefixeDesPages, ici, test }: EcranDuContexteProps) {
  const demande = test?.demande
  const apercu = resultat.data?.apercu.data
  return (
    <>
      <ScreenHeader title={CONTEXTE_SERVI.titre} icon={<Icon as={Info} size="sm" />} />
      {/* L'encart dans la colonne de la vue, jamais en frère au niveau de l'écran : là, `.oto-content > *` le centrait
          par sa marge `auto`, que `.oto-linked { margin: 0 }`, chargée après, efface (portage-ecrans.md § 0). */}
      <div className="flex flex-col gap-5">
        {test && <TesterUneDemande ici={ici} demande={demande} Lien={Lien} />}
        <Explication />
        {resultat.error !== undefined ? (
          <ErreurDeLecture message={resultat.error} href={ici} Lien={Lien} />
        ) : (
          <>
            {demande !== undefined && apercu && <RoutageDeLaDemande apercu={apercu} prefixeDesPages={prefixeDesPages} Lien={Lien} />}
            <ContexteServi donnees={resultat.data} Lien={Lien} prefixeDesPages={prefixeDesPages} ici={ici} />
            {test && apercu && <TexteExact apercu={apercu} ouvert={demande !== undefined} />}
          </>
        )}
      </div>
    </>
  )
}

/** Le chargement, que l'hôte passe en `fallback` de son `<Suspense>` : le conteneur parle, les rectangles se taisent. */
export function EcranDuContexteChargement() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-3">
      <span className="oto-sr-only">{CONTEXTE_SERVI.chargement}</span>
      <Skeleton shape="text" width="20%" />
      <Skeleton shape="card" />
      <Skeleton shape="card" />
    </div>
  )
}
