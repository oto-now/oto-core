// Les sources d'une page telles que `read` les sert (`docs/conception/sources-d-une-page.md` § Lire) : une ligne de l'en-tête,
// chaque source dans la forme qui la réécrit, et les champs de la réponse. Fonctions pures, sur des sources déjà jugées
// (`readableSources`) : ce que l'appelant ne lit pas n'y est qu'un nombre. Sans lui, `read` ne montrerait pas d'où vient une page.
import type { SourceView } from "../../schemas/node-gestures"
import { renderSource, type Source } from "../../schemas/sources"
import { formatCount } from "./document"
import type { CitedSources } from "./sources"

/** Une source en champs : son genre, sa cible, son nom (le libellé, sinon le nom du jour) et sa date, quand elle en a. */
function sourceView({ target, label, date }: Source): SourceView {
  const named = { ...(label === null ? {} : { name: label }), ...(date === null ? {} : { date }) }
  if (target.kind === "page") return { kind: target.kind, path: target.path, ...(target.key === null ? {} : { key: target.key }), ...named }
  return target.kind === "file" ? { kind: target.kind, file: target.id, ...named } : { kind: target.kind, url: target.url, ...named }
}

/** Les champs des sources, pour `read` et pour l'écran ; rien pour une page sans source. */
export function sourcesFields({ sources, hidden }: CitedSources): { sources?: SourceView[]; sources_total?: number; sources_hidden?: number } {
  const total = sources.length + hidden
  return total === 0 ? {} : { sources: sources.map(({ source }) => sourceView(source)), sources_total: total, sources_hidden: hidden }
}

/** « sources (3): [[…]] (2026-12-10) · https://… · 1 not accessible to you », et ses champs ; rien pour une page sans source. */
export function sourcesHeader(cited: CitedSources): { lines: string[]; data: Record<string, unknown> } {
  const { sources, hidden } = cited
  const total = sources.length + hidden
  if (total === 0) return { lines: [], data: {} }
  const entries = [...sources.map(({ source }) => renderSource(source)), ...(hidden > 0 ? [`${formatCount(hidden)} not accessible to you`] : [])]
  return { lines: [`sources (${formatCount(total)}): ${entries.join(" · ")}`], data: sourcesFields(cited) }
}
