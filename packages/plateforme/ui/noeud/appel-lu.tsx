// Un bloc `call` déjà écrit, lu (M59, HN-M59-1 ; #270) : « Appel de <fonction> » sur sa ligne, la fonction en code, et ses
// arguments, tels qu'ils sont, repliés sous « Détail pour l'assistant », comme le code d'un diagramme (« Voir le code »,
// `diagramme-mermaid.tsx`) ; sans argument, la ligne seule. Jamais exécuté par l'écran, son texte jamais lu en balisage.
// Sans directive : monté par `RenduDUnBloc`, lecture et éditeur au repos. Hors de `rendu-des-blocs.tsx`, qui atteignait
// sa borne de lignes ; le cadre du code reste le sien (`code`).
import type { ReactNode } from "react"
import { RepliDiscret } from "../components/repli-discret"
import { ReaderParagraph } from "../ds/react/reader"
import { DETAIL_D_UN_APPEL, titreDUnAppel } from "../procedure/libelles"

type AppelLuProps = {
  id?: string
  data: Record<string, unknown>
  /** Le cadre du code des arguments, celui d'un bloc `code` (`Preformate` de `rendu-des-blocs.tsx`). */
  code: (legende: string, texte: string) => ReactNode
}

export function AppelLu({ id, data, code }: AppelLuProps) {
  const { debut, fonction, detail } = titreDUnAppel(data)
  const titre = (
    <ReaderParagraph id={detail === null ? id : undefined}>
      {debut}
      <code className="oto-mono">{fonction}</code>
    </ReaderParagraph>
  )
  if (detail === null) return titre
  return (
    // L'écart après un bloc, celui de ses voisins (`APRES` de `rendu-des-blocs.tsx`), comme un diagramme.
    <div id={id} className="mb-3.5">
      {titre}
      <RepliDiscret resume={DETAIL_D_UN_APPEL}>{code(fonction, detail)}</RepliDiscret>
    </div>
  )
}
