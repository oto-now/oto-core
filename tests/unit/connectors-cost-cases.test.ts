// @vitest-environment node
// Les cas communs du coût, partagés avec la lib Python du dépôt `connectors` (`connectors/_cases/cost.yaml`, sortis par
// sa fabrique dans `@otomata_tech/connectors/cost-cases`, dépendance de développement épinglée à un commit) : le même
// fichier, joué ici contre `costOf`, `settledQuantity` et `collectionOf`, l'est là-bas contre `oto.connectors.cost`.
// Chaque cas se joue aussi contre `costsOf` et `settledQuantities`, qui lisent chaque unité : un cas à plusieurs unités
// (`cost.units`, ses valeurs attendues en listes) ne se joue que là, `costOf` et `settledQuantity` le refusant ; un cas à
// une unité y rend une liste d'une valeur.
// Des cas synthétiques : le connecteur des cas n'est déclaré que le temps du test. Les cas `quantity_*` (le coût d'une
// requête, `cost.quantity`) et `scale_*` (l'échelle de la quantité relue, `cost.settle.scale`) se jouent sur une copie de la sortie de la fabrique (`tests/factories/cost-cases.ts`), en
// attendant l'épingle qui les apporte. Un écart est un désalignement à corriger du côté qui s'écarte du format, jamais
// un cas à retirer.
import { connector, costCases } from "@otomata_tech/connectors/cost-cases"
import type { CostCaseOutcome } from "@otomata_tech/connectors/cost-cases"
import { afterEach, describe, expect, it } from "vitest"
import { registerFunctions } from "../../packages/plateforme/server/catalog/erp"
import { collectionOf, ConnectorCostError, costOf, costsOf, settledQuantities, settledQuantity } from "../../packages/plateforme/server/connectors/cost"
import { registerConnectors } from "../../packages/plateforme/server/connectors/declaration"
import type { ConnectorFunctionDefinition } from "../../packages/plateforme/server/connectors/definition"
import { connector as copiedConnector, costCases as copiedCases } from "../factories/cost-cases"

afterEach(() => {
  registerConnectors([])
  registerFunctions([])
})

/** Ce que rend `compute`, comparé à l'attendu du cas : une valeur, `null`, ou `"error"`, un refus du coût. */
function expectOutcome<T>(expected: CostCaseOutcome<T>, compute: () => unknown): void {
  if (expected === "error") expect(compute).toThrow(ConnectorCostError)
  else expect(compute()).toEqual(expected)
}

/** L'attendu du calcul en liste : la liste d'un cas à plusieurs unités telle quelle, une valeur seule en liste d'une. */
function listed<T>(expected: CostCaseOutcome<T | readonly T[]>): CostCaseOutcome<readonly T[]> {
  if (expected === null || expected === "error" || Array.isArray(expected)) return expected as CostCaseOutcome<readonly T[]>
  return [expected as T]
}

/** Vrai pour un cas à plusieurs unités : ses valeurs attendues sont des listes. */
const severalUnits = (c: { worstCase: unknown; settled: unknown }): boolean => Array.isArray(c.worstCase) || Array.isArray(c.settled)

describe("common cost cases", () => {
  it("should declare the case connector: its cost and jobs pass the declaration as they pass the fabrique", () => {
    expect(() => registerConnectors([connector])).not.toThrow()
  })

  it.each(costCases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const fn: ConnectorFunctionDefinition = c.function
    const args = c.args as Record<string, unknown>
    if (severalUnits(c)) {
      expectOutcome("error", () => costOf(fn, args))
      expectOutcome("error", () => settledQuantity(fn, args, c.answers))
    } else {
      expectOutcome(c.worstCase, () => costOf(fn, args))
      expectOutcome(c.settled, () => settledQuantity(fn, args, c.answers))
    }
    expectOutcome(listed(c.worstCase), () => costsOf(fn, args))
    expectOutcome(listed(c.settled), () => settledQuantities(fn, args, c.answers))
    expectOutcome(c.collection, () => collectionOf(fn, c.submission))
  })

  it("should hold a case in several units, so that the list calculation is played on one", () => {
    expect(costCases.some(severalUnits)).toBe(true)
  })
})

describe("common cost cases of the quantity of a request and of the scale of a settled quantity (copied)", () => {
  const quantityCases = copiedCases.filter((c) => c.name.startsWith("quantity_") || c.name.startsWith("scale_"))

  it("should copy the quantity and scale cases", () => {
    expect(quantityCases.some((c) => c.name.startsWith("quantity_"))).toBe(true)
    expect(quantityCases.some((c) => c.name.startsWith("scale_"))).toBe(true)
  })

  it("should declare the copied case connector: cost.quantity and cost.settle.scale pass the declaration as they pass the fabrique", () => {
    expect(() => registerConnectors([copiedConnector])).not.toThrow()
  })

  it.each(quantityCases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const args = c.args as Record<string, unknown>
    expectOutcome(c.worstCase, () => costOf(c.function, args))
    expectOutcome(c.settled, () => settledQuantity(c.function, args, c.answers))
    expectOutcome(c.collection, () => collectionOf(c.function, c.submission))
  })

  it.todo("should play the quantity and scale cases of @otomata_tech/connectors/cost-cases once the connectors pin brings them")
})
