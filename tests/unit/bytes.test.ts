// @vitest-environment node
// Les octets passés à un `Blob` ou à `fetch` (`server/bytes.ts`) : tels quels sur un `ArrayBuffer`, copiés sur un
// `SharedArrayBuffer`, que TypeScript 5.9 refuse comme `BlobPart` et `BodyInit`.
import { describe, expect, it } from "vitest"
import { sendableBytes } from "../../packages/plateforme/server/bytes"

describe("sendableBytes", () => {
  it("should keep bytes on an ArrayBuffer, without a copy", () => {
    const bytes = new Uint8Array([1, 2, 3])
    expect(sendableBytes(bytes)).toBe(bytes)
  })

  it("should copy bytes on a SharedArrayBuffer onto an ArrayBuffer", () => {
    const shared = new Uint8Array(new SharedArrayBuffer(3))
    shared.set([4, 5, 6])
    const sent = sendableBytes(shared)
    expect(sent).not.toBe(shared)
    expect(sent.buffer).toBeInstanceOf(ArrayBuffer)
    expect([...sent]).toEqual([4, 5, 6])
  })
})
