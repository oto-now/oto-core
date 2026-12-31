// L'inscription libre (E12-S01, ADR-023) : une personne vérifiée crée une organisation, autant qu'elle en veut (décision
// du 2026-10-01 : aucune borne de leur nombre dans le paquet, l'hôte borne par `admit` s'il le veut ; seule la répétition des aperçus est bornée, `countPreview`), et en devient l'administratrice, si l'hôte l'active (`signup` de `handlePlateforme`). Chaque refus se décide ici, avant
// l'écriture (ADR-012 § 3) ; `signup_org` en est la seconde barrière et tient la création en une transaction. Les
// adresses sont celles du point de création de l'hôte (`OrgCreationHook`, E09-S02), contrôlées comme pour une création
// par l'équipe plateforme : une organisation sans adresse n'existe pour personne (ADR-004). Sans ce module, seule
// l'équipe plateforme crée une organisation.
import { signupSchema } from "../../schemas"
import type { SignupConflict } from "../../schemas/admin"
import type { PlatformDb } from "../db"
import { fromDatabaseError, invalidInput, isPlatformError, PlatformError, uniqueConstraint } from "../errors"
import { SlidingWindow } from "../sliding-window"
import { createConflict, type OrgDraft } from "./orgs"
import { applicationAddresses, setupAddresses, type AddressSetup, type CreationAddresses, type OrgCreationHook } from "./org-creation"

/**
 * Ce que l'hôte passe pour activer l'inscription : son point de création (les adresses de la nouvelle organisation), et
 * `admit`, son contrôle d'abus (captcha, débit, domaines jetables) : un texte refuse l'inscription avec ce texte, `null`
 * l'admet ; une exception devient une panne sans son message. `acceptedTerms` : la case des conditions de l'hôte cochée
 * (`accepted_terms`), qu'il exige et dont il garde la preuve ; le paquet ne la juge pas.
 */
export type SignupOptions = {
  orgCreation: OrgCreationHook
  admit?(input: { email: string; request: Request; acceptedTerms: boolean }): string | null | undefined | Promise<string | null | undefined>
}

export type SignupResult =
  | { created: false; org: OrgDraft; addresses: CreationAddresses }
  | { created: true; org: OrgDraft & { id: string }; hosts: string[]; setup: AddressSetup[] | null }

/** Aperçus au plus par personne, par minute et par jour glissants, dans le processus. */
const PREVIEWS_PER_MINUTE = 20
const PREVIEWS_PER_DAY = 200

const recentPreviews = new SlidingWindow([
  { max: PREVIEWS_PER_MINUTE, ms: 60_000 },
  { max: PREVIEWS_PER_DAY, ms: 24 * 60 * 60_000 },
])

/** Oublie les aperçus comptés, comme un processus neuf : pour une suite de tests qui en demande plus que la borne. */
export function forgetRecentPreviews(): void {
  recentPreviews.clear()
}

/**
 * Compte un aperçu de la personne (son email vérifié, normalisé), ou le refuse au-delà d'une borne (`rate_limited`,
 * `retry_after_s`). Un appel compte pour un, quel que soit le nombre de variantes qu'il essaie.
 */
function countPreview(email: string): void {
  const retryAfter = recentPreviews.count(email)
  if (retryAfter === null) return
  throw new PlatformError("rate_limited", `Too many sign-up previews: ${PREVIEWS_PER_MINUTE} per minute and ${PREVIEWS_PER_DAY} per day at most. Retry in ${retryAfter} s.`, { retry_after_s: retryAfter })
}

/** Le contrôle d'abus de l'hôte ; son exception, ni servie ni journalisée avec son message. */
async function admitted(signup: SignupOptions, input: { email: string; request: Request; acceptedTerms: boolean }): Promise<void> {
  if (!signup.admit) return
  let refused: string | null | undefined
  try {
    refused = await signup.admit(input)
  } catch {
    console.error("[platform] signUp: the host's admit check failed")
    throw new PlatformError("internal", "Internal error.")
  }
  // `text` : l'écran le dit tel quel, dans la langue de l'hôte (le message d'une erreur ne passe pas à l'écran).
  if (typeof refused === "string" && refused.trim()) throw new PlatformError("forbidden", refused, { reason: "signup_refused", text: refused })
}

/** Un essai : les adresses de l'hôte, et l'organisation créée, ou ce qui est pris. */
type Attempt = { addresses: CreationAddresses; id: string | null; taken?: never } | { taken: { error: PlatformError; field: SignupConflict["field"]; host?: string } }

/** Ce qui est pris ; l'adresse que le refus nomme l'emporte sur `host`, la première de l'essai. */
function taken(error: PlatformError, field: SignupConflict["field"], host?: string): Attempt {
  const named = error.details?.host
  return { taken: { error, field, host: typeof named === "string" ? named : host } }
}

/** Lève à la fin d'un essai à blanc, pour que sa transaction s'annule. */
const DRY_RUN = new Error("dry run")

/**
 * Demande les adresses de l'hôte, puis joue `signup_org`, gardé seulement si `keep`. L'aperçu joue la création elle-même
 * et l'annule : la RLS cache les autres organisations à l'appelant, et seules les contraintes de la base disent
 * qu'un slug ou un préfixe est pris.
 */
