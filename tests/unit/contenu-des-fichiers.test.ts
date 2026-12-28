// Le contrôle du contenu d'un fichier déposé (`server/files/content.ts`) : chaque type admis tient sa règle, un fichier
// renommé est refusé avec quoi faire, et ce qui est légitime sans être canonique passe.
import { zipSync } from "fflate"
import { describe, expect, it } from "vitest"
import { FILE_TYPES } from "../../packages/plateforme/schemas"
import { checkContent, CONTENT_START_BYTES } from "../../packages/plateforme/server/files/content"
import { PlatformError } from "../../packages/plateforme/server/errors"

const text = (value: string) => new TextEncoder().encode(value)
const bytes = (...parts: (string | number[])[]) => Uint8Array.from(parts.flatMap((part) => (typeof part === "string" ? [...part].map((char) => char.charCodeAt(0)) : part)))
const utf16 = (value: string) => Uint8Array.from([0xff, 0xfe, ...Buffer.from(value, "utf16le")])

const PNG = bytes([0x89], "PNG\r\n", [0x1a], "\n", [0, 0, 0, 13], "IHDR")
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16], "JFIF")
const WEBP = bytes("RIFF", [36, 0, 0, 0], "WEBPVP8 ")
const PDF = bytes("%PDF-1.7\n")
const ZIP = zipSync({ "a.txt": text("a") })
const OLE = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])
const WAV = bytes("RIFF", [36, 0, 0, 0], "WAVEfmt ")
const PROGRAM = bytes("MZ", [0x90, 0, 3, 0, 0, 0, 4, 0])
const HTML = text("<!doctype html><script>alert(1)</script>")

/** Le refus de `name` pour ces octets ; `null` : admis. */
function refusal(name: string, content: Uint8Array): PlatformError | null {
  try {
    checkContent(name, content)
    return null
  } catch (error) {
    if (error instanceof PlatformError) return error
    throw error
  }
}

describe("checkContent", () => {
  it.each<[string, Uint8Array]>([
    ["a.png", PNG],
    ["a.jpg", JPEG],
    ["a.jpeg", JPEG],
    ["a.gif", bytes("GIF89a", [1, 0])],
    ["a.webp", WEBP],
    ["a.svg", text('<?xml version="1.0"?>\n<!-- outil --><svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["a.pdf", PDF],
    ["a.csv", text("nom;prénom\n")],
    ["a.txt", text("Bonjour")],
    ["a.md", text("# Titre")],
    ["a.html", HTML],
    ["a.json", text('{"a":1}')],
    ["a.docx", ZIP],
    ["a.xlsx", ZIP],
    ["a.pptx", ZIP],
    ["a.odt", ZIP],
    ["a.ods", ZIP],
    ["a.zip", ZIP],
    ["a.mp3", bytes("ID3", [3, 0])],
    ["a.wav", WAV],
    ["a.m4a", bytes([0, 0, 0, 32], "ftypM4A ")],
    ["a.ogg", bytes("OggS", [0, 2])],
  ])("should admit %s holding its own format", (name, content) => {
    expect(refusal(name, content)).toBeNull()
  })

  it("should refuse a program under every admitted extension", () => {
    for (const type of Object.keys(FILE_TYPES)) expect(refusal(`a.${type}`, PROGRAM)?.details?.reason, type).toBe("content_mismatch")
  })

  it.each<[string, string, Uint8Array]>([
    ["an image saved in another image format", "photo.jpg", WEBP],
    ["audio saved in another audio format", "appel.mp3", WAV],
    ["an MP3 without a tag", "appel.mp3", bytes([0xff, 0xfb, 0x90, 0x64])],
    ["an MP3 padded with zeros", "appel.mp3", bytes([0, 0, 0, 0, 0xff, 0xf3, 0x90])],
    ["raw AAC named m4a", "appel.m4a", bytes([0xff, 0xf1, 0x50])],
    ["a WAV in its 64-bit form", "appel.wav", bytes("RF64", [255, 255, 255, 255], "WAVEds64")],
    ["a password-protected workbook", "paie.xlsx", OLE],
    ["an empty archive", "vide.zip", zipSync({})],
    ["a PDF with bytes before its header", "scan.pdf", bytes("\r\n\r\n", "%PDF-1.4")],
    ["a UTF-16 export of a spreadsheet", "export.csv", utf16("nom\tprénom")],
    ["a Latin-1 text", "ancien.txt", bytes("Et", [0xe9])],
    ["a CSV whose first column is ID3", "tags.csv", text("ID3,titre\n")],
    ["an SVG with a byte order mark", "logo.svg", text("\uFEFF<svg/>")],
    ["an upper-case extension", "SCAN.PDF", PDF],
  ])("should admit %s", (_case, name, content) => {
    expect(refusal(name, content)).toBeNull()
  })

  it.each<[string, string, Uint8Array, RegExp]>([
    ["a web page named png", "photo.png", HTML, /its format is not recognized/],
    ["a web page named svg", "logo.svg", HTML, /must hold an SVG image/],
    ["a web page named pdf", "facture.pdf", HTML, /must hold a PDF/],
    ["an image named pdf", "scan.pdf", PNG, /it looks like a PNG image/],
    ["a PDF named docx", "contrat.docx", PDF, /it looks like a PDF/],
    ["an iPhone photo named jpg", "photo.jpg", bytes([0, 0, 0, 24], "ftypheic"), /it looks like a HEIC or AVIF image/],
    ["an old Office document named odt", "note.odt", OLE, /older or a password-protected Office document/],
    ["a PDF named txt", "note.txt", PDF, /must hold text/],
    ["an archive named csv", "export.csv", ZIP, /it looks like a ZIP archive/],
    ["a UTF-16 text named mp3", "appel.mp3", utf16("abc"), /must hold MP3, WAV, M4A or Ogg audio/],
  ])("should refuse %s, and say what to do", (_case, name, content, message) => {
    const refused = refusal(name, content)
    expect(refused).toMatchObject({ code: "invalid_arguments", details: { reason: "content_mismatch" } })
    expect(refused?.message).toMatch(message)
    expect(refused?.message).toContain("give it the extension of its real format, or save it again as")
  })

  it("should read the start only, and leave a type of the host to its reader", () => {
    expect(refusal("a.txt", bytes("a".repeat(CONTENT_START_BYTES), [0]))).toBeNull()
    expect(refusal("piece.stl", PROGRAM)).toBeNull()
  })

  it("should not take a text for an MP4 when it says ftyp after four characters", () => {
    expect([refusal("notes.md", text("The ftyp box comes first")), refusal("export.csv", text("ref,ftyp,taille\n"))]).toEqual([null, null])
  })
})
