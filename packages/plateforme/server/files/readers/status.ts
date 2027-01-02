// Les statuts terminaux d'une lecture (`lecture-des-fichiers.md` § L'aperçu au dépôt) et l'erreur qui en lève un. Module
// sans import : le worker des lecteurs (`worker/entry.ts`) le lit sans tirer les schémas du paquet (zod) dans son
// script. Sans lui, un lecteur qui court dans le worker n'aurait pas de quoi dire qu'un fichier est illisible.

/** Les statuts terminaux d'une lecture (`lecture-des-fichiers.md` § L'aperçu au dépôt), et les deux qui se retentent : `timeout`, et `busy`, une autre lecture en cours. */
export const READER_STATUSES = ["unsupported", "encrypted", "empty", "too_large", "rejected_dtd", "failed", "timeout", "busy"] as const

export type ReaderStatusCode = (typeof READER_STATUSES)[number]

/** Un fichier illisible : son statut, et ce qui le dit à l'assistant (300 caractères au plus). */
export type ReaderStatus = { status: ReaderStatusCode; detail?: string }

/** Pourquoi un lecteur a échoué (`failed`), tel que le log serveur le dit : cette liste, jamais le message d'une erreur. */
export const READER_FAILURES = ["reader_threw", "worker_threw", "worker_exited", "not_a_document", "unknown_status", "bad_header", "bad_part", "text_not_a_string"] as const

export type ReaderFailureCode = (typeof READER_FAILURES)[number]

/** L'échec d'un lecteur du paquet, sa cause en code : son message d'origine peut citer le contenu du fichier, il reste où il est né. */
export class ReaderFailure extends Error {
  constructor(readonly failure: ReaderFailureCode) {
    super(failure)
    this.name = "ReaderFailure"
  }
}

/**
 * Un statut levé : par `text(part)`, qui rend une chaîne et n'a pas d'autre moyen de dire qu'une partie est illisible
 * (trop grosse, mémoire), et par le code d'un lecteur qui le lève au lieu de le rendre. Le paquet le sert comme un
 * statut rendu par `read` ; toute autre erreur levée vaut `failed`.
 */
export class ReaderStatusError extends Error {
  readonly reader: ReaderStatus

  constructor(reader: ReaderStatus) {
    super(reader.detail ? `${reader.status}: ${reader.detail}` : reader.status)
    this.name = "ReaderStatusError"
    this.reader = reader
  }
}
