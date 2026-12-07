### Assistants
- Gmail drafts and replies are composed for you: give the recipients, subject, text or HTML and file ids; one address per entry, no line break in a header.

### Hosts
- Connectors: `request.message` (rule 31 of `connectors`) is executed: the package composes the message (RFC 5322, MIME, UTF-8), puts it base64url-encoded in the JSON body at `at`, refuses a malformed declaration with the six codes of rule 31, and refuses a call before anything is sent with `details.refusal` `message_header_control` or `message_address` (`invalid_arguments`), `not_found`, or `file_too_large` (`too_large`). A function whose `request` holds a key this package does not execute is now refused at `registerConnectors`, and with it the whole declaration: with `connectors` v1.267.0 or later, move to this package so that `gmail.create_draft` and `gmail.update_draft` are sent with their message.
