// `oto-platform erasures replay` joué dans un test : la liste à part, en mémoire, et la commande sur la vraie base.
import { randomUUID } from "crypto"
import postgres from "postgres"
import { erasuresReplayCommand } from "../../packages/plateforme/cli/erasures-replay.mjs"
import { seal } from "../../packages/plateforme/cli/erasures-seal.mjs"
import { erasureKey } from "../../packages/plateforme/cli/erasures-store.mjs"
import { memoryFileStore } from "../../packages/plateforme/server/files/memory"
import { hex } from "./plateforme"

export const HOUR = 3_600_000
export const KEY = hex(32)
export const DAY_AGO = new Date(Date.now() - 24 * HOUR)
/** L'instant de la perte ; les effacements d'une même transaction, une heure avant elle. */
export const LOSS = new Date(Date.now() - HOUR / 60)
export const AT = new Date(LOSS.getTime() - HOUR).toISOString()

type Stored = { key: string; version: string; modified: string; deleted: boolean; body: string }

/** Le stockage à part, en mémoire, versions gardées. */
export function memoryList() {
  const objects: Stored[] = []
  return {
    objects,
    drop: (key: string, body: string, modified = AT, deleted = false) => void objects.push({ key, version: randomUUID(), modified, deleted, body }),
    put: async () => {},
    versions: async (day: string) => objects.filter(({ key }) => key.startsWith(`erasures/${day}/`)),
    read: async ({ version }: { version: string }) => objects.find((one) => one.version === version)?.body ?? "",
  }
}
export type List = ReturnType<typeof memoryList>
export type Options = { bucket?: unknown; withoutStorage?: boolean; acceptUnrevoked?: boolean; origin?: string; skip?: string[]; reviewed?: string[]; expect?: string; confirm?: string[]; until?: string; env?: Record<string, string> }

/** La commande, pour cette liste et au nom de cette personne de l'équipe plateforme. */
export function replayOf(origin: string, by: string) {
  async function replay(store: List, yes: boolean, { bucket = memoryFileStore(), until = LOSS.toISOString().replace(/\.\d+Z/, "Z"), withoutStorage = false, env = {}, ...options }: Options = {}) {
    const lines: string[] = []
    const queries: string[] = []
    const say = (line: string) => void lines.push(line)
    const code = await erasuresReplayCommand({
      dbUrl: process.env.PLATFORM_ADMIN_DATABASE_URL ?? "",
      since: AT.slice(0, 10),
      until,
      by: yes ? by : undefined,
      yes,
      withoutStorage,
      env: { PLATFORM_ERASURES_SIGNING_KEY: KEY, ...env },
      print: say,
      printError: say,
      store,
      bucket,
      connect: ((url: string, options: object) => postgres(url, { ...options, debug: (_: number, query: string) => void queries.push(query) })) as unknown as typeof postgres,
      ...options,
    })
    // La base a repris sa liste : rien n'est plus refusé ni à revoir.
    const adopted = queries.some((query) => query.includes("update platform.erasures_origin"))
    return { code, lines, adopted, print: lines.at(-1)?.match(/^Rien n'est écrit\. Empreinte ([0-9a-f]{16})\./)?.[1] }
  }

  /** L'essai à blanc, puis `--yes` avec son empreinte et les noms qu'il demande. */
  async function redo(store: List, options: Options = {}) {
    const dry = await replay(store, false, options)
    const orgs = dry.lines.flatMap((line) => line.match(/^ {2}à refaire : org, id=.*\((\S+), « /)?.[1] ?? line.match(/^ {2}à refaire : org, id=(\S+), .*déjà partie/)?.[1] ?? [])
    const persons = dry.lines.flatMap((line) => line.match(/^ {2}à refaire : person, (?:personne |user_id=)([^,]+), /)?.[1] ?? [])
    return { dry, ...(await replay(store, true, { ...options, expect: dry.print, confirm: [...orgs, ...persons] })) }
  }

  /** Un effacement signé, que seul le stockage connaît. */
  function lost(store: List, kind: string, subject: Record<string, unknown>, at = AT): string {
    const erasure = seal({ id: randomUUID(), kind, subject, at }, origin, KEY)
    store.drop(erasureKey(erasure), JSON.stringify(erasure))
    return erasureKey(erasure)
  }

  return { replay, redo, lost }
}
