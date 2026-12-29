// Le bloc que vise un fichier lâché hors d'un bloc (`depot-sur-la-page.ts`).
import { describe, expect, it } from "vitest"
import { rangSous } from "../../packages/plateforme/ui/noeud/editeur/depot-sur-la-page"

const boites = [
  { top: 100, height: 40 },
  { top: 0, height: 0 }, // caché sous un titre replié
  { top: 150, height: 60 },
]

describe("rangSous", () => {
  it.each([
    ["above the first block", 20, 0],
    ["beside the first block", 120, 0],
    ["between two blocks", 145, 0],
    ["beside the last block", 180, 2],
    ["below the last block", 900, 2],
  ])("should aim %s", (_, y, rang) => {
    expect(rangSous(boites, y)).toBe(rang)
  })

  it("should aim the first block shown when the ones before it are hidden, and 0 without a block", () => {
    expect([rangSous(boites.slice(1), 10), rangSous([], 10)]).toEqual([1, 0])
  })
})
