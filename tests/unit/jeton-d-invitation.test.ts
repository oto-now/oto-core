// @vitest-environment node
// Le jeton d'une invitation en mode Supabase, sans base : `inviteMember` passe au lien magique une valeur tirée au hasard
// (`options.data.platform_invitation`), que le hook d'inscription confronte à l'empreinte gardée en base
// (`verify_invitation_token`, `identite-sql.test.ts`) ; la base ne reçoit que l'empreinte, jamais la valeur. Le lien
// magique simulé comme dans `invitations.test.ts` (`AuthClient.prototype.signInWithOtp`) ; la base, par une transaction
// simulée qui rend les lignes que lit le service.
import { createHash } from "crypto"
import { AuthClient } from "@supabase/supabase-js"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { PlatformDb } from "../../packages/plateforme/server/db"
import { inviteMember } from "../../packages/plateforme/server/invitations"
import type { Tx } from "../../packages/plateforme/server/sql"
import { identityOf } from "../helpers/reference-org"

type Sent = { text: string; values: unknown[] }

/** Une base simulée : aucune équipe lue, l'invitation insérée rendue avec son échéance. */
function fakeDb(): { db: PlatformDb; sent: Sent[] } {
  const sent: Sent[] = []
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("$")
    sent.push({ text, values })
    if (!text.includes("insert into platform.invitations")) return Promise.resolve([])
    return Promise.resolve([{ id: `inv-${sent.length}`, email: values[1], role: values[2], team_id: null, expires_at: "2026-12-10T00:00:00+00:00" }])
  }
  // La transaction simulée ne joue que l'appel par gabarit que le service fait ; le reste de `TransactionSql` n'est pas lu.
  const db: PlatformDb = { tx: (fn) => fn(sql as unknown as Tx) }
  return { db, sent }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("inviteMember, invitation token (Supabase mode)", () => {
  it("should send a fresh random token in the magic link metadata and store only its SHA-256", async () => {
    vi.stubEnv("PLATFORM_OIDC_ISSUER", "")
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.invalid")
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key")
    const otp = vi.spyOn(AuthClient.prototype, "signInWithOtp").mockResolvedValue({ data: { user: null, session: null }, error: null })
    const redirectTo = "https://acme.example.invalid/auth/confirm?next=/"

    const tokens: string[] = []
    for (const email of ["new-a@example.invalid", "new-b@example.invalid"]) {
      const { db, sent } = fakeDb()
      await inviteMember(db, identityOf("ada"), { email, role: "member" }, { redirectTo })
      const credentials = otp.mock.calls.at(-1)?.[0]
      // `options.data` est typé `object` par Supabase : relu en JSON pour en tirer la valeur.
      const token = String(JSON.parse(JSON.stringify(credentials ?? {})).options?.data?.platform_invitation)
      expect(credentials).toEqual({ email, options: { shouldCreateUser: true, emailRedirectTo: redirectTo, data: { platform_invitation: token } } })
      const insert = sent.find((query) => query.text.includes("insert into platform.invitations"))
      expect(insert?.values.at(-1)).toBe(createHash("sha256").update(token, "utf8").digest("hex"))
      expect(insert?.values).not.toContain(token)
      tokens.push(token)
    }
    // 32 octets en base64url, un tirage par invitation.
    expect(tokens.map((token) => /^[A-Za-z0-9_-]{43}$/.test(token))).toEqual([true, true])
    expect(tokens[0]).not.toBe(tokens[1])
  })
})
