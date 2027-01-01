## [2027-01-01] — Connecteurs : l'application OAuth manquante se saisit dans la fenêtre d'ajout
**À appliquer :** rien. L'hôte passe déjà `applications` et `applicationsDeLOrganisation` à l'écran.
**Quoi :** un administrateur qui ajoute un outil sans son application OAuth lit les étapes et la saisit dans la fiche, qui enchaîne sur « Connecter mon compte ». Un membre ne voit aucun changement.
**Pourquoi :** la fenêtre le renvoyait au bas de la page, avec « Annuler » seul.
**Fichiers :** `packages/plateforme/ui/admin/connecteurs/`, `docs/conception/connecteurs-{et-comptes,prives}.md`.
