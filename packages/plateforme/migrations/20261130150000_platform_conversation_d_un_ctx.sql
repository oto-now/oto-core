-- La conversation d'un code `ctx` (contexte servi, § Le code `ctx`) : `root`, le code qui a ouvert la conversation,
-- posé quand un code en remplace un autre dans la même conversation (code périmé renouvelé par la garde, `context`
-- léger dont un Contexte a changé) ; nul pour le premier code d'une conversation. Les statistiques d'usage comptent
-- une conversation par `coalesce(root, code)`. Écrit à l'émission seulement, sous le privilège d'insertion que
-- `authenticated` a déjà sur la table. Aucune clé étrangère : un code ne part qu'avec son organisation. Aucune ligne
-- réécrite (un code émis avant reste sa propre conversation) ; le paquet sans elle échoue à l'émission d'un code.

ALTER TABLE platform.ctx ADD COLUMN root text;

ALTER TABLE platform.ctx ADD CONSTRAINT ctx_root_check CHECK ((root ~ '^[0-9A-Z]{4}-[0-9A-Z]{4}$'::text));
