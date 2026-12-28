### Assistants
- An argument placed in the address of a connector's request is validated: an identifier holds no `/`, `\`, `%` nor control character, and is not empty.

### Hosts
- Install: raise `@otomata_tech/connectors` in the same commit: this version needs its `./path-segment` export, and a version before this one refuses its `pathSlashes`.
- Server: a function whose path argument has its own slashes or percent signs says it in `request.pathSlashes` (`encoded` for one value the service documents with a slash, `kept` for a path, `refused` for a percent sign without a slash); otherwise such a value is refused.
- Server: a private connector already saved follows the same rule: an administrator adds `call.path_slashes` to its definition for an argument whose values hold `/` or `%`; the refusal says so.
