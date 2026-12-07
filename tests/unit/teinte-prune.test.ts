// @vitest-environment node
// La teinte Prune (charte d'oto.now) n'a pas été vérifiée dans oto-frontend, comme les huit autres (`ui/styles/oto.css`,
// en tête) : ses paires de texte se mesurent ici, sur les valeurs du fichier et les formules `color-mix` du contrat
// `.oto` (section 1 pour le jour, section 3 pour la nuit), au seuil WCAG AA d'un texte courant (4,5:1).
import fs from "fs"
import path from "path"
import { describe, expect, it } from "vitest"

const css = fs.readFileSync(path.resolve(__dirname, "../../packages/plateforme/ui/styles/oto.css"), "utf8")

/** Les jetons du bloc `.oto[data-oto-theme="prune"]`. */
function jetons(): Record<string, string> {
  const bloc = /\.oto\[data-oto-theme="prune"\]\s*\{([^}]*)\}/.exec(css)
  if (!bloc) throw new Error("no prune block in oto.css")
  return Object.fromEntries([...bloc[1].matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})\s*;/g)].map((m) => [m[1], m[2]]))
}

const canaux = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))

/** `color-mix(in srgb, a part, b)`, canal par canal, comme le navigateur. */
function melange(a: string, part: number, b: string): string {
  const [x, y] = [canaux(a), canaux(b)]
  return `#${x.map((c, i) => Math.round(c * part + y[i] * (1 - part)).toString(16).padStart(2, "0")).join("")}`
}

function luminance(hex: string): number {
  const [r, g, b] = canaux(hex).map((c) => {
    const v = c / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contraste(a: string, b: string): number {
  const [clair, sombre] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (clair + 0.05) / (sombre + 0.05)
}

describe("the prune tint of oto.css", () => {
  it("should keep every text pair of the tint at 4.5:1 at least, by day and by night", () => {
    const t = jetons()
    const ilot = "#ffffff"
    const encre = melange(t.base, 0.1, "#0d0c0a")
    const discret = melange(t.base, 0.34, "#0d0c0a")
    const railDuJour = t["rail-tint"]
    const ilotDeNuit = melange(t["base-dk"], 0.35, "#161618")
    const paires: Record<string, [string, string]> = {
      "day: --primary-on on --primary (button)": [t["primary-on"], t.primary],
      "day: --primary-text on the island (link)": [t["primary-text"], ilot],
      "day: --primary-text on --card": [t["primary-text"], t["card-l"]],
      "day: --ink on --card": [encre, t["card-l"]],
      "day: --mute on the island": [discret, ilot],
      "day: --rail-fg on the rail": [melange(railDuJour, 0.16, "#ffffff"), railDuJour],
      "day: --rail-mute on the rail": [melange(railDuJour, 0.44, "#ffffff"), railDuJour],
      "day: --rail-on-fg on --rail-on-bg (active rail line)": [t["on-primary-dk"], t["primary-dk"]],
      "day: --rail-on-bg on the rail": [t["primary-dk"], railDuJour],
      "night: --on-primary-dk on --primary-dk (button)": [t["on-primary-dk"], t["primary-dk"]],
      "night: --primary-text-dk on the island": [t["primary-text-dk"], ilotDeNuit],
      "night: --primary-text-dk on --card-dk": [t["primary-text-dk"], t["card-dk"]],
      "night: --primary-text-dk on the desk": [t["primary-text-dk"], t["desk-dk"]],
      "night: --ink on --card-dk": [melange(t["base-dk"], 0.12, "#ffffff"), t["card-dk"]],
      "night: --mute on the island": [melange(t["base-dk"], 0.46, "#ffffff"), ilotDeNuit],
      "night: --rail-fg on the rail": [melange(t["base-dk"], 0.26, "#ffffff"), t["base-dk"]],
      "night: --rail-mute on the rail": [melange(t["base-dk"], 0.48, "#ffffff"), t["base-dk"]],
      "night: --rail-on-bg on the rail": [t["primary-dk"], t["base-dk"]],
    }
    const sousLeSeuil = Object.entries(paires)
      .map(([paire, [texte, fond]]) => [paire, Math.round(contraste(texte, fond) * 100) / 100] as const)
      .filter(([, ratio]) => ratio < 4.5)
    expect(sousLeSeuil).toEqual([])
  })
})
