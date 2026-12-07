// Sonde HTTP du job `engine-without-next` (`docs/conception/portes-http-hors-next.md`), exécutée dans l'hôte nu par
// `node --import tsx`, sans base : `createPlatformHandler` monté sur un serveur `node:http` par le pont de
// `tests/helpers/pont-node.ts` (copié à côté), devant un émetteur OIDC servi lui aussi en `node:http` sur 127.0.0.1
// (découverte et JWKS, clé ES256 de `node:crypto`, jetons signés à l'exécution). Elle exige : la découverte OAuth qui
// annonce cet émetteur ; un MCP sans jeton refusé (401) ; un jeton d'une autre clé refusé (401) ; un jeton signé par la
// JWKS accepté, puis arrêté faute de base (503) ; 405 et 404 hors des portes. Code de sortie 1 au premier écart.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto"
import { serveOnNode } from "./pont-node.ts"

const AUDIENCE = "https://api.example.invalid"
const KID = `k-${randomBytes(3).toString("hex")}`
const issuerKey = generateKeyPairSync("ec", { namedCurve: "P-256" })
const otherKey = generateKeyPairSync("ec", { namedCurve: "P-256" })

const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url")

/** Un jeton d'accès ES256 de l'émetteur (ou signé par `key`), une heure. */
function token(issuer, key = issuerKey.privateKey) {
  const now = Math.floor(Date.now() / 1000)
  const signed = `${part({ alg: "ES256", kid: KID, typ: "at+jwt" })}.${part({ iss: issuer, sub: "ada", aud: AUDIENCE, iat: now, exp: now + 3600, email: "ada@example.invalid", email_verified: true })}`
  return `${signed}.${sign("sha256", Buffer.from(signed), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`
}

function expect(condition, message) {
  if (!condition) throw new Error(message)
  console.log(`ok : ${message}`)
}

const closers = []
try {
  let issuer = ""
  const issuerServer = await serveOnNode(async (request) => {
    const path = new URL(request.url).pathname
    if (path === "/oidc/.well-known/openid-configuration") return Response.json({ issuer, jwks_uri: `${issuer}/jwks` })
    if (path === "/oidc/jwks") return Response.json({ keys: [{ ...issuerKey.publicKey.export({ format: "jwk" }), kid: KID, alg: "ES256", use: "sig" }] })
    return new Response(null, { status: 404 })
  })
  closers.push(issuerServer.close)
  issuer = `${issuerServer.origin}/oidc`
  process.env.PLATFORM_OIDC_ISSUER = issuer
  process.env.PLATFORM_OIDC_AUDIENCE = AUDIENCE

  const { createPlatformHandler } = await import("@otomata_tech/oto_platform/api")
  const host = await serveOnNode(createPlatformHandler())
  closers.push(host.close)
  const rpc = (path, bearer) =>
    fetch(`${host.origin}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })

  const metadata = await fetch(`${host.origin}/.well-known/oauth-protected-resource/api/mcp-admin`)
  const announced = metadata.status === 200 ? (await metadata.json()).authorization_servers : null
  expect(JSON.stringify(announced) === JSON.stringify([issuer]), "la découverte OAuth annonce l'émetteur de l'hôte")
  const anonymous = await rpc("/api/mcp")
  expect(anonymous.status === 401 && /resource_metadata=/.test(anonymous.headers.get("www-authenticate") ?? ""), "MCP sans jeton : 401 vers les métadonnées")
  expect((await rpc("/api/mcp-admin", token(issuer, otherKey.privateKey))).status === 401, "jeton d'une autre clé : 401")
  const accepted = await rpc("/api/mcp-admin", token(issuer))
  await accepted.text()
  expect(accepted.status === 503, "jeton signé par la JWKS de l'émetteur : accepté, puis 503 faute de base")
  expect((await fetch(`${host.origin}/api/mcp`)).status === 405, "GET /api/mcp : 405")
  expect((await fetch(`${host.origin}/inconnu`)).status === 404, "chemin inconnu : 404")
} catch (error) {
  console.error(`sonde HTTP : ${error instanceof Error ? error.message : error}`)
  process.exitCode = 1
} finally {
  for (const close of closers) await close()
}
