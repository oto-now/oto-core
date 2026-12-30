-- Les connecteurs Google arrivés depuis la v3.6.0, fermés à l'équipe plateforme comme les sept premiers
-- (`docs/conception/acces-de-l-equipe-plateforme.md` § Les connecteurs fermés) : `google_drive_files` (les fichiers choisis de
-- Drive) et `gemini` (une clé de Google : un connecteur privé qui vise la même adresse l'est déjà).
-- Additive : deux lignes de référence, aucun droit ni aucune fonction. Le paquet d'avant marche avec.
-- Rollback : delete from platform.staff_closed_connectors where connector in ('gemini', 'google_drive_files').
SET LOCAL lock_timeout = '5s';

INSERT INTO platform.staff_closed_connectors (connector) VALUES ('gemini'), ('google_drive_files')
ON CONFLICT DO NOTHING;
