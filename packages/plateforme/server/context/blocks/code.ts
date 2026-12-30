// Bloc 1 de `context` : le code `ctx` et la consigne de le repasser (H27), puis ce que le routage a
// trouvé pour la phrase (E03-S02) : la procédure servie et les autres candidats, ou les candidats entre
// lesquels l'assistant choisit (E11-S16, H37 amendée). Repris de la maquette
// (`mcp-test/src/proto/services/context.ts` l. 67-89) : lignes servies, candidats toujours visibles,
// refus de deviner ; retiré : la consigne unique « Ask the user which procedure they mean » (H37).
// E05-S12 (retour 2, AC-9, AC-10) : les règles de l'espace, entre la consigne du code et la ligne du routage.
// Repris d'Oto (`oto_mcp/capabilities/orgs/instructions.py`) : l'idée d'un texte de règles servi à l'agent ;
// retiré : un guide à lire d'abord, modifiable par organisation (architecture § 10) — ici une section fixe.
import { SERVED_RULES } from "../../../schemas"
import { catalogNames } from "../../catalog/registry"
import { boundedList } from "../../errors"
import { clip, MAX_TARGET_CHARS } from "../../journal"
import { PREFILTER, type Candidate, type RequestKind } from "../../routing"
import type { ContextBlock } from "../engine"
import { hintLines, type RoutingHints } from "../hints"
import { servedSentence } from "./contexts"

/**
 * « Règles Oto » (E05-S12, AC-9, AC-10, HN-E05S12-7, -8) : le texte de la story, mot pour mot, que JB peut
 * encore corriger ici seulement ; 1.4.3 : les pointeurs vers les références (`functions`, `help`, contrats, `table.schema`)
 * et les pièges qui coûtent le plus (titre qui déplace le chemin, `node.move`, `contexte`, outils sans préfixe) ; `<p>` devient le préfixe de l'organisation, rien d'autre ne varie. Sans
 * lui, l'assistant ne lit nulle part comment l'espace fonctionne (la notice n'est plus servie, § 10). E05-S13
 * (AC-16) : l'en-tête vient de `SERVED_RULES`, que l'écran relit. Une règle que la description d'un outil porte déjà
 * n'y est pas redite (`base_revision`, l'accord avant un envoi, la liste des six outils) ; d'une procédure, une ligne dit
 * ce qui la fait trouver (titre, résumé), le reste vient avec une demande d'en écrire une (`hints.ts`). Les outils de l'organisation :
 * un outil que rien ne nomme peut exister, `find` avant de dire non ; `<connect>` porte `connector.connect` quand l'hôte
 * le sert (`workspaceRules`). Exporté pour les tests qui le comptent. 03/11 (décidé avec JB) :
 * l'espace d'une création, ce qu'un membre lit et écrit par défaut, la question avant d'écrire là où d'autres lisent ;
 * 18/12 (décidé par Alexis) : un dossier du Privé peut être partagé, `read` le dit, `write` y attend l'accord.
 */
export const WORKSPACE_RULES = `${SERVED_RULES.title}
- Usual order: context, then find to locate, read to learn (a content, or the contract of a function), call or write to act, feedback when a tool, a procedure or an instruction was unclear, missing or wrong (for the platform's maintainers; then tell the user in one short sentence, without a reference number).
- In the middle of a task, when you need something the procedure you follow does not give (another team's content, another topic), run <p>_find before you answer or escalate.
- The organisation's tools (email, accounting, CRM…) are functions run with <p>_call: one not mentioned here may still exist, so search it with <p>_find before you say it cannot be done or search the web.<connect>
- Every content has a path (e.g. <team>/<page>) and a kind: page (text in blocks), table (rows, through <p>_call table.rows, table.aggregate and table.write), procedure (steps to follow, each call in a call block) or context (the sections below: already served, read one only when it says it was cut). Never put a procedure under a procedure: its sub-steps are pages under it, linked from its steps.
- Spaces: everyone, a team (<team>/...) or private (private/<handle>/), whose folders may be shared (<p>_read says with whom). A content created in a team's or a private folder joins it, and its share; anywhere else <p>_write keeps it private to you unless you pass space: "everyone". Before writing where others read, say who will see it and ask, unless the user or the procedure named the space; under a shared private folder, <p>_write waits for that approval.
- « Remember that… », « from now on… », « my instructions »: write the preference in private/<handle>/contexte with <p>_write, not in your memory, and say so.
- By default a member reads everyone's contents, writes in their teams' and manages their private ones; rules per content change it. A refusal says who to ask: never work around it.
- A content you can read can be commented without editing it, to ask, flag or suggest, or when a write is refused: <p>_call comment.add opens a thread on a block or on the whole page, or replies to one; @Full Name in the text notifies that reader. <p>_read of a page serves its open threads, each with the call to reply.
- In a text, [[path]] or [[path|title]] links to another content; name the tools without the organisation prefix (read, write, find, call), so the text stays right in another organisation.
- The procedures closest to the request are listed right after this part, the best match first when there is one: read the one that fits with <p>_read, then follow its steps in order; otherwise search, and ask the user when nothing fits.
- A procedure's title is the action in the words of those who ask for it (a verb and an object); its summary says what it does, then 3 to 5 ways people ask for it.
- <p>_read with path journal shows what was done, call by call: trust it over memory.
- Reference: <p>_read path functions lists every function (path <function>: its contract); path help is the platform guide (pages and blocks, tables, procedures, paths, import and export), one section at a time; read path write.procedure or write.table before writing one, and <p>_call table.schema before writing rows.
- Publishing a new title moves the path; to reorganise, <p>_call node.move, never recreate then trash: a moved or renamed content keeps its old path and its space: a private one stays private under a team's or everyone's folder unless node.move passes space: "destination" (ask first). contexte is the context page of the organisation, a team or your space: give no other page that name.
- Never invent a path, a figure or a result: read it, or say you could not.`

