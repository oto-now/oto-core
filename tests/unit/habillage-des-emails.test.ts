// @vitest-environment node
// L'habillage des emails du paquet aux couleurs de l'hôte (`PLATFORM_MAIL_*`, `mailStyles` de `cli/mail.mjs`) :
// l'invitation (`server/mail.ts`) et l'email groupé des commentaires (`cli/comments-mail.mjs`). Sans variable,
// l'habillage d'avant, au caractère près ; une valeur que l'habillage n'admet pas ne compte pas.
import { afterEach, describe, expect, it, vi } from "vitest"
import { commentsDigestMail } from "../../packages/plateforme/cli/comments-mail.mjs"
import { MAIL_STYLES, mailStyles } from "../../packages/plateforme/cli/mail.mjs"
import { invitationMail } from "../../packages/plateforme/server/mail"

const HOTE = {
  PLATFORM_MAIL_BUTTON_COLOR: "#3A1430",
  PLATFORM_MAIL_BUTTON_TEXT_COLOR: "#fff",
  PLATFORM_MAIL_INK_COLOR: "#2a1023",
  PLATFORM_MAIL_HAIRLINE_COLOR: "#ECE4EA",
  PLATFORM_MAIL_BACKGROUND_COLOR: "#F7F3F6",
  PLATFORM_MAIL_LOGO_URL: "https://cdn.example.invalid/plateforme.png",
}

const INVITATION = {
  to: "camille@example.invalid",
  brand: { displayName: "Atelier Nord", logoUrl: null },
  inviterName: "Léa Durand",
  origin: "https://atelier.example.invalid",
}

const COMMENTAIRES = {
  to: "claire@example.invalid",
  orgName: "Acme",
  logoUrl: null,
  origin: "https://acme.example.invalid",
  lines: [{ title: "Offre", path: "ventes/offre", threadId: "f1", author: "Léa Roux", viaAssistant: false, mentioned: false, text: "Le tarif est-il à jour ?" }],
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("mail styling of the host", () => {
  it("should keep the former styling to the character without any host variable", () => {
    expect(mailStyles({})).toEqual({
      body: "margin:0;padding:24px 12px;background-color:#f4f4f5;color:#18181b;font-family:Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5",
      card: "max-width:560px;margin:0 auto;padding:32px;background-color:#ffffff;border-radius:8px",
      button: "display:inline-block;padding:12px 24px;background-color:#18181b;color:#ffffff;border-radius:6px;text-decoration:none;font-weight:bold",
      note: "margin:0 0 16px;font-size:14px;color:#52525b",
      section: "margin:0 0 24px;padding:20px 0 0;border-top:1px solid #e4e4e7",
      quote: "margin:0 0 16px;padding:0 0 0 12px;border-left:3px solid #d4d4d8;color:#3f3f46",
      logoUrl: null,
    })
    expect(MAIL_STYLES).toEqual(mailStyles({}))
    expect(invitationMail(INVITATION).html).toContain(`<a href="https://atelier.example.invalid/login?login_hint=camille%40example.invalid&amp;first_screen=register" style="${MAIL_STYLES.button}">`)
    expect(commentsDigestMail(COMMENTAIRES).html).toContain(`<div style="${MAIL_STYLES.section}">`)
    expect([invitationMail(INVITATION).html, commentsDigestMail(COMMENTAIRES).html].map((html) => html.includes("<img"))).toEqual([false, false])
  })

  it("should put the colours and the platform logo of the host in the HTML of the invitation and of the comments email", () => {
    for (const [nom, valeur] of Object.entries(HOTE)) vi.stubEnv(nom, valeur)
    const invitation = invitationMail(INVITATION).html
    const commentaires = commentsDigestMail({ ...COMMENTAIRES, styles: mailStyles(process.env) }).html
    for (const html of [invitation, commentaires]) {
      expect(html).toContain("background-color:#F7F3F6;color:#2a1023;")
      expect(html).toContain("background-color:#3A1430;color:#fff;")
      expect(html).toContain('<img src="https://cdn.example.invalid/plateforme.png" alt=""')
    }
    expect(commentaires).toContain("border-top:1px solid #ECE4EA")
    expect(commentaires).toContain("border-left:3px solid #ECE4EA")
    // Le logo de l'organisation passe avant celui de la plateforme.
    const avecLogo = { displayName: "Atelier Nord", logoUrl: "https://cdn.example.invalid/atelier.png" }
    expect(invitationMail({ ...INVITATION, brand: avecLogo }).html).not.toContain("plateforme.png")
    expect(commentsDigestMail({ ...COMMENTAIRES, logoUrl: avecLogo.logoUrl, styles: mailStyles(process.env) }).html).not.toContain("plateforme.png")
  })

  it("should change only the page background with PLATFORM_MAIL_BACKGROUND_COLOR alone", () => {
    const styles = mailStyles({ PLATFORM_MAIL_BACKGROUND_COLOR: " #F7F3F6 " })
    expect(styles).toEqual({ ...MAIL_STYLES, body: MAIL_STYLES.body.replace("background-color:#f4f4f5;", "background-color:#F7F3F6;") })
    vi.stubEnv("PLATFORM_MAIL_BACKGROUND_COLOR", "#F7F3F6")
    const invitation = invitationMail(INVITATION).html
    expect(invitation).toContain('<body style="margin:0;padding:24px 12px;background-color:#F7F3F6;color:#18181b;')
    expect(invitation).not.toContain("#f4f4f5")
    // La carte reste blanche.
    expect(invitation).toContain(`<div style="${MAIL_STYLES.card}">`)
  })

  it("should ignore a colour that is not #rgb or #rrggbb and a logo that is not https, keeping the neutral value", () => {
    const styles = mailStyles({
      PLATFORM_MAIL_BUTTON_COLOR: "red",
      PLATFORM_MAIL_BUTTON_TEXT_COLOR: '#fff;background:url("https://x.invalid")',
      PLATFORM_MAIL_INK_COLOR: "#12345",
      PLATFORM_MAIL_HAIRLINE_COLOR: '#eee"><script>',
      PLATFORM_MAIL_BACKGROUND_COLOR: "gainsboro",
      PLATFORM_MAIL_LOGO_URL: "http://cdn.example.invalid/plateforme.png",
    })
    expect(styles).toEqual(MAIL_STYLES)
  })
})
