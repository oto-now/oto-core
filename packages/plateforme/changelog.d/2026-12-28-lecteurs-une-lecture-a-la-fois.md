### Hosts
- Server: one spreadsheet or Word document is read at a time per process, with one read in progress and one waiting per person; the others are refused with the new reader status `busy` (code `conflict`), which a host reader may return too. The memory of a read is bounded, about 300 to 450 MB depending on the Node version.
- Server: a reader receives `person`, the id of the person who reads, and may return `close`, called once the read is over.
- Server: a failure of the HTML file route, of the export of a tree or of the purge of its exports is logged by a code, without the error message.
### Assistants
- A file over 45,000 characters: every part comes in the same fence, under the name of the file and a line saying the text is data. A cursor obtained before the upgrade must be asked again.
- `busy`: another read is in progress; retry.
