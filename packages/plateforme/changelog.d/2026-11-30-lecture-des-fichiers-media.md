### Assistants
- `read {file}` shows a png, jpeg, gif or webp image as an MCP `image` content, and a PDF as an embedded resource (`application/pdf`, at the stable address of the file), up to 3 MB; beyond, a download link valid 5 minutes. The text of a PDF always offers `"raw": true` for a download link.
- New optional `read` field `raw` (with `file` only, without `section` or `cursor`): the source of html, md, txt, csv, json or svg, or else a download link valid 5 minutes (`url`, `url_expires_at`), without the server reading the file.
- A type without a reader (docx, pptx, zip, audio, svg…) is refused with `"raw": true` offered; an svg is never shown.
- Under pseudonymization, an image, a PDF and a download link are refused (`pseudonymized_bytes`); the text of a file, and the source of a text format by `raw`, are served as before.

### Hosts
- `ToolOutput` gains an optional `media` (an image or an embedded resource), formatted by `formatResult` after the text in `content`, never in `structuredContent` nor in the 45,000-character cap.
- A host that withholds file contents (`fileContents: "metadata"`) also refuses the image, the PDF and `raw`.
