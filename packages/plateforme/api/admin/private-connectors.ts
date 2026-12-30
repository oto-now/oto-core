// Les portes de l'écran « Connecteur personnalisé » (`docs/conception/connecteurs-prives.md` § Création à l'écran), sous
// `admin/private-connectors` : `GET …/<espace>` (la fiche), `POST …/proposal` (lit un document OpenAPI et propose),
// `POST …/check` et `POST …/save` (un brouillon), `POST …/<espace>/restore-check` et `POST …/<espace>/restore` (le retour à
// une version). Adaptateur mince : `private-connectors/screen.ts` réserve chacune à l'équipe plateforme, et la porte commune
// exige la même origine pour un `POST`. Aucun secret n'y passe. Le journal ne garde ni l'adresse du document, ni son texte,
// ni la définition : seulement d'où elle vient, son espace, sa version de départ et son empreinte.
import type { PlatformDb } from "../../server/db"
import type { Json } from "../../server/database"
import type { Identity } from "../../server/identity"
import { fingerprint } from "../../server/journal"
import { isJsonObject } from "../../server/json"
import { checkDraft, checkRestoration, privateConnectorSheet, proposePrivateConnector, restoreVersion, saveDraft } from "../../server/private-connectors/screen"
import type { Route } from "../handler"

const RESOURCE = { 0: "private-connectors" } as const
/** La forme d'un espace servi : toute autre valeur reste hors du journal. */
const NAMESPACE = /^custom_[a-z0-9_]{1,56}$/

const named = (value: unknown): string | null => (typeof value === "string" && NAMESPACE.test(value) ? value : null)
const targeted = (namespace: string | null) => (namespace === null ? null : `private_connector:${namespace}`)
const count = (value: unknown): number | null => (Number.isSafeInteger(value) ? Number(value) : null)

const draftIn = (body: unknown): Record<string, unknown> => (isJsonObject(body) && isJsonObject(body.draft) ? body.draft : {})

/** La fiche d'un connecteur : `200 { connector }`. Une lecture, sans ligne de journal. */
export const privateConnectorRoute: Route = {
  params: 2,
  fixed: RESOURCE,
  async handle({ db, identity, params }) {
    return { status: 200, data: { connector: await privateConnectorSheet(db, identity, params[1]) } }
  },
}

/** `{ url }` ou `{ text }`, `namespace` pour une nouvelle version : `200 { proposal }`. */
export const privateConnectorProposalRoute: Route = {
  params: 2,
  fixed: { ...RESOURCE, 1: "proposal" },
  target: ({ body }) => targeted(isJsonObject(body) ? named(body.namespace) : null),
  journalArgs: ({ body }) => ({ source: isJsonObject(body) && "url" in body ? "address" : "text", namespace: isJsonObject(body) ? named(body.namespace) : null }),
  async handle({ db, identity, body }) {
    return { status: 200, data: { proposal: await proposePrivateConnector(db, identity, body) } }
  },
}

/** Ce que le journal garde d'un brouillon. */
const draftArgs = ({ body }: { body: unknown }): Json => {
  const draft = draftIn(body)
  return { namespace: named(draft.namespace), base: isJsonObject(body) ? count(body.base) : null, draft: fingerprint(draft) }
}

/** `{ draft, base }` : `200 { verdict }`, les problèmes ou ce qui changerait. */
export const privateConnectorCheckRoute: Route = {
  params: 2,
  fixed: { ...RESOURCE, 1: "check" },
  target: ({ body }) => targeted(named(draftIn(body).namespace)),
  journalArgs: draftArgs,
  async handle({ db, identity, body }) {
    return { status: 200, data: { verdict: await checkDraft(db, identity, body) } }
  },
}

/** `{ draft, base }` : `200 { written }`, la version servie et comment s'y connecter, ou les problèmes. */
export const privateConnectorSaveRoute: Route = {
  params: 2,
  fixed: { ...RESOURCE, 1: "save" },
  target: ({ body }) => targeted(named(draftIn(body).namespace)),
  journalArgs: draftArgs,
  async handle({ db, identity, body, origin }) {
    return { status: 200, data: { written: await saveDraft(db, identity, body, origin) } }
  },
}

/** Ce que le journal garde d'un retour : l'espace, la version voulue et celle de départ. */
const restoreArgs = ({ params, body }: { params: string[]; body: unknown }): Json => ({
  namespace: named(params[1]),
  version: isJsonObject(body) ? count(body.version) : null,
  base: isJsonObject(body) ? count(body.base) : null,
})

type Restoration = { db: PlatformDb; identity: Identity; params: string[]; body: unknown }

/** Une porte du retour à une version, `{ version, base }`. */
const restoration = (gesture: string, answer: (asked: Restoration, origin: string) => Promise<Record<string, unknown>>): Route => ({
  params: 3,
  fixed: { ...RESOURCE, 2: gesture },
  target: ({ params }) => targeted(named(params[1])),
  journalArgs: restoreArgs,
  async handle({ db, identity, params, body, origin }) {
    return { status: 200, data: await answer({ db, identity, params, body }, origin) }
  },
})

export const privateConnectorRestoreCheckRoute = restoration("restore-check", async ({ db, identity, params, body }) => ({
  verdict: await checkRestoration(db, identity, params[1], body),
}))

export const privateConnectorRestoreRoute = restoration("restore", async ({ db, identity, params, body }, origin) => ({
  written: await restoreVersion(db, identity, { namespace: params[1], input: body }, origin),
}))
