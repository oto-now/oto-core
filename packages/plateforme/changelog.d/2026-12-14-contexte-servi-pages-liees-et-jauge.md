### Assistants
- `context` no longer lists a Contexte's linked pages; a bare link in its text carries the target's title instead: `[[path|Title]]`.
- `context` without a request serves three team Contextes in full at most, the teams you lead first; the others by their summary and how to read them.
- With a request, the three team Contextes served in full are chosen by their title, text and pages' titles, no longer by the pages they link to.

### Hosts
- Server: `context` is lighter: on a real organisation of 15 teams, for an account member of 12, 113,833 → 80,299 characters without a request (−29 %) from the linked pages alone, 34,211 with three team Contextes (under the 35,000 cap); worst case with a request 63,545 → 53,248. No migration.
- Server: `previewContext` returns `worst` (`WorstCase`: `total`, `blocks`, `summarised`), the worst case of a request; a host's test double of `ContextPreview` adds it.
- UI: `JaugeDuBudget` measures that worst case first (three heaviest team Contextes in full, the others summarised), then the total without a request on a second line; a page summarised in that worst case is never said cut. Without `worst`, it reads `whole` as before.
- UI: the labels say « votre assistant IA », its first mention on a screen « votre assistant IA (Claude, ChatGPT, Mistral…) »; the rail entry reads « Brancher mon assistant IA ». A host's tests on these labels follow.