/** La fin de la règle des outils de l'organisation, quand l'hôte sert `connector.connect`. */
const CONNECT_RULE = " A tool not connected yet: <p>_call connector.connect gives the link where the user connects it."

/**
 * La section des règles pour l'organisation de préfixe `prefix` ; `address` (`orgAddress`, 2026-10-27, décision de JB) en
 * première règle, sous le titre : l'adresse d'Oto se lit avec les règles, pas en fin de texte. Sans adresse lisible
 * (l'aperçu, une origine illisible), les règles seules. `connector.connect` n'est cité que si l'hôte le sert
 * (`catalogNames`), comme dans les descriptions des outils : sinon l'assistant l'appellerait pour un refus.
 */
export function workspaceRules(prefix: string, address?: string | null): string {
  const connect = catalogNames().has("connector.connect") ? CONNECT_RULE : ""
  const rules = WORKSPACE_RULES.replace("<connect>", connect).replaceAll("<p>", prefix)
  if (!address) return rules
  const [title, ...rest] = rules.split("\n")
  return [title, `${SERVED_RULES.item}${address}`, ...rest].join("\n")
}

/**
 * L'accord porte sur ce qui dépasse la procédure demandée (fiche D99, M53) : ses propres étapes (réserver, écrire, rendre)
 * se suivent sans question, un envoi demande toujours l'accord.
 */
const APPROVAL = "the user's explicit approval before anything that sends, or that changes data beyond the steps of the procedure the user asked for"

/** Comment recopier un bloc `call` lu en appel (E03-S06, AC7, règle 8, N12) : `read` sert le bloc, pas son mode d'emploi. */
const callLine = (prefix: string) =>
  `Each \`\`\`call block in it holds <function> <arguments JSON>: run it with ${prefix}_call {"function": "<function>", "arguments": <arguments JSON>}, replacing each "<…>" value with the real one.`

type CodeBlockInput = {
  prefix: string
  code: string
  phrase?: string
  /** Candidats montrés, triés ; `null` : le routage n'a pas abouti (AC18, N30). */
  candidates: readonly Candidate[] | null
  served: Candidate | null
  /** `requestKind(phrase)` ; `null` sans phrase. */
  kind: RequestKind | null
  /**
   * `context` léger (E11-S19, AC-c1, AC-c2) : le code d'où l'on repart et les Contextes changés depuis ; les règles ne
   * sont pas redites, la ligne de `sinceLine` les remplace.
   */
  since?: { code: string; changed: readonly string[] }
  /**
   * Les fonctions qui répondent à la demande, procédure servie ou non, et, sans procédure servie (1.4.3), la section du
   * guide la plus proche.
   */
  hints?: RoutingHints
  /** L'adresse d'Oto (`orgAddress`), première règle ; ni dans l'aperçu, ni dans le `context` léger, qui ne redit pas les règles. */
  address?: string | null
}

/**
 * Une candidate par ligne, avec son titre et son résumé (E11-S16, AC-a1) : l'assistant départage ce que le score
 * lexical ne sait pas départager (« Relancer les devis » et « Relancer les tickets ») ; la procédure décidée, en tête,
 * le dit (« best match », 2026-10-27). Ni score ni mots en commun : ils servent l'auteur, que l'aperçu et les données
 * (`candidates`) renseignent, pas l'assistant ; le résumé coupé à sa première phrase (`servedSentence`, AC9 bis).
 */
