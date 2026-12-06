### Assistants
- A file named by the name you copy (`file_name`) is refused `invalid_arguments` when that name does not end with a declared extension: copy the name with its extension.

### Hosts
- Connectors: a returned file may be named by the argument the agent copies (`{file_name}` at the end of the name template, after a constant prefix): `registerConnectors` checks it with five coded refusals (`file_name_prefix_not_constant`, `file_name_optional`, `file_name_not_text`, `file_name_unbounded`, `file_name_too_long`) and refuses a request that places `file_name`. A copied name without a declared extension is refused at the call with `details.refusal` `file_extension_refused` (`invalid_arguments`), the seventh named file refusal. A host that pins `connectors` at v1.267.0 or later must move to this package with it: an older package refuses the descriptions that use `{file_name}` (Gmail attachment, Drive download and export), and with them the whole declaration.
