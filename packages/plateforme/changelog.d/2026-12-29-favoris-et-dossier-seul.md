### Hosts
- Migration `20261229191000`: `node_favorites`, a person's own favorites. Apply it before this version serves, or the menu cannot read its tree. The previous version runs with it, except `org export`, which refuses an unknown table.
- The menu shows favorites first, can show a single folder, and has 24px lines; search is a button on the organisation line. Nothing to change if you pass `visibleTree` as is.
- API: `POST nodes/favorite` `{ path, favorite }`, without a journal line. `GET nodes/tree` without `root` also answers `favorites`, the paths of the caller's favorites.
- UI: `SectionsDuRail` takes `favoris`; `RechercheDuRail` and `RailSearch` take `compact`.
