// Le repère qui relie la ligne « commencé » d'un geste à celle de son issue, et ce qu'en lit le journal
// (`journal-started.ts` les écrit). Le journal ne fait qu'ajouter : la première n'est jamais réécrite, la seconde porte le
// même repère (`args._started`), et la lecture ne montre la première que si aucune ne l'achève. Sa colonne `method` la
// distingue (`tools/call:started`) : une lecture qui compte les appels (`tools/call`) ne la compte pas. Sans ce module,
// l'écriture et chaque lecture reconnaîtraient ces lignes à leur façon.
import { randomBytes } from "node:crypto"
import type { Json } from "./database"
import { isJsonObject } from "./json"
import type { Tx } from "./sql"

/** La clé réservée des arguments qui relie la ligne « commencé » à celle qui l'achève. */
export const STARTED_KEY = "_started"

/** La `method` de la ligne « commencé » d'une porte qui écrit `method`. */
export const startedMethod = (method: string): string => `${method}:started`

/** Les `method` des lignes « commencé », toutes portes comprises ; `cli` : un geste d'opérateur (`cli/live-grants.mjs`). */
export const STARTED_METHODS: readonly string[] = ["tools/call", "api", "cli"].map(startedMethod)

/** Un repère neuf : assez long pour ne jamais se deviner ni se répéter. */
export const newMark = (): string => randomBytes(12).toString("hex")

/** Une ligne et le repère du geste qu'elle ouvre ou achève : `started` n'est pas une colonne (`markedLine`). */
export type Marked<Line> = Line & { started?: string }

/** La ligne telle qu'elle s'insère : son repère dans ses arguments, posé après leur pseudonymisation ; jamais celui qu'un appel enverrait. */
export function markedLine<Line extends { args?: Json | null }>({ started, ...line }: Marked<Line>): Omit<Marked<Line>, "started"> {
  if (started === undefined) return isJsonObject(line.args) ? { ...line, args: withoutMark(line.args) as Json } : line
  const args = isJsonObject(line.args) ? (line.args as { [key: string]: Json }) : {}
  return { ...line, args: { ...args, [STARTED_KEY]: started } }
}

/** Les arguments d'une ligne sans leur repère : il ne se montre à personne. */
export function withoutMark(args: unknown): unknown {
  if (!isJsonObject(args) || !(STARTED_KEY in args)) return args
  return Object.fromEntries(Object.entries(args).filter(([key]) => key !== STARTED_KEY))
}

/** Vrai, en SQL, d'une ligne `j` « commencé » : dans une lecture qui ne montre que `isShownLine`, un geste que rien n'achève. */
export const isStartedLine = (sql: Tx) => sql`j.method = any(${STARTED_METHODS as string[]})`

/** Vrai, en SQL, d'une ligne `j` qui n'est pas « commencé ». */
export const isFinishedLine = (sql: Tx) => sql`j.method <> all(${STARTED_METHODS as string[]})`

/** Au-delà, l'issue d'un geste sans conversation n'est plus cherchée : bien plus que ne dure une requête. */
const OUTCOME_WITHIN = "1 hour"

/** Un recul de l'horloge de la base entre l'ouverture d'un geste et son issue. */
const CLOCK_MARGIN = "1 minute"

/**
 * Vrai, en SQL, d'une ligne `j` à montrer : achevée, ou commencée sans qu'aucune l'achève. Le geste dont l'issue sort de la
 * portée du lecteur n'en est pas moins achevé : la recherche ne porte que la personne et le `ctx`. Un geste sans conversation
 * (API, appel par l'hôte, dépôt) a un `ctx` nul, qu'aucune égalité ne trouve : son issue se cherche parmi les lignes sans
 * `ctx` écrites juste après lui. Les bornes d'abord (`w`), puis la première ligne dans l'ordre de `ts` : comparées ainsi à
 * une colonne nue, elles suivent un index sous la RLS, qui ferait sinon relire toutes les lignes sans `ctx` pour chaque geste.
 * Une ligne « commencé » sans repère (vidée avec son organisation) ne dit plus rien.
 */
export function isShownLine(sql: Tx, journal: "journal" | "admin_journal") {
  const ends = sql`f.user_id is not distinct from j.user_id and f.method <> all(${STARTED_METHODS as string[]})
       and f.args ->> ${STARTED_KEY}::text = j.args ->> ${STARTED_KEY}::text`
  return sql`(${isFinishedLine(sql)} or (j.args ? ${STARTED_KEY}
    and not exists (select 1 from platform.${sql(journal)} f where f.ctx = j.ctx and ${ends})
    and (j.ctx is not null or not exists (
      select 1 from (select j.ts - ${CLOCK_MARGIN}::text::interval as low, j.ts + ${OUTCOME_WITHIN}::text::interval as high offset 0) w
       cross join lateral (
        select 1 from platform.${sql(journal)} f
         where f.ctx is null and f.ts >= w.low and f.ts < w.high and ${ends}
         order by f.ts limit 1) e))))`
}
