// @vitest-environment node
// `oto-platform accounts reseal` sans base : la commande sur un client simulé, comme `accounts secret`
// (`cli-account-secret.test.ts`). Fumée d'un outil d'outillage (`testing-strategy.md § Budget de tests`) : à blanc, rien
// n'est écrit, code 1 tant qu'il reste à rechiffrer, 0 quand tout est sous la clé courante ; avec --yes, ce qui est sous la clé précédente est réécrit sous la courante, filtré sur le chiffré lu, et
// s'ouvre au serveur sans la précédente ; ce qu'aucune clé n'ouvre est laissé et nommé, code 1 ; ni secret ni clé
// affichés. Clés et secrets tirés à l'exécution.
import { createCipheriv, randomBytes, randomUUID } from "crypto"
import { describe, expect, it, vi } from "vitest"
import { resealCommand } from "../../packages/plateforme/cli/account-reseal.mjs"
import { decryptApplicationSecret, decryptCredential, decryptJobText, decryptSendText, decryptToken, encryptApplicationSecret, encryptCredential, encryptJobText, encryptSendText, encryptToken } from "../../packages/plateforme/server/connectors/vault"

type Sent = { text: string; values: unknown[] }

const key = () => randomBytes(32).toString("base64")
const secret = () => `token-${randomBytes(12).toString("hex")}`

/** Un secret au format v1 (un secret brut, données associées = le compte). */
function sealV1(base64Key: string, account: string, value: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(base64Key, "base64"), iv, { authTagLength: 16 })
  cipher.setAAD(Buffer.from(account, "utf8"))
  const sealed = Buffer.concat([cipher.update(value, "utf8"), cipher.final()])
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), sealed.toString("base64url")].join(":")
}

type Rows = { accounts: object[]; jobs: object[]; applications?: object[]; sends?: object[]; orgApplications?: object[]; revocations?: object[] }

/** Un client postgres.js simulé : les comptes, les travaux, les applications OAuth des connecteurs privés ; chaque mise à jour rend une ligne, sauf celles de `stale`. */
function fakeClient(rows: Rows, stale: string[] = []) {
  const sent: Sent[] = []
  const sql = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("$")
      sent.push({ text, values })
      if (text.includes("from platform.accounts")) return rows.accounts
      if (text.includes("from platform.jobs")) return rows.jobs
      if (text.includes("from platform.private_connector_applications")) return rows.applications ?? []
      if (text.includes("from platform.connector_sends")) return rows.sends ?? []
      if (text.includes("from platform.org_oauth_applications")) return rows.orgApplications ?? []
      if (text.includes("from platform.pending_revocations")) return rows.revocations ?? []
      const id = String(values[1])
      return stale.includes(id) ? [] : [{ id }]
    },
    { end: async () => {} },
  )
  return { connect: () => sql, sent }
}

async function run(options: { env: Record<string, string | undefined>; rows: Rows; yes: boolean; stale?: string[] }) {
  const { connect, sent } = fakeClient(options.rows, options.stale)
  const printed: string[] = []
  const code = await resealCommand({
    dbUrl: "postgresql://admin@db.example.invalid:5432/app",
    yes: options.yes,
    env: options.env,
    print: (line) => printed.push(line),
    printError: (line) => printed.push(line),
    connect,
  })
  return { code, writes: sent.filter((query) => query.text.startsWith("update")), printed: printed.join("\n") }
}

