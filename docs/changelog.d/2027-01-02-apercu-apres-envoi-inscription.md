## [2027-01-02] — Inscription : plus d'aperçu parti après l'envoi
**Quoi :** un clic sur « Créer l'organisation » fait à l'instant où l'adresse paraît ne laisse plus partir un aperçu après la création, qui pouvait aussi faire taire le refus de celle-ci. La minuterie de l'aperçu est posée par `useLayoutEffect`, avant que le rendu reçoive un clic.
**Pourquoi :** posée par un effet différé, elle pouvait l'être après l'envoi, qui ne l'annulait donc pas ; un essai y échouait par moments en CI.
**Fichiers :** `packages/plateforme/ui/inscription/formulaire-d-inscription.tsx`, `tests/integration/components/e12s01-inscription.test.tsx`.
