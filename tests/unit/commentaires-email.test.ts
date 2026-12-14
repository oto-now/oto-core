// @vitest-environment node
// L'email groupé des commentaires, en fonctions pures (`cli/comments-mail.mjs`) : qui un commentaire prévient, la
// fenêtre d'une heure, l'adresse des liens, l'extrait et le modèle. Le passage sur une base est dans
// `tests/integration/commentaires-email.test.ts`.
import { describe, expect, it } from "vitest"
import { COMMENT_THREAD_PARAM } from "../../packages/plateforme/schemas/comments"
import {
  type DigestLine,
  commentsDigestMail,
  digestSubject,
  excerpt,
  EXCERPT_CHARS,
  isDue,
  linkOrigin,
  managersOf,
  recipientsOf,
  SUBJECT_NAME_CHARS,
  THREAD_PARAM,
} from "../../packages/plateforme/cli/comments-mail.mjs"

const MINUTE = 60_000

describe("recipients of a comment", () => {
  it("should notify the mentioned people, the thread author and the earlier participants of a reply, the managers of the page for a new thread, and never the author", () => {
    const reply = { author: "lea", mentions: [], first: false, threadAuthor: "marc", earlierAuthors: ["marc", "ada", "lea"], managers: ["claire"] }
    const opening = { author: "marc", mentions: [], first: true, threadAuthor: "marc", earlierAuthors: [], managers: ["claire", "marc"] }

    expect({
      reply: recipientsOf(reply),
      replyWithMention: recipientsOf({ ...reply, mentions: ["paul", "marc", "lea"] }),
      // L'auteur du fil a été oublié, comme l'auteur du commentaire d'un assistant resté sans personne.
      replyToForgotten: recipientsOf({ ...reply, threadAuthor: null, earlierAuthors: [] }),
      opening: recipientsOf(opening),
      openingWithoutTeam: recipientsOf({ ...opening, managers: [], mentions: ["paul"] }),
    }).toEqual({
      reply: ["marc", "ada"],
      replyWithMention: ["paul", "marc", "ada"],
      replyToForgotten: [],
      opening: ["claire"],
      openingWithoutTeam: ["paul"],
    })
  })
})

describe("managers of a page", () => {
  it("should name the administrators of an organisation page, the leads of a team folder, the person of her space, and whoever has full access on it", () => {
    const facts = { ownerKind: "org", ownerUser: null, admins: ["ada"], teamLeads: [], fullAccess: [] }

    expect({
      organisation: managersOf(facts),
      // Un administrateur ne gère un dossier d'équipe que par une règle : ses responsables seuls.
      team: managersOf({ ...facts, ownerKind: "team", teamLeads: ["claire", "lea"] }),
      teamWithoutLead: managersOf({ ...facts, ownerKind: "team" }),
      personal: managersOf({ ...facts, ownerKind: "user", ownerUser: "marc" }),
      unknownOwner: managersOf({ ...facts, ownerKind: null }),
      fullAccess: managersOf({ ...facts, ownerKind: "team", teamLeads: ["claire"], fullAccess: ["marc", "claire"] }),
    }).toEqual({
      organisation: ["ada"],
      team: ["claire", "lea"],
      teamWithoutLead: [],
      personal: ["marc"],
      unknownOwner: [],
      fullAccess: ["claire", "marc"],
    })
  })
})

describe("hour of a person", () => {
  it("should let an email leave without a previous one, or an hour after it, within the slack of the hourly task", () => {
    const now = new Date("2026-11-12T10:00:00Z")
    const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE)

    expect([isDue(null, now), isDue(ago(10), now), isDue(ago(54), now), isDue(ago(55), now), isDue(ago(60), now), isDue(ago(180), now)]).toEqual([true, false, false, true, true, true])
  })
})

describe("origin of the links", () => {
  it("should take an address of the organisation, out of the development machine first, in https, and none without an address", () => {
    expect([linkOrigin(["demo.localhost", "b.example.invalid", "a.example.invalid"]), linkOrigin(["demo.localhost"]), linkOrigin([])]).toEqual([
      "https://a.example.invalid",
      "http://demo.localhost",
      null,
    ])
  })
})

describe("excerpt of a comment", () => {
  it("should keep a short text, cut a long one at 200 characters with an ellipsis, and never split a surrogate pair", () => {
    const long = "a".repeat(EXCERPT_CHARS + 50)
    // Une paire de substitution à cheval sur la coupe : l'emoji entier part, jamais sa première moitié.
    const astride = `${"a".repeat(EXCERPT_CHARS - 2)}${String.fromCodePoint(0x1f600)}suite`

    expect({
      short: excerpt("  Un texte\nsur deux lignes.  "),
      atLimit: excerpt("a".repeat(EXCERPT_CHARS)).length,
      long: [excerpt(long).length, excerpt(long).endsWith("a…")],
      astride: [excerpt(astride), excerpt(astride).isWellFormed()],
    }).toEqual({
      short: "Un texte sur deux lignes.",
      atLimit: EXCERPT_CHARS,
      long: [EXCERPT_CHARS, true],
      astride: [`${"a".repeat(EXCERPT_CHARS - 2)}…`, true],
    })
  })
})

