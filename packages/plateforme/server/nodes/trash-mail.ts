// L'email qui prévient une personne que sa page Privée est partie à la corbeille avec le dossier d'une autre (décidé par
// JB le 24/12/2026 ; `droits-d-acces.md` § Corbeille d'un dossier). Sans lui, sa page est purgée au bout de 30 jours sans
// que rien ne le lui dise : il fallait ouvrir la corbeille avant. Un seul email par personne et par suppression, qui ne
// nomme que ses propres pages et le dossier, par son titre à qui le lit, sinon par la seule adresse que sa corbeille lui
// montre ; aucun rappel avant la purge. Il part par le relais de l'hôte
// (`server/mail.ts`), une fois la corbeille écrite : ni son échec ni un hôte sans relais ne changent le geste.
import { escapeHtml } from "../../cli/mail.mjs"
import { linkOrigin } from "../../schemas/link-origin"
import { nodeReaders } from "../access"
import { readBrand, type Brand } from "../brand"
import type { PlatformDb } from "../db"
import { memberDirectory } from "../directory"
import { isPlatformError } from "../errors"
import { linkAddress, normalizeHost, type Identity, type OrgLinkBase } from "../identity"
import { cut } from "../journal"
import { brandedHtml, mailRelayConfigured, mailSender, type MailContent } from "../mail"
import { orgHosts, reachableHost } from "../organisations"

/** D'où part le lien de l'email, et quand il s'envoie. */
export type TrashMailOptions = {
  /** Les liens de l'organisation, déjà de confiance (`linkOrigin` et `linkParams` d'une route). */
  link?: OrgLinkBase
  /** Sinon l'origine appelée, lue d'un en-tête (MCP) : elle ne fait que choisir parmi les adresses de l'organisation. */
  calledOrigin?: string
  /** Exécute l'envoi après la réponse ; sans lui, l'envoi est attendu. */
  defer?: (task: () => Promise<void>) => void
}

/** Ce qui est parti : le dossier, sa date de purge, et les pages Privées d'autres personnes, avec leur personne. */
export type CarriedAway = { folder: { id: string; path: string; title: string }; purgeAt: string; pages: readonly { ownerId: string; title: string }[] }

export type TrashMailInput = {
  to: string
  brand: Pick<Brand, "displayName" | "logoUrl">
  /** Nom de qui a supprimé le dossier. */
  by: string
  /** Le titre du dossier pour qui le lit, sinon son adresse. */
  folder: string
  /** Les titres des pages de la personne, un au moins. */
  titles: readonly string[]
  purgeAt: string
  /** L'adresse de sa corbeille ; `null` quand l'organisation n'en a aucune de confiance : l'email part sans bouton. */
  trashUrl: string | null
}

/** Titres nommés au plus dans un email ; au-delà, leur nombre. */
const LISTED = 20
const NAME_CHARS = 120
const SUBJECT_CHARS = 60
/** Le fuseau des dates des écrans (`ui/format/dates.ts`). */
const DAY = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "long", year: "numeric" })
/** Le même jour en chiffres, pour compter en jours du calendrier. */
const DAY_NUMBERS = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" })
const IN_WORDS = ["Zéro", "Une", "Deux", "Trois", "Quatre", "Cinq", "Six", "Sept", "Huit", "Neuf", "Dix"]

/** Un nom sur une ligne, coupé à `max` caractères. */
const oneLine = (text: string, max: number) => cut(text.replace(/\s+/g, " ").trim(), max)

/**
 * Le dernier jour entier pour restaurer : la veille de la purge, qui peut passer à toute heure de son jour. Compté au
 * calendrier : retirer 24 heures se tromperait d'un jour autour d'un changement d'heure.
 */
function lastDayToRestore(purgeAt: string): string {
  const [year, month, day] = DAY_NUMBERS.format(new Date(purgeAt)).split("-").map(Number)
  return DAY.format(new Date(Date.UTC(year, month - 1, day - 1, 12)))
}

/** L'email, en français : sujet, texte et HTML, à la marque de l'organisation ; le HTML échappe tout ce qu'il reçoit. */
export function trashMail(input: TrashMailInput): MailContent {
  const { to, brand, trashUrl } = input
  const count = input.titles.length
  const one = count === 1
  const by = oneLine(input.by, NAME_CHARS)
  const titles = input.titles.slice(0, LISTED).map((title) => oneLine(title, NAME_CHARS))
  const more = count - titles.length
  const list = more > 0 ? [...titles, `et ${more} ${more === 1 ? "autre" : "autres"}`] : titles
  const day = lastDayToRestore(input.purgeAt)

  const moved = `${by} a mis le dossier « ${oneLine(input.folder, NAME_CHARS)} » à la corbeille.`
  const what = one
    ? `${moved} Votre page privée « ${titles[0]} » y était rangée : elle est partie avec lui.`
    : `${moved} ${IN_WORDS[count] ?? count} de vos pages privées y étaient rangées et sont parties avec lui :`
  const restore = one ? "Vous pouvez la restaurer jusqu'au" : "Vous pouvez les restaurer jusqu'au"
  const after = one ? "Après cette date, elle sera effacée définitivement." : "Après cette date, elles seront effacées définitivement."
  const back = one ? "Une fois restaurée, elle reviendra dans votre espace privé." : "Une fois restaurées, elles reviendront dans votre espace privé."

  const subjectName = oneLine(input.by, SUBJECT_CHARS)
  const subjectWhat = one ? `« ${oneLine(input.titles[0], SUBJECT_CHARS)} »` : `${count} de vos pages`
  return {
    to,
    subject: `${subjectName} a mis ${subjectWhat} à la corbeille · ${oneLine(brand.displayName, SUBJECT_CHARS)}`,
    text: [
      "Bonjour,",
      "",
      what,
      ...(one ? [] : list.map((title) => `- ${title}`)),
      "",
      `${restore} ${day}. ${after}`,
      ...(trashUrl ? ["", `Voir la corbeille : ${trashUrl}`] : []),
      "",
      back,
    ].join("\n"),
    html: brandedHtml(brand, (styles) => [
      `<p style="margin:0 0 16px">${escapeHtml(what)}</p>`,
      one ? null : `<ul style="margin:0 0 16px;padding:0 0 0 20px">${list.map((title) => `<li>${escapeHtml(title)}</li>`).join("")}</ul>`,
      `<p style="margin:0 0 24px">${restore} <strong>${day}</strong>. ${after}</p>`,
      trashUrl ? `<p style="margin:0 0 24px"><a href="${escapeHtml(trashUrl)}" style="${styles.button}">Voir la corbeille</a></p>` : null,
      `<p style="${styles.note}">${back}</p>`,
    ]),
  }
}

