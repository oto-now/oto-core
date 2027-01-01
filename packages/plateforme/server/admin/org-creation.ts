// Point d'extension de la création d'une organisation (E09-S02, fiche D24) : ce qui est propre à
// l'application hôte (sous-domaines d'une cellule, hébergement) vit chez elle, jamais dans le paquet ;
// sa route le passe à `handleAdminMcp` comme `verifyToken`. Ce module demande à l'application ses
// adresses, les contrôle comme la première adresse d'une création, et lui rend la main une fois
// l'organisation créée ; `createOrg` (`orgs.ts`) l'appelle. À part d'`orgs.ts`, qui passerait sinon
// la borne de lignes d'ESLint. Sans point branché, la création reste celle d'E08-S02.
import * as z from "zod/v4"
import type { PlatformDb } from "../db"
import type { PlatformError } from "../errors"
import { addressTaken, askApplication, orgOfHost } from "./hosts"

/** Une ligne de statut que rend l'application pour une adresse, après la création (AC4). */
export type AddressSetup = { host: string; status: string; line: string }

/** Le point de création que branche l'hôte ; `createOrg` décide tout ce qui est à lui avant de l'appeler. */
export type OrgCreationHook = {
  /**
   * Les adresses que l'application ajoute à la nouvelle organisation, demandées aux deux temps, après
   * les contrôles du service ; lever `PlatformError("invalid_arguments", …)` refuse la création avec
   * ce texte, toute autre exception devient une panne sans son message.
   *
   * Aussi appelé quand une adresse se rattache à une organisation existante (`admin_org add_host`), avec le
   * slug de celle-ci et cette seule adresse, avant toute écriture : mêmes refus, mais les adresses rendues ne
   * sont pas ajoutées, et `created` n'est pas appelé.
   */
  addresses(input: { slug: string; hosts: string[] }): string[] | Promise<string[]>
  /** Appelé une fois `create_org` réussi, avec toutes les adresses créées : une ligne de statut par adresse. */
  created(input: { slug: string; hosts: string[] }): Promise<AddressSetup[]>
}

/** Les adresses d'une création quand l'application en ajoute (AC2) : toutes, dans l'ordre, et les siennes. */
export type CreationAddresses = { hosts: string[]; added: string[] }

/** Le refus de la première adresse déjà servie par une organisation (`org_by_host`), dans l'ordre ; `null` si toutes sont libres. */
export async function takenAddress(db: PlatformDb, hosts: readonly string[]): Promise<PlatformError | null> {
  for (const address of hosts) if (await orgOfHost(db, address)) return addressTaken(address)
  return null
}

/**
 * Les adresses que l'application ajoute (AC2, AC3, AC6), demandées une fois les contrôles du service
 * passés : son refus `invalid_arguments` passe tel quel ; chaque adresse rendue repasse `hostSchema`,
 * doublons retirés, puis le contrôle d'adresse prise, avant toute écriture.
 */
export async function applicationAddresses(
  db: PlatformDb,
  hook: OrgCreationHook,
  slug: string,
  passed: readonly string[],
): Promise<CreationAddresses> {
  const returned = await askApplication(hook, slug, passed, "createOrg")
  const added = [...new Set(returned)].filter((address) => !passed.includes(address))
  const taken = await takenAddress(db, added)
  if (taken) throw taken
  return { hosts: [...passed, ...added], added }
}

const SETUP_LINES = z.array(z.object({ host: z.string(), status: z.string(), line: z.string() }))

/**
 * Ce que l'application a fait des adresses créées (AC4) ; `null` quand elle a échoué (AC5) :
 * l'organisation reste créée, et ce qu'elle a levé n'est ni servi ni journalisé.
 */
export async function setupAddresses(hook: OrgCreationHook, slug: string, hosts: readonly string[]): Promise<AddressSetup[] | null> {
  try {
    const parsed = SETUP_LINES.safeParse(await hook.created({ slug, hosts: [...hosts] }))
    if (parsed.success) return parsed.data
    console.error(`[platform] createOrg: ${slug} created, the creation hook gave no status line per address`)
  } catch {
    console.error(`[platform] createOrg: ${slug} created, the creation hook could not finish setting up its addresses`)
  }
  return null
}
