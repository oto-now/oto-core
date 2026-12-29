// Ressource `connector-sends` de l'API du paquet : `GET connector-sends/<connecteur>?cursor=…`, les envois de l'appelant
// depuis les comptes hébergés de ce connecteur, les siens ou ceux qu'on lui partage, et ceux faits par d'autres depuis le sien. Adaptateur mince : la lecture et son droit sont dans
// `server/connectors/sends.ts`. Sans elle, l'écran Connecteurs n'a pas de quoi montrer ce qui part au nom d'une personne.
import { listSends } from "../server/connectors/sends"
import type { ResourceRoutes } from "./handler"

export const connectorSendsRoutes: ResourceRoutes = {
  GET: {
    params: 1,
    async handle({ db, identity, params, request }) {
      const cursor = new URL(request.url).searchParams.get("cursor") ?? undefined
      return { status: 200, data: await listSends(db, identity, params[0], cursor) }
    },
  },
}
