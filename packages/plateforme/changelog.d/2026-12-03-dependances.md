### Hosts
- Install: the `zod` peer is `^3.25 || ^4.6.6`: a host can move to zod 4.6.6 or later (GHSA-mrhx-c7xc-m3w5); `@hookform/resolvers` 5 reads it as is.
- Install: nodemailer 10.6.2 (address parser and SMTP AUTH advisories fixed in 10.1.4): a host that overrode nodemailer for them can remove its override.
- Install: mermaid stays 11.17.2, whose katex ^0.16 has a low, browser-side advisory (GHSA-238p-pmpm-9mq7), left until a mermaid 11 release moves to a fixed katex.
- MCP: a JSON-RPC body over 4 MiB sent without `Content-Length` is refused 413 as soon as the bound is passed; the refusal waited for a stream that nothing else read.
- Journal: under zod 4.6, `journalFiltersSchema` reads Next's `searchParams` again (a class instance, refused as a record); `/journal?tab=journal` no longer throws.
