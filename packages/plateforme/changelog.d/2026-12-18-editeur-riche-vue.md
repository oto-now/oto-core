### Hosts
- New: `EcranDeNoeud` takes `editeurRiche` (default `false`): a page at write level is edited in the rich editor, one TipTap document per page, loaded on demand; without it, nothing changes.
- Install: the package now also depends on `@tiptap/react` 3.35.2 (exact, MIT); it is only downloaded by a browser when `editeurRiche` is set.