function candidateLines(candidates: readonly Candidate[], best?: string): string {
  return candidates
    .map((candidate) => {
      const mark = candidate.path === best ? " (best match)" : ""
      return `- ${candidate.path} — ${candidate.title}: ${servedSentence(candidate.summary)}${mark}`
    })
    .join("\n")
}

/**
 * La consigne d'une procédure décidée (2026-10-27, décision de JB : ses étapes ne sont plus servies par `context`) : la
 * lire par `read`, puis suivre ses étapes ; sur une demande « comment » (ADR-003 § 4), les expliquer et ne les exécuter
 * que si la personne le demande.
 */
function bestMatchLine(prefix: string, served: Candidate, kind: RequestKind | null): string {
  const read = `${prefix}_read {"path": "${served.path}"}`
  if (kind === "how") return `It asks how: read ${served.path} with ${read}, explain its steps, and run them only if the user asks.`
  return `If the request is about « ${served.title} », read ${served.path} with ${read}, then follow its steps in order (if it is about another one listed, read and follow that one instead). ${callLine(prefix)} Ask ${APPROVAL}.`
}

/**
 * La ligne du routage (AC7, AC8, AC18) : les procédures les plus proches, la décidée en tête et sa consigne, ou les
 * proches et leur consigne, rien, ou routage en panne. E11-S16 (décision de JB) : l'assistant arbitre entre les
 * candidates, sans consigne par genre de phrase ; seule une procédure décidée sur une demande « comment » garde de
 * n'exécuter que sur demande.
 */
function routingLine({ prefix, phrase, candidates, served, kind }: CodeBlockInput & { phrase: string }): string {
  // Phrase reprise, bornée comme la cible du journal (N4).
  const request = `Request « ${clip(phrase, MAX_TARGET_CHARS)} »`
  const search = `${prefix}_find can search pages, tables and functions.`
  if (candidates === null) return `${request}: no procedure could be matched right now. ${search}`
  if (served) {
    const listed = [served, ...candidates.filter((candidate) => candidate.path !== served.path)]
    return `${request}: closest procedures, the best match first:\n${candidateLines(listed, served.path)}\n${bestMatchLine(prefix, served, kind)}`
  }
  if (candidates.length > 0) {
    // Seuls des homonymes dépassent `CANDIDATES_SHOWN`, coupés à `PREFILTER`.
    const cut = candidates.length === PREFILTER ? `\nThe list stops at ${PREFILTER}: there may be more.` : ""
    return `${request}: no clear match. Closest procedures:\n${candidateLines(candidates)}${cut}\nRead the one that fits the request with ${prefix}_read, if any; otherwise search with ${prefix}_find or ask the user.`
  }
  const question = `It is a question: search with ${prefix}_find, ${prefix}_read or ${prefix}_call table.rows and answer it`
  if (kind === "data") return `${request}: no procedure matches. ${question}.`
  // E11-S19 (AC-d3, HN-E11S19-6) : la marche d'une édition, sans procédure générique.
  if (kind === "edit") {
    return `${request}: no procedure matches. It asks to change a content: search with ${prefix}_find for the exact words to change, not the document's title; each block found comes with its section and how to edit it with ${prefix}_write.`
  }
  return `${request}: no procedure matches. Say so instead of guessing; ${search}`
}

/** La ligne d'un `context` léger (E11-S19, AC-c1, AC-c2) : ce qui vaut encore du code d'où l'on repart. */
function sinceLine(since: { code: string; changed: readonly string[] }): string {
  if (since.changed.length === 0) return `Since ctx ${since.code}: nothing changed; the rules and contexts served with it still hold.`
  return `Since ctx ${since.code}: the rules and the other contexts served with it still hold; the changed contexts follow (${boundedList(since.changed)}).`
}

export function codeBlock(input: CodeBlockInput): ContextBlock {
  const { prefix, code, phrase, since } = input
  const lines = [
    `ctx: ${code}`,
    // Un Contexte changé ne refuse pas l'appel : son résultat commence par l'avis, le nouveau code et les Contextes changés.
    `Pass this ctx to every ${prefix}_ tool. If a result starts with "context has changed", it gives a new ctx and the changed contexts: read them and use the new ctx from then on; the call itself ran, do not repeat it.`,
    since ? sinceLine(since) : workspaceRules(prefix, input.address),
    "## This request",
    phrase
      ? routingLine({ ...input, phrase })
      : `No request given: call ${prefix}_context again with the user's request as phrase to get the matching procedure.`,
    ...(phrase ? hintLines(input.hints, prefix, input.served !== null) : []),
  ]
  return { name: "code", text: lines.join("\n") }
}