describe("oto-platform accounts reseal", () => {
  it("should reseal under the current key what the previous key sealed, only with --yes, filtered on the value read", async () => {
    const [before, after] = [key(), key()]
    const old = { PLATFORM_VAULT_KEY: before }
    const rotating = { PLATFORM_VAULT_KEY: after, PLATFORM_VAULT_KEY_PREVIOUS: before }
    const [account, upToDate, job, digest] = [randomUUID(), randomUUID(), randomUUID(), `d${randomBytes(8).toString("hex")}`]
    const fields = { api_key: secret() }
    const rows = {
      accounts: [
        { id: account, secret_ciphertext: encryptCredential(account, fields, old), token_ciphertext: encryptToken(account, fields.api_key, old) },
        { id: upToDate, secret_ciphertext: encryptCredential(upToDate, fields, rotating), token_ciphertext: null },
      ],
      jobs: [{ id: job, digest, arguments_ciphertext: encryptJobText(digest, "arguments_ciphertext", "{}", old), outcome_ciphertext: null }],
    }

    const dry = await run({ env: rotating, rows, yes: false })
    expect([dry.code, dry.writes, dry.printed]).toEqual([1, [], "accounts reseal : 3 à rechiffrer, rien n'est écrit sans --yes ; 1 déjà sous la clé courante ; 0 laissé(s)."])
    const settled = await run({ env: rotating, rows: { accounts: [rows.accounts[1]], jobs: [] }, yes: false })
    expect([settled.code, settled.printed]).toEqual([0, "accounts reseal : 0 à rechiffrer, rien n'est écrit sans --yes ; 1 déjà sous la clé courante ; 0 laissé(s)."])

    const done = await run({ env: rotating, rows, yes: true, stale: [job] })
    expect([done.code, done.printed]).toEqual([0, "accounts reseal : 2 rechiffré(s) ; 2 déjà sous la clé courante ; 0 laissé(s)."])
    const written = Object.fromEntries(done.writes.map((query) => [query.text.split(" set ")[1].split(" ")[0], query.values]))
    const now = { PLATFORM_VAULT_KEY: after }
    expect({
      secret: decryptCredential(account, String(written.secret_ciphertext[0]), now),
      token: decryptToken(account, String(written.token_ciphertext[0]), now),
      job: decryptJobText(digest, "arguments_ciphertext", String(written.arguments_ciphertext[0]), now),
      filters: [written.secret_ciphertext.slice(1), written.arguments_ciphertext.slice(1)],
    }).toEqual({
      secret: { fields },
      token: fields.api_key,
      job: "{}",
      filters: [[account, rows.accounts[0].secret_ciphertext], [job, rows.jobs[0].arguments_ciphertext]],
    })
    expect([done.printed.includes(fields.api_key), done.printed.includes(before), done.printed.includes(after)]).toEqual([false, false, false])
  })

  it("should reseal the OAuth application of a private connector, bound to its connector", async () => {
    const [before, after] = [key(), key()]
    const rotating = { PLATFORM_VAULT_KEY: after, PLATFORM_VAULT_KEY_PREVIOUS: before }
    const [connector, other, clientSecret] = [randomUUID(), randomUUID(), secret()]
    const sealed = encryptApplicationSecret(connector, clientSecret, { PLATFORM_VAULT_KEY: before })
    const rows = { accounts: [], jobs: [], applications: [{ id: connector, client_secret_ciphertext: sealed }] }

    const done = await run({ env: rotating, rows, yes: true })
    expect([done.code, done.printed]).toEqual([0, "accounts reseal : 1 rechiffré(s) ; 0 déjà sous la clé courante ; 0 laissé(s)."])
    expect(done.writes).toHaveLength(1)
    const [written, ...filters] = done.writes[0].values
    expect(done.writes[0].text).toContain("platform.private_connector_applications set client_secret_ciphertext")
    expect([decryptApplicationSecret(connector, String(written), { PLATFORM_VAULT_KEY: after }), filters]).toEqual([clientSecret, [connector, sealed]])
    // Copié sur la ligne d'un autre connecteur, le chiffré ne s'ouvre pas.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    expect(() => decryptApplicationSecret(other, String(written), { PLATFORM_VAULT_KEY: after })).toThrow("Internal error.")
    expect(JSON.stringify(logged.mock.calls)).not.toContain(clientSecret)
    logged.mockRestore()
  })

  it("should reseal the recipient and the message of a send, each bound to its line and column", async () => {
    const [before, after] = [key(), key()]
    const send = randomUUID()
    const old = { PLATFORM_VAULT_KEY: before }
    const row = { id: send, target_ciphertext: encryptSendText(send, "target_ciphertext", "c-1", old), message_ciphertext: encryptSendText(send, "message_ciphertext", "m-1", old) }
    const done = await run({ env: { PLATFORM_VAULT_KEY: after, PLATFORM_VAULT_KEY_PREVIOUS: before }, rows: { accounts: [], jobs: [], sends: [row] }, yes: true })
    expect([done.code, done.writes.length]).toEqual([0, 2])
    const now = { PLATFORM_VAULT_KEY: after }
    const [target, message] = done.writes.map((query) => String(query.values[0]))
    expect([decryptSendText(send, "target_ciphertext", target, now), decryptSendText(send, "message_ciphertext", message, now)]).toEqual(["c-1", "m-1"])
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    expect(decryptSendText(randomUUID(), "target_ciphertext", target, now)).toBeNull()
    expect(decryptSendText(send, "message_ciphertext", target, now)).toBeNull()
    logged.mockRestore()
  })

  it("should reseal the OAuth application of an organisation and the token of an authorization to withdraw", async () => {
    const [before, after] = [key(), key()]
    const [old, now] = [{ PLATFORM_VAULT_KEY: before }, { PLATFORM_VAULT_KEY: after }]
    const [application, revocation, clientSecret, token] = [randomUUID(), randomUUID(), secret(), secret()]
    const rows = {
      accounts: [],
      jobs: [],
      orgApplications: [{ id: application, client_secret_ciphertext: encryptApplicationSecret(application, clientSecret, old) }],
      revocations: [{ id: revocation, token_ciphertext: encryptToken(revocation, token, old) }],
    }

    const done = await run({ env: { ...now, PLATFORM_VAULT_KEY_PREVIOUS: before }, rows, yes: true })
    expect([done.code, done.printed]).toEqual([0, "accounts reseal : 2 rechiffré(s) ; 0 déjà sous la clé courante ; 0 laissé(s)."])
    const [sealed, held] = done.writes
    expect(sealed.text).toContain("platform.org_oauth_applications set client_secret_ciphertext")
    expect(held.text).toContain("platform.pending_revocations set token_ciphertext")
    expect(decryptApplicationSecret(application, String(sealed.values[0]), now)).toBe(clientSecret)
    expect(decryptToken(revocation, String(held.values[0]), now)).toBe(token)
  })

  it("should leave and name what neither key opens and a v1 secret under the previous key, exit 1; refuse a malformed previous key", async () => {
    const [before, after, stranger] = [key(), key(), key()]
    const [lost, single] = [randomUUID(), randomUUID()]
    const rows = {
      accounts: [
        { id: lost, secret_ciphertext: encryptCredential(lost, { api_key: secret() }, { PLATFORM_VAULT_KEY: stranger }), token_ciphertext: null },
        { id: single, secret_ciphertext: sealV1(before, single, secret()), token_ciphertext: null },
      ],
      jobs: [],
    }
    const left = await run({ env: { PLATFORM_VAULT_KEY: after, PLATFORM_VAULT_KEY_PREVIOUS: before }, rows, yes: true })
    expect([left.code, left.writes, left.printed.split("\n")]).toEqual([
      1,
      [],
      [
        `accounts reseal : laissé accounts.secret_ciphertext de ${lost} : ni PLATFORM_VAULT_KEY ni PLATFORM_VAULT_KEY_PREVIOUS ne l'ouvre`,
        `accounts reseal : laissé accounts.secret_ciphertext de ${single} : format v1 sous la clé précédente : reposer le secret (accounts secret)`,
        "accounts reseal : 0 rechiffré(s) ; 0 déjà sous la clé courante ; 2 laissé(s).",
      ],
    ])
    const malformed = await run({ env: { PLATFORM_VAULT_KEY: after, PLATFORM_VAULT_KEY_PREVIOUS: "x" }, rows, yes: true })
    expect([malformed.code, malformed.printed]).toEqual([1, "accounts reseal : PLATFORM_VAULT_KEY_PREVIOUS n'est pas une clé de 32 octets en base64 (openssl rand -base64 32)"])
  })
})
