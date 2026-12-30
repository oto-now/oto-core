## [2026-12-29] — Commentaires : l'email groupé sans ce que l'assistant a déjà lu
**À appliquer :** `20261229193000_platform_email_sans_ce_que_l_assistant_a_lu.sql`, avant le code. Additive : une fonction, aucune ligne réécrite.
**Quoi :** l'email groupé ne cite plus un commentaire que l'assistant de la personne a lu tel qu'il est écrit, sauf s'il la mentionne : une mention part toujours. Rien d'autre à citer, aucun email. À l'écran, rien ne change.
**Pourquoi :** l'email annonçait ce que l'assistant avait déjà traité (#508).
**Fichiers :** `packages/plateforme/cli/comments-notify.mjs`, `packages/plateforme/migrations/`, `docs/conception/commentaires.md`, `tests/integration/commentaires-email.test.ts`.
