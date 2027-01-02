// La recherche du paquet chiffré dans un conteneur OLE (`readers/archive.ts`, `notZip`) : la même réponse où qu'il soit
// rangé, dans les seuls octets du fichier, jusqu'à la taille admise. Sans elle, un changement de cette recherche pourrait
// confondre un fichier chiffré et un ancien format.
import { describe, expect, it } from "vitest"
import { FILE_MAX_BYTES } from "../../packages/plateforme/schemas/files"
import { notZip } from "../../packages/plateforme/server/files/readers/archive"

const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const STREAM = Buffer.from("EncryptedPackage", "utf16le")

/** Un conteneur de `size` octets, `fill` répété, et ce qu'on y pose à une place. */
function container(size: number, fill: Uint8Array, put?: { bytes: Uint8Array; at: number }): Uint8Array {
  const out = new Uint8Array(Buffer.alloc(size, fill))
  if (put) out.set(put.bytes, put.at)
  out.set(MAGIC)
  return out
}

const statusOf = (bytes: Uint8Array) => notZip(bytes, "xlsx")?.reader.status ?? null
const ZERO = new Uint8Array(1)

describe("notZip on an OLE container", () => {
  it.each<[string, Uint8Array, string]>([
    ["the stream right after the header", container(2_048, ZERO, { bytes: STREAM, at: 8 }), "encrypted"],
    ["the stream at an odd place", container(2_048, ZERO, { bytes: STREAM, at: 1_025 }), "encrypted"],
    ["the stream at the very end", container(2_048, ZERO, { bytes: STREAM, at: 2_048 - STREAM.length }), "encrypted"],
    ["a false start just before the stream", container(2_048, ZERO, { bytes: Buffer.concat([STREAM.subarray(0, 20), STREAM]), at: 512 }), "encrypted"],
    ["a stream cut by the end", container(2_048, ZERO, { bytes: STREAM.subarray(0, 31), at: 2_048 - 31 }), "unsupported"],
    ["the name in one byte per character", container(2_048, ZERO, { bytes: Buffer.from("EncryptedPackage"), at: 512 }), "unsupported"],
    ["another case", container(2_048, ZERO, { bytes: Buffer.from("encryptedpackage", "utf16le"), at: 512 }), "unsupported"],
    ["no stream", container(2_048, ZERO), "unsupported"],
    ["the header alone", Uint8Array.from(MAGIC), "unsupported"],
  ])("should tell an encrypted package from an old file: %s", (_case, bytes, status) => {
    expect(statusOf(bytes)).toBe(status)
  })

  it("should search the bytes of the file alone, not the memory around them", () => {
    const around = container(4_096, ZERO, { bytes: STREAM, at: 3_000 })
    around.set(MAGIC, 1_000)
    expect([statusOf(around.subarray(1_000, 2_900)), statusOf(around.subarray(1_000, 3_100))]).toEqual(["unsupported", "encrypted"])
  })

  it("should search a file of the largest admitted size in a short time", () => {
    const almost = Buffer.from("EncryptedPackagX", "utf16le")
    const starts = container(FILE_MAX_BYTES, Buffer.from("E"))
    const names = container(FILE_MAX_BYTES, almost)
    const timed = (run: () => unknown) => {
      const from = performance.now()
      run()
      return performance.now() - from
    }
    // Le meilleur de trois passages : une machine chargée en ralentit un, pas les trois.
    const best = Math.min(...[1, 2, 3].map(() => timed(() => [statusOf(starts), statusOf(names)])))
    expect([statusOf(starts), statusOf(names)]).toEqual(["unsupported", "unsupported"])
    expect(best).toBeLessThan(500)
  })
})
