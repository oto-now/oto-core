-- retrait: platform.link_hosted_account ; plus lu depuis v3.6.0
--
-- Le retrait des deux anciennes signatures de `link_hosted_account` (oto-core#351 ; `docs/conception/connecteurs-et-comptes.md`
-- § Compte de l'hôte et compte rattaché) : celle à quatre paramètres (demande, identifiant, date, libellé) et celle à cinq
-- (plafond de sièges), gardées pour les paquets d'avant et qui ne font qu'appeler celle à six. Depuis la 3.6.0, le code
-- n'appelle que celle-là, qui reste seule et inchangée.
--
-- Celle à quatre d'abord : elle appelle celle à cinq. Aucune ligne lue ni écrite. Un paquet d'avant la 3.6.0 ne peut plus
-- lier de compte sur cette base.
--
-- Retour : recréer les deux signatures, corps et droits de 20261217105132_v3_0_0.sql (quatre) et de
-- 20261229101500_v3_6_0.sql (cinq).
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text);
DROP FUNCTION IF EXISTS platform.link_hosted_account(p_request uuid, p_linked_id text, p_created_at timestamp with time zone, p_label text, p_seats_max integer);
