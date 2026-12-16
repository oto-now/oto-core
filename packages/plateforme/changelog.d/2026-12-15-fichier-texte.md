### Assistants
- A connector function may return a text the provider gives in its JSON answer (the HTML of an email template) as a file of yours, its id only, instead of the text itself.

### Hosts
- Server: a described connector function may declare `output.file.from: text`: the string at `path` of the JSON answer (or the whole answer) is kept as a transit file, written as is in UTF-8, under declared text types only (`text/*` or `application/json`; `text/html` stays refused), 4 MB at most and by default. A branch absent, null or empty refuses with `file_missing`, any other value than a string with `file_unreadable`. Two codes of rule 17 are added at the declaration: `file_text_types`, `file_text_max_bytes`. Before, `from: text` was refused at the declaration.
- Install: raise the pin of `@otomata_tech/connectors` together with this package once a shared description declares `from: text` (the first: `brevo.get_template_file`): an earlier package refuses it, and with it the whole declaration of the host.
