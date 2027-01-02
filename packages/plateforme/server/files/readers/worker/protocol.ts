// Ce que se disent le fil principal (`run.ts`) et le worker des lecteurs (`entry.ts`) : le travail donné au démarrage,
// les demandes et les réponses. Types seuls, lus des deux côtés. Sans lui, chaque côté supposerait la forme de l'autre.
import type { OfficeLimits } from "../opc"
import type { ReaderStatus } from "../status"

/** Les formats lus dans le worker. */
export type OfficeFormat = "xlsx" | "docx"

/** Le travail d'un worker, passé au démarrage (`workerData`) : le format, le nom et les octets du fichier, les bornes. */
export type WorkerJob = { format: OfficeFormat; name: string; bytes: Uint8Array; limits: OfficeLimits }

/** Une demande : le plan, ou le texte d'une partie. */
export type WorkerRequest = { op: "outline" } | { op: "text"; part: string }

/** Une réponse à la demande `id` : son résultat, un statut, ou une erreur inattendue, servie `failed`, dont le texte ne sort pas du worker. */
export type WorkerReply = { id: number } & ({ result: unknown } | { status: ReaderStatus } | { failed: true })
