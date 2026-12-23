### Hosts
- New: `EcranDeNoeud` takes `editeurRiche` (default `false`): a page at write level is edited in the rich editor, one TipTap document per page, loaded on demand; without it, nothing changes.
- Install: a host that serves the screens adds `@tiptap/react` 3.35.2 (exact, MIT) to its dependencies: a new optional peer dependency, like `react`, which it requires, so a host without screens installs neither; it is only downloaded by a browser when `editeurRiche` is set.
