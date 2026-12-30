// Les problèmes d'une place du brouillon : une phrase par problème, et le message technique du service replié dessous, pour
// qui doit le transmettre. Tout est rendu en texte : une partie vient du document importé. Sans ce module, chaque place
// redirait la même liste.
import type { ConnectorProblem } from "../../../../schemas"
import { Alert } from "../../../ds/react/primitives"
import { phraseDuProbleme } from "./phrases"

/** Les phrases d'une place, sans répétition, en une seule ligne : l'erreur d'un champ. */
export function erreurDe(problemes: readonly ConnectorProblem[], place: RegExp): string | undefined {
  const phrases = new Set(problemes.filter(({ path }) => place.test(path)).map(phraseDuProbleme))
  return phrases.size > 0 ? [...phrases].join(" ") : undefined
}

export function Problemes({ problemes, titre }: { problemes: readonly ConnectorProblem[]; titre: string }) {
  if (problemes.length === 0) return null
  const phrases = [...new Set(problemes.map(phraseDuProbleme))]
  const techniques = problemes.filter(({ message }) => message !== "")
  return (
    <div className="flex flex-col gap-1">
      <Alert tone="review" title={titre}>
        {phrases.join(" ")}
      </Alert>
      {techniques.length > 0 && (
        <details className="oto-caption">
          <summary className="focus-visible:ring-2 focus-visible:ring-ink">Détail technique</summary>
          <ul className="flex flex-col gap-1 pt-1">
            {techniques.map(({ code, path, message }) => (
              <li key={`${code} ${path} ${message}`} className="break-words font-mono">{`${path ? `${path} : ` : ""}${message}`}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
