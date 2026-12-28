-- La base de connaissance ne garde que ce qui a marché.
-- 1. Les interventions escaladées ou non résolues sont supprimées avec leurs
--    symptômes, actions et diagnostic (les propositions et ajouts qui les
--    citaient sont conservés, sans lien).
-- 2. Les actions sans effet, aggravantes ou au résultat inconnu sont supprimées :
--    seules restent les actions « problème réglé » et « réglé en partie ».
-- Les statistiques de fiabilité sont recalculées au démarrage (app.jobs.recompute_stats).
BEGIN;

CREATE TEMP TABLE interventions_a_supprimer ON COMMIT DROP AS
    SELECT intervention_id FROM intervention
    WHERE final_outcome_status IN ('escalated', 'unresolved');

UPDATE proposition_solution SET intervention_symptom_id = NULL
WHERE intervention_symptom_id IN (
    SELECT intervention_symptom_id FROM symptome_intervention
    WHERE intervention_id IN (SELECT intervention_id FROM interventions_a_supprimer)
);
UPDATE proposition_solution SET intervention_id = NULL
WHERE intervention_id IN (SELECT intervention_id FROM interventions_a_supprimer);
UPDATE ajout_intervention SET created_intervention_id = NULL
WHERE created_intervention_id IN (SELECT intervention_id FROM interventions_a_supprimer);

DELETE FROM action_intervention WHERE intervention_id IN (SELECT intervention_id FROM interventions_a_supprimer);
DELETE FROM diagnostic WHERE intervention_id IN (SELECT intervention_id FROM interventions_a_supprimer);
DELETE FROM symptome_intervention WHERE intervention_id IN (SELECT intervention_id FROM interventions_a_supprimer);
DELETE FROM intervention WHERE intervention_id IN (SELECT intervention_id FROM interventions_a_supprimer);

DELETE FROM action_intervention WHERE outcome_status NOT IN ('resolved', 'partial');

-- Ordre des actions restantes : 1, 2, 3… sans trous.
UPDATE action_intervention AS a SET sequence_order = r.rang
FROM (
    SELECT intervention_action_id,
           row_number() OVER (PARTITION BY intervention_id ORDER BY sequence_order, intervention_action_id) AS rang
    FROM action_intervention
) AS r
WHERE a.intervention_action_id = r.intervention_action_id AND a.sequence_order <> r.rang;

COMMIT;
