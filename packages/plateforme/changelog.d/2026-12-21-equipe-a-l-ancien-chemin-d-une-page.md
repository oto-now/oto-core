### Assistants
- Creating a team whose name gives the former path of a moved or renamed page is refused as `path_taken`, naming where the page is now if you can read it, instead of a false `name_taken`.

### Hosts
- Server: `createTeam` refuses, before any write, a slug that is the former path of a moved or renamed page (`conflict`, `reason: path_taken`, "<slug> is the former path of the page now at <path>: choose another name for the team.", the current path only when the caller reads the page) instead of `name_taken`; `name_taken` now comes only from the uniqueness of teams, any other unique violation gives the generic `conflict`.
