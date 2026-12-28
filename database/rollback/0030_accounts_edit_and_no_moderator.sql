-- Annule db/migrations/0030_accounts_edit_and_no_moderator.sql.
-- (Les comptes repassés de modérateur à technicien le restent : l'ancien rôle n'est pas mémorisé.)
REVOKE UPDATE (full_name, phone) ON public.technicien FROM main_app_user;
ALTER TABLE main_app.comptes DROP CONSTRAINT IF EXISTS comptes_role_sans_moderateur;
