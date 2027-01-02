## [2027-01-02] — Publication du paquet sans jeton npm (« trusted publishing »)
**À régler avant la prochaine publication :** sur npmjs.com, l'éditeur de confiance du paquet (GitHub Actions, `oto-now`, `oto-core`, `publish.yml`, sans environnement, action `npm publish` permise). Sans lui, `publish.yml` échoue.
**Quoi :** `publish.yml` ne passe plus le secret `NPM_TOKEN` à `npm publish` ; l'échange OIDC donne le droit de publier.
**Pourquoi :** la publication de la 3.6.0 a été refusée par npm (404 sur le `PUT`) ; un jeton d'écriture vit 90 jours au plus.
**Fichiers :** `.github/workflows/publish.yml`, `tests/unit/package-publish.test.ts`, `docs/conception/distribution-du-paquet.md`.
