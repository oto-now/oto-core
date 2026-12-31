// La rangée « Sources » sous le titre d'un contenu (`docs/conception/sources-d-une-page.md` § Lire) : chaque source ouvre
// sa page, son fichier ou son adresse, avec sa date ; celles que la personne ne lit pas tiennent en une mention, leur
// nombre seul. Lue avec les liens du nœud, sous son propre `<Suspense>` : rien en attendant, rien sans source, rien si la
// lecture échoue (le pied la dit). Server Component. Sans lui, l'écran ne dit pas d'où vient une page.
import { Suspense, use, type ReactNode } from "react"
import { File } from "@phosphor-icons/react/dist/ssr/File"
import { Globe } from "@phosphor-icons/react/dist/ssr/Globe"
import type { TreeNode } from "../../schemas"
import { filePath } from "../../schemas/files"
import type { Resultat } from "../api/resultat"
import type { LienDeLHote } from "../arbre/navigateur-d-arbre"
import { LIEN } from "../components/classes"
import { Icon } from "../ds/react/icon"
import { dateLisible } from "../format/dates"
import { adresseSansIdentifiants, libelleDUneAdresse, titreDuLien } from "./en-ligne"
import { GlypheDeNature } from "./glyphes"
import { SOURCES } from "./libelles"
import { ciblesDesLiens, estObjet, naturesParChemin, nombre, texte, type NomsDesContextes } from "./sous-pages"

type SourceLue = { nom: string | null; date: string | null } & ({ genre: "page"; chemin: string; cle: string | null } | { genre: "fichier"; id: string } | { genre: "adresse"; adresse: string })

/** Une source servie, lue champ par champ ; une forme inconnue ne se montre pas. */
function sourceDe(servie: Record<string, unknown>): SourceLue[] {
  const commun = { nom: texte(servie.name), date: texte(servie.date) }
  const [chemin, id, adresse] = [texte(servie.path), texte(servie.file), texte(servie.url)]
  if (servie.kind === "page" && chemin) return [{ genre: "page", chemin, cle: texte(servie.key), ...commun }]
  if (servie.kind === "file" && id) return [{ genre: "fichier", id, ...commun }]
  if (servie.kind === "url" && adresse) return [{ genre: "adresse", adresse, ...commun }]
  return []
}

type RangeeProps = {
  lecture: Promise<Resultat<Record<string, unknown>>>
  /** L'arbre visible : le genre d'une page citée ; `null` si sa lecture a échoué. */
  arbre: { tree: readonly TreeNode[]; truncated: boolean } | null
  contextes: NomsDesContextes
  Lien: LienDeLHote
  hrefDuChemin: (chemin: string) => string
}

/** Une source : son glyphe, son nom sur une ligne coupé par « … » et entier au survol, sa date. */
function Source({ glyphe, date, children }: { glyphe: ReactNode; date: string | null; children: ReactNode }) {
  return (
    <li className="oto-node-foot-item">
      {glyphe}
      {children}
      {date !== null && (
        <time dateTime={date} className="oto-caption">
          {dateLisible(date) ?? date}
        </time>
      )}
    </li>
  )
}

const nomCoupe = (nom: string, entier = nom) => (
  <span className="oto-node-foot-name" title={entier}>
    {nom}
  </span>
)

function SourcesLues({ lecture, arbre, contextes, Lien, hrefDuChemin }: RangeeProps) {
  const lu = use(lecture)
  if (lu.error !== undefined) return null
  const sources = (Array.isArray(lu.data.sources) ? lu.data.sources : []).filter(estObjet).flatMap(sourceDe)
  const cachees = nombre(lu.data.sources_hidden, 0)
  if (sources.length + cachees === 0) return null
  const natures = naturesParChemin(arbre?.tree ?? null)
  // Un Contexte sans libellé se nomme comme ailleurs à l'écran, un libellé écrit reste (`titreDuLien`).
  const cibles = ciblesDesLiens(arbre, sources.flatMap((source) => (source.genre === "page" ? [source.chemin] : [])), contextes)
  return (
    <section className="oto-node-sources" aria-label={SOURCES.titre}>
      <h2 className="oto-group-title">{SOURCES.titre}</h2>
      <ul className="oto-node-sources-list" aria-label={SOURCES.titre}>
        {sources.map((source) => {
          if (source.genre === "page") {
            const { chemin, cle, nom } = source
            const href = `${hrefDuChemin(chemin)}${cle === null ? "" : `#${encodeURIComponent(cle)}`}`
            return (
              <Source key={href} glyphe={<GlypheDeNature nature={natures.get(chemin) ?? "page"} />} date={source.date}>
                <Lien href={href} className={LIEN}>
                  {nomCoupe(titreDuLien({ chemin, libelle: nom ?? "" }, cibles))}
                </Lien>
              </Source>
            )
          }
          if (source.genre === "fichier") {
            // Comme « Voir » d'un fichier joint : ce que le navigateur affiche s'ouvre, le reste se télécharge.
            const href = `${filePath(source.id)}?disposition=inline`
            return (
              <Source key={href} glyphe={<Icon as={File} size="xs" />} date={source.date}>
                <a href={href} target="_blank" rel="noopener noreferrer" className={LIEN}>
                  {nomCoupe(source.nom ?? source.id)}
                </a>
              </Source>
            )
          }
          const { adresse, nom } = source
          const entiere = adresseSansIdentifiants(adresse)
          return (
            <Source key={adresse} glyphe={<Icon as={Globe} size="xs" />} date={source.date}>
              <a href={adresse} aria-label={nom === null ? entiere : undefined} target="_blank" rel="noopener noreferrer nofollow" className={LIEN}>
                {nomCoupe(nom ?? libelleDUneAdresse(adresse), nom === null ? entiere : `${nom} (${entiere})`)}
              </a>
            </Source>
          )
        })}
        {cachees > 0 && <li className="oto-caption">{SOURCES.nonAccessibles(cachees)}</li>}
      </ul>
    </section>
  )
}

export function RangeeDesSources(props: RangeeProps) {
  return (
    <Suspense fallback={null}>
      <SourcesLues {...props} />
    </Suspense>
  )
}
