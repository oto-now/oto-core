// `team.from_folder`, derrière `call` : un dossier de Tout le monde devient une équipe sur place (`team-from-folder.ts`,
// #445). À part de `team.create`, qui crée l'équipe et son dossier à la racine : ici des contenus existants changent de
// mains, donc deux temps, le récapitulatif de qui gagne ou perd l'accès, puis l'accord.
import { teamFromFolderSchema, type AccessChange, type TeamFromFolderArgs } from "../schemas"
import { defineFunction, type FunctionContext, type FunctionOutput, type FunctionSummary } from "./catalog/define"
import { formatCount } from "./nodes/document"
import { folderTeamImpact, teamFromFolder } from "./team-from-folder"

const LEVEL_NAMES = ["no access", "read", "write", "manage"] as const

/** « Marc Petit (read → no access), and 3 more » ; un niveau inchangé sur le dossier : le changement est sur une page dessous. */
function people(changes: readonly AccessChange[], total: number): string {
  const named = changes.map(({ name, before, after }) => (before === after ? `${name} (on pages under it)` : `${name} (${LEVEL_NAMES[before]} → ${LEVEL_NAMES[after]})`))
  return `${named.join(", ")}${total > changes.length ? `, and ${formatCount(total - changes.length)} more` : ""}`
}

const contentsWord = (count: number) => `${formatCount(count)} ${count === 1 ? "content" : "contents"}`

/** Les contenus que leurs propres règles laissent ouverts : le geste ne retire que la règle du dossier. */
const stillOpen = (count: number) => (count === 0 ? "" : ` ${contentsWord(count)} under it ${count === 1 ? "stays" : "stay"} open to the whole organisation by ${count === 1 ? "its" : "their"} own rules: change ${count === 1 ? "it" : "them"} with node.share.`)

async function summarize(context: FunctionContext, args: TeamFromFolderArgs): Promise<FunctionSummary> {
  const impact = await folderTeamImpact(context.db, context.identity, args)
  const { folder, team, totals } = impact
  const lines = [
    `About to turn ${folder.path} « ${folder.title} » into team ${team.name}, in place: its path and the paths of its pages do not change.`,
    `${impact.contents === 0 ? "It holds nothing else of Tout le monde" : `${contentsWord(impact.contents)} under it ${impact.contents === 1 ? "goes" : "go"} to the team`}${impact.kept > 0 ? `; ${contentsWord(impact.kept)} of another space (private pages, another team) ${impact.kept === 1 ? "keeps its own" : "keep their own"}` : ""}.`,
    impact.lead ? `${impact.lead} leads the team; the other members are added afterwards (member.set_teams).` : "The team starts with no member; add them afterwards (member.set_teams).",
    impact.organisationReads
      ? `The whole organisation keeps reading it${totals.gained > 0 ? ", including people a rule above kept out" : ""} (organisation_reads: false reserves it to the team and to the people and teams its rules name).`
      : `The whole organisation stops reading it: only the team, the administrators and the people and teams its rules name keep access.${stillOpen(impact.stillOpen)}`,
    "Rules set on the folders above it no longer count inside it.",
    totals.lost > 0 ? `Lose access: ${people(impact.lost, totals.lost)}.` : "Nobody loses access.",
    ...(totals.gained > 0 ? [`Gain access: ${people(impact.gained, totals.gained)}.`] : []),
    ...(totals.changed > 0 ? [`Access changes: ${people(impact.changed, totals.changed)}.`] : []),
  ]
  const named = (changes: readonly AccessChange[]) => changes.map(({ name, before, after }) => ({ name, before: LEVEL_NAMES[before], after: LEVEL_NAMES[after] }))
  return {
    text: lines.join("\n"),
    data: {
      path: folder.path,
      team,
      contents: impact.contents,
      kept: impact.kept,
      organisation_reads: impact.organisationReads,
      still_open: impact.stillOpen,
      lead: impact.lead,
      gained: named(impact.gained),
      lost: named(impact.lost),
      changed: named(impact.changed),
      totals,
    },
  }
}

async function run(context: FunctionContext, args: TeamFromFolderArgs): Promise<FunctionOutput> {
  const { data, teamId } = await teamFromFolder(context.db, context.identity, args)
  return {
    text: `${data.folder} is now the folder of team ${data.name} (${data.slug}), at the same path, with ${contentsWord(data.contents - 1)} under it and a new Contexte at ${data.folder}/contexte. Add its members with member.set_teams.`,
    data: { slug: data.slug, name: data.name, folder: data.folder, contents: data.contents - 1 },
    teamId,
    next: ["member.set_teams", "node.share"],
  }
}

export const teamFromFolderFunction = defineFunction({
  name: "team.from_folder",
  connector: "team",
  class: "sensitive",
  origin: "paquet",
  description:
    "Turns an existing folder of Tout le monde, at any level, into a team in place: no path changes, the pages under it go to the team, private pages and contents of other teams keep their space. The whole organisation keeps reading it unless organisation_reads is false. Two steps: call without confirm for who gains or loses access, then with confirm set to its confirm_token once the user agreed. Administrators only. For a new empty team, team.create. In French: transformer dossier en équipe, convertir dossier.",
  schema: teamFromFolderSchema,
  examples: [{ folder: "projets/support", name: "Support" }],
  refusals: [
    "Not an administrator.",
    "Not a folder of Tout le monde: the root, private, a Contexte, a table, a procedure, a private page, a content or the folder of a team.",
    "A page already at <folder>/contexte, in the trash or not, or a folder shared on the web, by its own link or by one above it that includes the pages under it.",
    "A reserved name, or the name of another team; the organisation at its teams limit.",
  ],
  next: ["member.set_teams", "node.share"],
  summarize,
  run,
})
