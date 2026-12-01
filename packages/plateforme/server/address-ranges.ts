// Les plages d'adresses qu'une requête du serveur vers une adresse venue d'ailleurs ne joint jamais, une seule liste
// pour les deux gardes : celle d'une adresse saisie dans un compte ou une définition de connecteur
// (`connectors/address-guard.ts`) et celle des fichiers téléchargés depuis une adresse fournie (`uploads-fetch.ts`).
// Sans ce module, chaque garde tiendrait sa liste, et une plage ajoutée à l'une manquerait à l'autre.
import { BlockList, isIP } from "node:net"

/**
 * Plages internes : réseaux privés et partagés (RFC 1918, `100.64.0.0/10`), bouclage, lien-local (`169.254.0.0/16`,
 * `fe80::/10`, dont les métadonnées d'hébergeur), non spécifiées, de documentation, réservées, de multidiffusion, ULA
 * (`fc00::/7`), site-local (`fec0::/10`), et les formes IPv6 qui portent une IPv4 : compatible `::/96`, mappée
 * `::ffff:0:0/96`, traduite SIIT `::ffff:0:0:0/96`, 6to4, Teredo et tout `64:ff9b::/32` (NAT64 local et part
 * réservée compris, sans usage public). Le préfixe NAT64 bien connu `64:ff9b::/96` se juge à part (`Nat64`). Deux
 * listes : une liste qui porte `::ffff:0:0/96` juge toute IPv4 comme mappée (`BlockList`), donc interne.
 */
const INTERNAL_V4 = new BlockList()
const INTERNAL_V6 = new BlockList()
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  INTERNAL_V4.addSubnet(network, prefix, "ipv4")
}
for (const [network, prefix] of [
  ["::", 96],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 32],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  INTERNAL_V6.addSubnet(network, prefix, "ipv6")
}

/** Les huit groupes de 16 bits d'une IPv6 valide (`isIP`), quelle que soit son écriture (`::`, IPv4 finale). */
function ipv6Groups(address: string): number[] {
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address)
  const text = dotted
    ? `${address.slice(0, dotted.index)}${((Number(dotted[1]) << 8) | Number(dotted[2])).toString(16)}:${((Number(dotted[3]) << 8) | Number(dotted[4])).toString(16)}`
    : address
  const [head, tail] = text.split("::")
  const left = head ? head.split(":") : []
  const right = tail === undefined ? [] : tail ? tail.split(":") : []
  const zeros = tail === undefined ? [] : Array.from({ length: 8 - left.length - right.length }, () => "0")
  return [...left, ...zeros, ...right].map((group) => parseInt(group, 16))
}

/** L'IPv4 que porte une adresse du préfixe NAT64 `64:ff9b::/96` (ses 32 derniers bits), quelle que soit son écriture. */
function nat64Ipv4(address: string): string | null {
  const groups = ipv6Groups(address)
  if (groups[0] !== 0x64 || groups[1] !== 0xff9b || groups.slice(2, 6).some((group) => group !== 0)) return null
  const [high, low] = [groups[6], groups[7]]
  return [high >> 8, high & 255, low >> 8, low & 255].join(".")
}

/**
 * Le sort du préfixe NAT64 bien connu `64:ff9b::/96`, seule différence entre les deux gardes : `by_ipv4`, jugé par
 * l'IPv4 qu'il porte (un DNS64 y traduit les IPv4 publiques ; la garde d'une adresse saisie) ; `refused`, refusé entier
 * comme toute IPv6 qui porte une IPv4 (le téléchargement d'une adresse fournie, `depot-par-lien.md`).
 */
export type Nat64 = "by_ipv4" | "refused"

/** Vrai pour une adresse IP publique ; faux pour une adresse interne, ou pour ce qui n'est pas une adresse IP. */
export function isPublicIp(address: string, nat64: Nat64): boolean {
  const family = isIP(address)
  if (family === 0) return false
  if (family === 4) return !INTERNAL_V4.check(address, "ipv4")
  const v4 = nat64 === "by_ipv4" ? nat64Ipv4(address) : null
  if (v4 !== null) return !INTERNAL_V4.check(v4, "ipv4")
  return !INTERNAL_V6.check(address, "ipv6")
}
