## [2026-12-29] — Connecteurs : une adresse citée par le texte à accepter est un lien
**Quoi :** sur la page de connexion, chaque adresse `https://` du texte de l'hôte (`hostedTerms.text`) s'ouvre dans un nouvel onglet. Le texte gardé en preuve ne change pas.
**Pourquoi :** la personne lit les conditions du service sans recopier son adresse.
**Fichiers :** `packages/plateforme/ui/connexion-d-un-connecteur/{texte-avec-liens,accord-du-texte}.tsx`, `docs/conception/connecteurs-et-comptes.md`, `tests/integration/components/ecran-connexion-d-un-connecteur.test.tsx`
