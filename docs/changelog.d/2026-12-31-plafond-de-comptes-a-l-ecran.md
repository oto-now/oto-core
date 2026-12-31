## [2026-12-31] — Connecteurs : l'ajout est grisé au plafond par propriétaire
**Quoi :** au plafond `accounts_per_owner_max` du propriétaire choisi, la fiche d'ajout grise « Ajouter le connecteur » et montre `LimiteAtteinte` ; la raison est aussi dite près du bouton, qu'elle décrit. Un test de course couvre `createAccount`.
**Pourquoi :** le plafond ne se disait qu'au refus du service, une fois la clé saisie et envoyée.
**Fichiers :** `limits.ts` (`schemas/`, `server/`), `limite-atteinte.tsx` et `admin/connecteurs/` (`ui/`) du paquet ; `src/app/(dashboard)/admin/connectors/page.tsx`.
