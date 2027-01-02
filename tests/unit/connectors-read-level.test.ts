// Les niveaux d'accès des connecteurs de la bibliothèque (version épinglée) : « Lecture seule » ne sert que des lectures, et
// les sert toutes. L'écran le promet à la personne ; une fonction qui écrit, admise au niveau `read`, le démentirait.
import * as connectorsLibrary from "@otomata_tech/connectors"
import { expect, it } from "vitest"
import type { ConnectorDefinition } from "../../packages/plateforme/server/connectors/definition"
import { declaredLevels, servedAt } from "../../packages/plateforme/server/connectors/levels"
import { accessesOf } from "../../packages/plateforme/server/connectors/definition-accesses"

it("should serve every read, and nothing else, at the level read of every connector with access levels", () => {
  const definitions = Object.values(connectorsLibrary).flatMap((module: unknown) =>
    typeof module === "object" && module !== null && "connector" in module ? [module.connector as ConnectorDefinition] : [],
  )
  const faults: string[] = []
  let checked = 0
  for (const definition of definitions) {
    for (const { auth } of accessesOf(definition)) {
      if (!auth || !("accessLevels" in auth) || auth.accessLevels?.read === undefined) continue
      checked += 1
      const levels = Object.fromEntries(Object.entries(auth.accessLevels).map(([level, { scopes }]) => [level, [...scopes]]))
      const implies = Object.fromEntries(Object.entries(auth.scopeImplies ?? {}).map(([scope, covered]) => [scope, [...covered]]))
      const declared = declaredLevels({ accessLevels: levels, scopeImplies: implies })
      faults.push(...definition.functions.filter((fn) => servedAt(declared, "read", fn.scopes) !== (fn.class === "read")).map((fn) => `${fn.name} (${fn.class})`))
    }
  }
  expect(checked).toBeGreaterThan(5)
  expect(faults).toEqual([])
})
