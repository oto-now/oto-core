// @vitest-environment node
// L'email à la personne dont une page Privée est partie à la corbeille avec le dossier d'une autre (`trashMail`,
// `droits-d-acces.md` § Corbeille d'un dossier) : le texte validé par JB le 24/12/2026, au singulier et au pluriel, ce
// qu'il reçoit échappé dans le HTML, et l'email sans bouton d'une organisation sans adresse de confiance. Qui le reçoit,
// et quand, se joue sur une vraie base (`tests/integration/corbeille-email.test.ts`).
import { describe, expect, it } from "vitest"
import { trashMail, type TrashMailInput } from "../../packages/plateforme/server/nodes/trash-mail"

const INPUT: TrashMailInput = {
  to: "camille@example.test",
  brand: { displayName: "Acme", logoUrl: null },
  by: "Léa Roux",
  folder: "Ventes",
  titles: ["Offre 2027"],
  // 23 h 30 UTC : déjà le 23 janvier à Paris, le jour que disent les écrans ; le dernier jour entier est le 22.
  purgeAt: "2027-01-22T23:30:00.000Z",
  trashUrl: "https://acme.example.test/trash",
}

describe("trashMail", () => {
  it("should tell one page, its folder, who deleted it, the last day to restore it and where", () => {
    const mail = trashMail(INPUT)
    expect(mail.to).toBe(INPUT.to)
    expect(mail.subject).toBe("Léa Roux a mis « Offre 2027 » à la corbeille · Acme")
    expect(mail.text).toBe(
      [
        "Bonjour,",
        "",
        "Léa Roux a mis le dossier « Ventes » à la corbeille. Votre page privée « Offre 2027 » y était rangée : elle est partie avec lui.",
        "",
        "Vous pouvez la restaurer jusqu'au 22 janvier 2027. Après cette date, elle sera effacée définitivement.",
        "",
        "Voir la corbeille : https://acme.example.test/trash",
        "",
        "Une fois restaurée, elle reviendra dans votre espace privé.",
      ].join("\n"),
    )
    expect(mail.html).toContain('<a href="https://acme.example.test/trash"')
    expect(mail.html).toContain("<strong>22 janvier 2027</strong>")
  })

  it("should list several pages in one email", () => {
    const mail = trashMail({ ...INPUT, titles: ["Offre 2027", "Notes", "Budget"] })
    expect(mail.subject).toBe("Léa Roux a mis 3 de vos pages à la corbeille · Acme")
    expect(mail.text).toContain(
      ["Trois de vos pages privées y étaient rangées et sont parties avec lui :", "- Offre 2027", "- Notes", "- Budget", "", "Vous pouvez les restaurer jusqu'au 22 janvier 2027. Après cette date, elles seront effacées définitivement."].join("\n"),
    )
    expect(mail.text).toContain("Une fois restaurées, elles reviendront dans votre espace privé.")
    expect(mail.html).toContain("<li>Offre 2027</li><li>Notes</li><li>Budget</li>")
  })

  it("should name 20 pages at most and count the others", () => {
    const mail = trashMail({ ...INPUT, titles: Array.from({ length: 22 }, (_, at) => `Page ${at + 1}`) })
    expect(mail.text).toContain("22 de vos pages privées")
    expect(mail.text).toContain("- Page 20\n- et 2 autres\n")
    expect(mail.text).not.toContain("Page 21")
  })

  it("should escape every text it receives in the HTML and keep the subject on one line", () => {
    const hostile = '<b>"x"</b>'
    const mail = trashMail({ ...INPUT, by: hostile, folder: hostile, titles: [`${hostile}\r\nBcc: x@example.test`], brand: { displayName: hostile, logoUrl: null } })
    expect(mail.html).not.toContain("<b>")
    expect(mail.subject).not.toMatch(/[\r\n]/)
  })

  it("should leave without a link when the organisation has no trusted address", () => {
    const mail = trashMail({ ...INPUT, trashUrl: null })
    expect(mail.html).not.toContain("<a ")
    expect(mail.text).not.toContain("Voir la corbeille")
    expect(mail.text).toContain("Vous pouvez la restaurer jusqu'au 22 janvier 2027.")
  })

  it.each([
    { purge: "the first of a month", purgeAt: "2027-03-01T10:00:00.000Z", day: "28 février 2027" },
    { purge: "just after midnight, the day after the clocks go forward", purgeAt: "2027-03-28T22:30:00.000Z", day: "28 mars 2027" },
    { purge: "late on the day the clocks go back", purgeAt: "2027-10-31T22:30:00.000Z", day: "30 octobre 2027" },
  ])("should announce the day before the purge when it falls on $purge", ({ purgeAt, day }) => {
    expect(trashMail({ ...INPUT, purgeAt }).text).toContain(`jusqu'au ${day}.`)
  })
})
