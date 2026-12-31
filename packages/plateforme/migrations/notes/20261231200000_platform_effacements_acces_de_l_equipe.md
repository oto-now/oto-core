`20261231200000_platform_effacements_acces_de_l_equipe.sql` (base et portabilité, § Effacements gardés hors de la base) : trois
déclencheurs sur `platform_access_blocks` inscrivent dans `platform.erasures` la révocation de l'équipe plateforme par un client
(`platform_access_blocked` : l'organisation et l'origine) et sa levée (`platform_access_allowed`). Les blocages en cours de
moins de 120 jours s'inscrivent à leur date, une fois. Additive, ni table ni colonne ni droit. Elle s'applique avec le code qui
connaît ces natures : un `erasures replay` plus ancien ne les lit pas. Rollback dans le fichier.
