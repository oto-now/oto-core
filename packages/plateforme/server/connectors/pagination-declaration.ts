// La pagination d'une fonction décrite, contrôlée à la déclaration (`declaration.ts`) : son argument de curseur est l'un des
// siens, placé en query ou en corps. Sans ce contrôle, la page suivante repartirait de la première.
import { bodyArguments } from "./body-table"
import type { ConnectorFunctionDefinition } from "./definition"

const isPositiveInteger = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0

/**
 * L'argument qui porte le curseur (`requestParam`, un argument de la fonction, comme la fabrique l'exige), placé en
 * query ou en corps, emboîté ou non (`body-table.ts`) ; ou le problème.
 */
export function cursorArgument(fn: ConnectorFunctionDefinition): string | null | { problem: string } {
  const pagination = fn.pagination
  if (pagination === undefined) return null
  if (!["cursor", "page"].includes(pagination.kind) || typeof pagination.next !== "string" || !isPositiveInteger(pagination.maxPages)) {
    return { problem: `${fn.name}: pagination needs kind cursor or page, next and a positive maxPages.` }
  }
  const argument = pagination.requestParam
  const placed = Object.values(fn.request.query).includes(argument) || bodyArguments(fn.request).includes(argument)
  return placed ? argument : { problem: `${fn.name}: pagination requestParam ${argument} is not an argument placed in the query or the body.` }
}
