// La porte HTTP du paquet et des personnes jetables, pour une suite qui déclare un connecteur à compte rattaché de test :
// une organisation de référence, le connecteur activé, chacun avec son jeton, son identité et sa base. Le nettoyage retire
// aussi ce que la suppression des comptes de test a mis en attente chez le tiers. Aucun réseau : le port est faux.
import { handlePlateforme } from "@otomata_tech/oto_platform/api"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { PlatformError } from "../../packages/plateforme/server/errors"
import { resolveIdentity, type Identity } from "../../packages/plateforme/server/identity"
import { forgetAgreements } from "./accords"
import { createLocalFixtures, type LocalFixtures } from "./session-locale"
import { testAdminSql, type SqlReferenceOrg, type TestSql } from "./sql"

export type Caller = "ada" | "lea" | "claire" | "paul"
export type Person = { db: PlatformDb; identity: Identity; accessToken: string }
export type Answer = { status: number; data?: Record<string, unknown>; error?: { code: string; message: string; details?: Record<string, unknown> }; location: URL | null }

export type ConnectorDoor = {
  fx: LocalFixtures
  admin: TestSql
  o: SqlReferenceOrg
  origin: string
  people: Record<Caller, Person>
  /** Un appel de la porte, comme l'écran : `GET` sans corps, `POST` avec ; `method` pour un autre verbe. */
  gate(caller: Caller, path: string, body?: unknown, method?: string): Promise<Answer>
  /** Le même `POST`, avec le jeton d'un assistant que la personne a autorisé. */
  asAssistant(caller: Caller, path: string, body: unknown): Promise<Answer>
  /** Le même `POST`, avec un jeton dont nul ne dit à qui il a été émis (le vérificateur propre d'un hôte). */
  asUnknown(caller: Caller, path: string, body: unknown): Promise<Answer>
  cleanup(): Promise<void>
}

/** Le refus nommé d'un service ; toute autre issue fait échouer le test. */
export async function refusalOf(run: Promise<unknown>): Promise<PlatformError> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof PlatformError)) throw new Error(`expected a PlatformError, got ${String(error)}`)
  return error
}

/** L'organisation de test où `connector` (déjà déclaré par la suite) est activé. */
export async function connectorDoor(connector: string, label: string): Promise<ConnectorDoor> {
  const fx = createLocalFixtures()
  const admin = testAdminSql()
  await admin`insert into platform.connectors (name, label) values (${connector}, ${label})`
  const o = await fx.buildReferenceOrg()
  await fx.addActivation(o.org.id, connector)
  const origin = `https://${o.host}`
  const personOf = async (caller: Caller): Promise<Person> => {
    const user = o.people[caller]
    const db = fx.as(user)
    return { db, identity: await resolveIdentity(db, o.host, { userId: user.id, email: user.email }), accessToken: (await fx.sessionFor(user)).accessToken }
  }
  const people = { ada: await personOf("ada"), lea: await personOf("lea"), claire: await personOf("claire"), paul: await personOf("paul") }
  /** Un appel de la porte sous ce jeton, ses tâches d'après réponse jouées. */
  const call = async (accessToken: string, path: string, { method, body, verifyToken = fx.verifyToken }: { method: string; body: unknown; verifyToken?: typeof fx.verifyToken }): Promise<Answer> => {
    const tasks: (() => Promise<void>)[] = []
    const request = new Request(`${origin}/api/platform/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin, "x-forwarded-proto": "https", "content-type": "application/json", "user-agent": "connector-door-test" },
    })
    const response = await handlePlateforme(request, { accessToken, host: o.host, verifyToken, defer: (task) => tasks.push(task) })
    for (const task of tasks) await task()
    const location = response.headers.get("location")
    const answer = location ? {} : ((await response.json()) as Omit<Answer, "status" | "location">)
    return { status: response.status, ...answer, location: location ? new URL(location) : null }
  }
  return {
    fx,
    admin,
    o,
    origin,
    people,
    gate: (caller, path, body, method = body === undefined ? "GET" : "POST") => call(people[caller].accessToken, path, { method, body }),
    asAssistant: async (caller, path, body) => call((await fx.sessionFor(o.people[caller], "assistant-client")).accessToken, path, { method: "POST", body }),
    asUnknown: (caller, path, body) => {
      const verifyToken: typeof fx.verifyToken = async (...given) => {
        const verified = await fx.verifyToken(...given)
        return verified && { ...verified, clientId: "", extra: { ...verified.extra, issuer_kind: undefined } }
      }
      return call(people[caller].accessToken, path, { method: "POST", body, verifyToken })
    },
    async cleanup() {
      try {
        await fx.cleanup()
        await admin`delete from platform.hosted_releases where connector = ${connector}`
        await forgetAgreements(admin, connector)
        await admin`delete from platform.connectors where name = ${connector}`
      } finally {
        await admin.end({ timeout: 5 })
      }
    },
  }
}
