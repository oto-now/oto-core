### Assistants
- `read {file}` shows a png, jpeg, gif or webp image as an MCP `image`, and a PDF as an embedded resource, up to 3 MB; beyond, a download link valid 5 minutes.
- The text of a PDF read by `read {file}` always offers `"raw": true` for a download link.
- New optional `read` field `raw`, with `file` alone: the source of html, md, txt, csv, json or svg; else a download link valid 5 minutes (`url`, `url_expires_at`).
- A type without a reader (docx, pptx, zip, audio, svg…) is refused with `"raw": true` offered; an svg is never shown.
- Under pseudonymization, an image, a PDF and a download link are refused (`pseudonymized_bytes`); text and a text source by `raw` are served.

### Hosts
- `ToolOutput` gains an optional `media`, formatted by `formatResult` after the text in `content`, never in `structuredContent` nor in the 45,000-character cap.
- A host that withholds file contents (`fileContents: "metadata"`) also refuses the image, the PDF and `raw`.