describe("grouped email of the comments", () => {
  const line: DigestLine = { title: "Offre <tarifaire>", path: "ventes/offre", threadId: "f1", author: "Léa Roux", viaAssistant: false, mentioned: false, text: "Le tarif est-il à jour ?" }
  const input = { to: "claire@example.invalid", orgName: "Acme & Fils", logoUrl: "https://cdn.example.invalid/logo.png", origin: "https://acme.example.invalid" }

  it("should name the page, the organisation, and for one comment its author and whether it mentions the person, in the subject", () => {
    const subject = (lines: DigestLine[]) => digestSubject({ orgName: input.orgName, lines })
    const devis = { ...line, title: "Devis", path: "ventes/devis", threadId: "f2" }

    expect({
      one: subject([line]),
      mentioned: subject([{ ...line, viaAssistant: true, mentioned: true }]),
      formerMember: subject([{ ...line, author: null }]),
      onePage: subject([line, { ...line, threadId: "f3" }]),
      twoPages: subject([line, devis, line]),
      threePages: subject([line, devis, { ...devis, title: "Facture", path: "ventes/facture" }]),
    }).toEqual({
      one: "Léa Roux a commenté « Offre <tarifaire> » · Acme & Fils",
      mentioned: "Assistant de Léa Roux vous mentionne sur « Offre <tarifaire> » · Acme & Fils",
      formerMember: "Ancien membre a commenté « Offre <tarifaire> » · Acme & Fils",
      onePage: "2 nouveaux commentaires sur « Offre <tarifaire> » · Acme & Fils",
      twoPages: "3 nouveaux commentaires sur « Offre <tarifaire> » et 1 autre page · Acme & Fils",
      threePages: "3 nouveaux commentaires sur « Offre <tarifaire> » et 2 autres pages · Acme & Fils",
    })
  })

  it("should keep the subject on one line and bound the title and the name of the organisation", () => {
    const subject = digestSubject({ orgName: `Acme\n${"o".repeat(200)}`, lines: [{ ...line, title: `Bcc: x\r\n${"t".repeat(300)}` }] })

    expect(subject).not.toMatch(/[\r\n]/)
    expect(subject).toBe(`Léa Roux a commenté « Bcc: x ${"t".repeat(SUBJECT_NAME_CHARS - 8)}… » · Acme ${"o".repeat(SUBJECT_NAME_CHARS - 6)}…`)
  })

  it("should open a page on the thread with the parameter the page reads", () => {
    expect(THREAD_PARAM).toBe(COMMENT_THREAD_PARAM)
  })

  it("should gather the comments by page then by thread (title, each author, who mentions the person, excerpt, one link per thread that opens it) and carry nothing else of a comment (AC6)", () => {
    const long = `${"Un très long commentaire. ".repeat(20)}FIN-DU-TEXTE`
    const mail = commentsDigestMail({
      ...input,
      lines: [
        { ...line, mentioned: true },
        { ...line, title: "Devis", path: "ventes/devis/modèle", threadId: "f2", author: "Marc Petit", viaAssistant: true, text: long },
        { ...line, author: null },
        { ...line, threadId: "f3", author: "Ada Lim" },
      ],
    })

    expect({ to: mail.to, subject: mail.subject }).toEqual({ to: "claire@example.invalid", subject: "4 nouveaux commentaires sur « Offre <tarifaire> » et 1 autre page · Acme & Fils" })
    expect(mail.text.split("\n")).toEqual([
      "Bonjour,",
      "",
      "4 nouveaux commentaires vous concernent sur les pages de l'organisation Acme & Fils.",
      "",
      // Une page commentée trois fois se lit en un bloc, à la place de son premier commentaire ; chaque fil a son lien.
      "Offre <tarifaire>",
      "- Léa Roux, qui vous mentionne : « Le tarif est-il à jour ? »",
      "- Ancien membre : « Le tarif est-il à jour ? »",
      "Voir les commentaires et répondre : https://acme.example.invalid/n/ventes/offre?fil=f1",
      "- Ada Lim : « Le tarif est-il à jour ? »",
      "Voir le commentaire et répondre : https://acme.example.invalid/n/ventes/offre?fil=f3",
      "",
      "Devis",
      `- Assistant de Marc Petit : « ${excerpt(long)} »`,
      "Voir le commentaire et répondre : https://acme.example.invalid/n/ventes/devis/mod%C3%A8le?fil=f2",
      "",
      "Vous recevez au plus un email par heure : il réunit les commentaires arrivés depuis le précédent.",
    ])
    expect([mail.text.includes("FIN-DU-TEXTE"), mail.html.includes("FIN-DU-TEXTE")]).toEqual([false, false])
  })

  it("should name a member without a name, and the assistant of one, without inventing a name", () => {
    const unnamed = { ...line, author: "Un membre", unnamed: true }
    const mail = commentsDigestMail({ ...input, lines: [unnamed, { ...unnamed, viaAssistant: true }] })

    expect(mail.text.split("\n").filter((ligne) => ligne.startsWith("- "))).toEqual([
      "- Un membre : « Le tarif est-il à jour ? »",
      "- Assistant d'un membre : « Le tarif est-il à jour ? »",
    ])
  })

  it("should escape what it puts in the HTML, and show a logo only from an https address", () => {
    const html = (logoUrl: unknown) => commentsDigestMail({ ...input, logoUrl, lines: [{ ...line, text: `<script>alert("x")</script>` }] }).html

    expect(html(input.logoUrl)).toContain(">Offre &lt;tarifaire&gt;</h2>")
    expect(html(input.logoUrl)).toContain(">Léa Roux</p>")
    expect(html(input.logoUrl)).toContain(">« &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; »</p>")
    expect(html(input.logoUrl)).toContain('<h1 style="margin:0 0 24px;font-size:22px;line-height:1.3">Acme &amp; Fils</h1>')
    expect(html(input.logoUrl)).toMatch(/<a href="https:\/\/acme\.example\.invalid\/n\/ventes\/offre\?fil=f1" style="[^"]+">Voir le commentaire et répondre<\/a>/)
    expect([input.logoUrl, "http://cdn.example.invalid/logo.png", "javascript:alert(1)", null].map((logo) => html(logo).includes("<img"))).toEqual([true, false, false, false])
  })
})
