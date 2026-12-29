// Le libellé d'un compte connecté, tiré du nom que rend le tiers (`consentLabel`) : une ligne, sans caractère de contrôle ni
// marque invisible, 80 caractères au plus, le connecteur toujours lisible. Pur.
import { describe, expect, it } from "vitest"
import { consentLabel, plainName } from "../../packages/plateforme/server/connectors/consent-label"

describe("the label of an account named by the third party", () => {
  it("should keep an ordinary name as it is, accents and joiners included", () => {
    expect(["lea@contoso.test", "Zoé O\u2019Brien", "مى\u200cخواهم"].map(plainName)).toEqual(["lea@contoso.test", "Zoé O\u2019Brien", "مى\u200cخواهم"])
  })

  it("should put on one line a name with line breaks, control characters or invisible marks", () => {
    expect(consentLabel("Léa\r\nBernard\t\u0000\u001b[31m\u2028x\u0085y", "crm")).toBe("Léa Bernard [31m x y (crm)")
    expect(consentLabel("\u202emoc.test\u202c\u200b\ufeff", "crm")).toBe("moc.test (crm)")
    expect(plainName("\n\u200b\u0000 ")).toBe("")
  })

  it("should bound the label after cleaning, the connector whole", () => {
    const label = consentLabel(`${"\n".repeat(200)}${"a".repeat(200)}`, "crm")
    expect([label.length <= 80, label.startsWith("aaa"), label.endsWith(" (crm)")]).toEqual([true, true, true])
  })
})
