// Types de `comments-mail.mjs`, dont le serveur du paquet importe la règle des destinataires
// (`server/comments/followed.ts`) : un hôte compile le paquet sans `allowJs`, et sans ce fichier l'import y prend le
// type `any` implicite, refusé par `next build` (job `packed-host-build`).
import type { MailStyles } from "./mail.mjs"

export declare const MAIL_WINDOW_MS: number
export declare const WINDOW_SLACK_MS: number
export declare const EXCERPT_CHARS: number
export declare const SUBJECT_NAME_CHARS: number
export declare const THREAD_PARAM: string

export type NotifiedComment = {
  author: string | null
  mentions: readonly string[]
  first: boolean
  threadAuthor: string | null
  earlierAuthors: readonly string[]
  managers: readonly string[]
}

export type PageManagerFacts = {
  ownerKind: string | null
  ownerUser: string | null
  admins: readonly string[]
  teamLeads: readonly string[]
  fullAccess: readonly string[]
}

export declare function managersOf(facts: PageManagerFacts): string[]

export declare function recipientsOf(comment: NotifiedComment): string[]

export declare function isDue(lastSentAt: Date | null, now: Date): boolean
export declare function dueBefore(now: Date): Date
export declare function linkOrigin(hosts: readonly string[]): string | null
export declare function threadUrl(origin: string, path: string, threadId: string): string
export declare function excerpt(text: string): string
export type DigestLine = {
  title: string
  path: string
  threadId: string
  author: string | null
  viaAssistant: boolean
  unnamed?: boolean
  mentioned: boolean
  text: string
}

export declare function digestSubject(input: { orgName: string; lines: readonly DigestLine[] }): string

export declare function commentsDigestMail(input: {
  to: string
  orgName: string
  logoUrl: unknown
  origin: string
  lines: readonly DigestLine[]
  styles?: MailStyles
}): { to: string; subject: string; text: string; html: string }