/** L'hôte d'une origine, port compris ; `null` sans origine lisible. */
function hostOf(origin: string | undefined): string | null {
  return origin && URL.canParse(origin) ? new URL(origin).host : null
}

/**
 * L'adresse de la corbeille : par les liens de confiance de la route, sinon par une adresse de l'organisation
 * (`org_domains`), la plus proche de l'adresse appelée. Celle-ci vient d'un en-tête qu'un appelant peut forger : le lien
 * d'un email envoyé à une autre personne ne se bâtit jamais sur elle (`security-patterns.md § XSS Prevention`).
 */
async function trashAddress(db: PlatformDb, identity: Identity, { link, calledOrigin }: TrashMailOptions): Promise<string | null> {
  if (link) return linkAddress(link, "/trash")
  const called = hostOf(calledOrigin)
  const host = reachableHost(await orgHosts(db, identity.org.id), called)
  // L'adresse appelée est bien celle de l'organisation : elle garde son port, sur le poste local seulement (`linkOrigin`).
  const origin = linkOrigin(host !== null && host === normalizeHost(called) ? called : host)
  return origin && linkAddress({ origin }, "/trash")
}

/** Le nom de qui supprime, jamais le début de son email (la règle de l'email des commentaires). */
function nameOf({ user }: Identity): string {
  return user.name && user.name !== user.email.split("@")[0] ? user.name : "Un membre"
}

async function sendAll(db: PlatformDb, identity: Identity, gone: CarriedAway, options: TrashMailOptions): Promise<void> {
  const titlesOf = new Map<string, string[]>()
  for (const { ownerId, title } of gone.pages) titlesOf.set(ownerId, [...(titlesOf.get(ownerId) ?? []), title])
  // Une personne partie de l'organisation n'a plus de corbeille à ouvrir, une fiche sans email rien où écrire.
  const people = (await memberDirectory(db, identity.org.id)).filter((person) => person.email && titlesOf.has(person.userId))
  if (people.length === 0) return
  const send = mailSender()
  const trashUrl = await trashAddress(db, identity, options)
  // Une page peut rester dans un dossier que sa personne ne lit plus : le titre actuel ne se dit qu'à qui le lit.
  const readers = await nodeReaders(db, identity, gone.folder.id, { trashed: true })
  const common = { brand: readBrand(identity.org), by: nameOf(identity), purgeAt: gone.purgeAt, trashUrl }
  let failed = 0
  // Un par un : un relais limite souvent les connexions et le débit, et refuserait une partie d'un envoi groupé.
  for (const person of people) {
    const folder = readers.has(person.userId) ? gone.folder.title : gone.folder.path
    try {
      await send(trashMail({ ...common, folder, to: person.email, titles: titlesOf.get(person.userId) ?? [] }))
    } catch {
      // Un envoi refusé n'arrête pas les autres : `mailSender` en a écrit le code au log.
      failed += 1
    }
  }
  if (failed > 0) console.error(`[platform] trashNode: ${failed} of ${people.length} page owners not told that their pages went to the trash`)
}

/**
 * Prévient chaque personne dont des pages Privées sont parties avec le dossier : un email par personne, jamais à qui
 * supprime. Ne lève jamais, la corbeille est déjà écrite ; un hôte sans relais, un échec d'envoi ou de lecture part au
 * log serveur, sans adresse ni titre.
 */
export async function tellPageOwners(db: PlatformDb, identity: Identity, gone: CarriedAway, options: TrashMailOptions): Promise<void> {
  if (gone.pages.length === 0) return
  if (!mailRelayConfigured()) {
    console.error("[platform] trashNode: private pages of other people went to the trash, and this host has no mail relay to tell them")
    return
  }
  const task = async () => {
    try {
      await sendAll(db, identity, gone, options)
    } catch (error) {
      // Un `PlatformError` a déjà son détail au log, sans adresse ni titre ; autre chose est un bogue, dit par son nom.
      console.error("[platform] trashNode: the page owners could not be told", isPlatformError(error) ? error.code : error instanceof Error ? error.name : "unknown")
    }
  }
  if (options.defer) options.defer(task)
  else await task()
}
