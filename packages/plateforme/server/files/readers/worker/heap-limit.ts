// La borne du tas d'un worker face à l'option de l'hôte (`lecture-des-fichiers.md` § Le lecteur du tableur) : quand le
// serveur tourne avec `--max-old-space-size` (ligne de commande ou `NODE_OPTIONS`), V8 donne cette valeur à tout isolat
// qui naît, et le `resourceLimits` du worker ne compte plus. V8 lit l'option à la naissance de l'isolat, jamais après :
// elle est posée à la borne du worker le temps de son lancement, puis rendue à la valeur de l'hôte. Le tas du serveur,
// déjà né, garde le sien. `execArgv` et `env` d'un worker n'y peuvent rien : Node refuse l'option dans le premier et ne
// la lit pas dans le second. Sans lui, la borne ne tiendrait pas.
import { getHeapStatistics, setFlagsFromString } from "node:v8"

const MB = 1_048_576

/** L'option de l'hôte, sous ses deux écritures, en mégaoctets ou en part de la mémoire. */
const OPTION = /^--max[-_]old[-_]space[-_]size([-_]percentage)?=(\d+)$/u

/**
 * L'ancienne génération que l'hôte a fixée, en mégaoctets, `null` sans option. La dernière écriture l'emporte, la ligne de
 * commande sur `NODE_OPTIONS`, comme pour Node ; une part se lit au tas que le serveur a reçu.
 */
export function hostOldSpaceMb(options: readonly string[] = [...(process.env.NODE_OPTIONS ?? "").split(/[\s"]+/u), ...process.execArgv]): number | null {
  const last = options.map((option) => OPTION.exec(option)).findLast((found) => found !== null)
  if (!last) return null
  return last[1] === undefined ? Number(last[2]) : Math.floor(getHeapStatistics().heap_size_limit / MB)
}

const setOldSpace = (megabytes: number) => setFlagsFromString(`--max-old-space-size=${megabytes}`)

/** Les workers lancés dont l'isolat n'est pas né : la valeur de l'hôte ne revient qu'après le dernier. */
let launching = 0

/**
 * À appeler juste avant `new Worker` : l'isolat qui naît prend `megabytes` d'ancienne génération au plus. Rend de quoi
 * remettre la valeur de l'hôte, à appeler quand le worker est né ou n'a pas pu naître, une fois ou plus. Rien à faire
 * sans option (`resourceLimits` tient), ni quand celle de l'hôte est déjà plus basse.
 */
export function boundNextHeap(megabytes: number): () => void {
  const host = hostOldSpaceMb()
  if (host === null || host <= megabytes) return () => {}
  launching++
  setOldSpace(megabytes)
  let held = true
  return () => {
    if (!held) return
    held = false
    launching--
    if (launching === 0) setOldSpace(host)
  }
}
