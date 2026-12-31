// Les sources d'une page telles que `read` les sert (`docs/conception/sources-d-une-page.md` § Lire) : une ligne de l'en-tête,
// chaque source dans la forme qui la réécrit, et les champs de la réponse. Fonctions pures, sur des sources déjà jugées
// (`readableSources`) : ce que l'appelant ne lit pas n'y est qu'un nombre. Sans lui, `read` ne montrerait pas d'où vient une page.
import { renderSource, type Source } from "../../schemas/sources"
import { formatCount } from "./document"
import type { CitedSources } from "./sources"

/** Une source en champs : son genre, sa cible, son nom (le libellé, sinon le nom du jour) et sa date, quand elle en a. */
function sourceView({ target, label, date }: Source): Record<string, unknown> {
  const named = { ...(label === null ? {} : { name: label }), ...(date === null ? {} : { date }) }
  if (target.kind === "page") return { kind: target.kind, path: target.path, ...(target.key === null ? {} : { key: target.key }), ...named }
  return { kind: target.kind, ...(target.kind === "file" ? { file: target.id } : { url: target.url }), ...named }
}

/** « sources (3): [[…]] (2026-12-10) · https://… · 1 not accessible to you », et ses champs ; rien pour une page sans source. */
export function sourcesHeader({ sources, hidden }: CitedSources): { lines: string[]; data: Record<string, unknown> } {
  const total = sources.length + hidden
  if (total === 0) return { lines: [], data: {} }
  const entries = [...sources.map(({ source }) => renderSource(source)), ...(hidden > 0 ? [`${formatCount(hidden)} not accessible to you`] : [])]
  return { lines: [`sources (${formatCount(total)}): ${entries.join(" · ")}`], data: { sources: sources.map(({ source }) => sourceView(source)), sources_total: total, sources_hidden: hidden } }
}
