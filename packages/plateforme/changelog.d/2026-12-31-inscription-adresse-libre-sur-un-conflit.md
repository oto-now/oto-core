### Hosts
- UI: `FormulaireDInscription` takes a free variant of a taken address or tool prefix; says what was taken and what it adopted; without one, it shows only the field concerned, marked invalid. The focus returns to the button after a refusal.
- API: `POST signup` also checks the prefix at the preview; a `conflict` carries `details.field` and, if found, `details.suggestion`.
- Server: on a signup conflict, `orgCreation.addresses` is also called for each variant tried, 8 at most: it must reserve nothing.
- API: `POST signup` admits 20 previews a minute and 200 a day per person (`rate_limited`, `details.retry_after_s`), before `admit`; a creation on a taken name counts as one.