async function attempt(db: PlatformDb, signup: SignupOptions, draft: OrgDraft, keep: boolean): Promise<Attempt> {
  const { slug, name, prefix } = draft
  let addresses: CreationAddresses
  try {
    addresses = await applicationAddresses(db, signup.orgCreation, slug, [])
  } catch (error) {
    if (isPlatformError(error) && error.code === "conflict") return taken(error, "org")
    throw error
  }
  const { hosts } = addresses
  if (hosts.length === 0) {
    console.error("[platform] signUp: the organisation creation hook gave no address")
    throw new PlatformError("internal", "Internal error.")
  }
  try {
    // Sa propre transaction : un refus de `signup_org` la perd, et `createConflict` relit dans une autre. Sous le rôle du
    // serveur : `signup_org` croit les adresses que l'hôte a données.
    const id = await db.tx(async (sql) => {
      const [row] = await sql<{ id: string }[]>`
        select platform.signup_org(p_name => ${name}, p_slug => ${slug}, p_prefix => ${prefix}, p_hosts => ${hosts}::text[]) as id`
      if (!keep) throw DRY_RUN
      return row.id
    }, "server")
    return { addresses, id }
  } catch (failure) {
    if (failure === DRY_RUN) return { addresses, id: null }
    if (isPlatformError(failure)) throw failure
    // Ce que rejette `db.tx` n'a pas de type : une erreur de la base porte `code` et `message`.
    const error = failure as { code?: string; message?: string }
    const conflict = await createConflict(db, error, draft, hosts)
    if (!conflict) throw fromDatabaseError(error, "signUp: signup_org")
    return uniqueConstraint(error) === "orgs_prefix_key" ? taken(conflict, "prefix") : taken(conflict, "org", hosts[0])
  }
}

/** Variantes essayées au plus : au-delà, la personne choisit elle-même. */
const VARIANTS_TRIED = 8

/** `base` suivie d'un numéro, dans la borne du champ (`orgSlugSchema`, `toolPrefixSchema`). */
function numbered(base: string, suffix: string, max: number): string {
  return base.slice(0, max - suffix.length).replace(/-$/, "") + suffix
}

/**
 * Une variante libre de ce qui est pris : seul le champ pris change (`atelier-nord-2`, `ateliernord2`), chaque essai joué
 * comme l'aperçu ; une adresse que l'hôte refuse (`invalid_arguments`) laisse essayer la suivante. `undefined` si aucune
 * n'est libre, ou sur une panne : le refus d'origine se dit alors sans elle.
 */
async function freeVariant(db: PlatformDb, signup: SignupOptions, draft: OrgDraft, field: SignupConflict["field"]): Promise<SignupConflict["suggestion"]> {
  const rank = { org: 1, prefix: 1 }
  let { slug, prefix } = draft
  for (let tried = 0; tried < VARIANTS_TRIED; tried++) {
    rank[field] += 1
    if (field === "org") slug = numbered(draft.slug, `-${rank.org}`, 40)
    else prefix = numbered(draft.prefix, `${rank.prefix}`, 12)
    try {
      const result = await attempt(db, signup, { ...draft, slug, prefix }, false)
      if (!result.taken) return { org: slug, prefix, host: result.addresses.hosts[0] }
      field = result.taken.field
    } catch (error) {
      if (!isPlatformError(error)) throw error
      if (error.code !== "invalid_arguments") return undefined
      field = "org"
    }
  }
  return undefined
}

/**
 * Inscrit une organisation, en deux temps comme `createOrg` (AC-6, AC-7) : Zod ; email vérifié de l'appelant ; pour un aperçu, sa borne (`countPreview`) ; `admit` de l'hôte ; adresses de l'hôte, prises refusées ;
 * sans `confirm`, la création est jouée puis annulée : rien n'est gardé, et un préfixe pris se dit dès l'aperçu. Confirmé, `signup_org` crée l'identité s'il le faut, l'organisation, son arbre, ses
 * adresses et son administrateur ; puis le point de l'hôte termine ses adresses (`created`). Un refus `conflict` nomme le champ pris et propose une variante libre (`SignupConflict`).
 * Une création confirmée ne se compte que si son nom est pris, avant les variantes : aboutie, elle n'est ni comptée ni refusée par la borne.
 */
export async function signUp(
  db: PlatformDb,
  caller: { email: string },
  input: unknown,
  { signup, request }: { signup: SignupOptions; request: Request },
): Promise<SignupResult> {
  const parsed = signupSchema.safeParse(input)
  if (!parsed.success) throw invalidInput(parsed.error)
  const email = caller.email.trim().toLowerCase()
  if (!email) throw new PlatformError("forbidden", "Sign up needs a verified email address.", { reason: "email_required" })
  const { org: slug, name, prefix, confirm } = parsed.data
  if (!confirm) countPreview(email)
  await admitted(signup, { email, request, acceptedTerms: parsed.data.accepted_terms === true })

  const draft: OrgDraft = { slug, name, prefix, host: null }
  const result = await attempt(db, signup, draft, confirm === true)
  if (result.taken) {
    if (confirm) countPreview(email)
    const { error, field, host } = result.taken
    const details: SignupConflict = { field, host, suggestion: await freeVariant(db, signup, draft, field) }
    throw new PlatformError("conflict", error.message, details)
  }
  const { addresses, id } = result
  if (id === null) return { created: false, org: draft, addresses }
  const { hosts } = addresses
  return { created: true, org: { ...draft, host: hosts[0] ?? null, id }, hosts, setup: await setupAddresses(signup.orgCreation, slug, hosts) }
}
