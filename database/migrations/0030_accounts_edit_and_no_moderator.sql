-- Comptes : suppression du rôle « modérateur » et modification du nom / téléphone par un administrateur.
-- Retour arrière : db/rollback/0030_accounts_edit_and_no_moderator.sql.

-- 1. Le rôle « moderator » ne servait qu'à gérer tous les points de la carte : il disparaît.
--    Les modérateurs existants redeviennent techniciens (ils ne gèrent plus que leurs propres points).
--    La valeur reste dans le type enum (PostgreSQL ne sait pas l'en retirer simplement) mais est interdite.
UPDATE main_app.comptes SET role = 'technician', updated_at = now() WHERE role = 'moderator';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'comptes_role_sans_moderateur') THEN
        ALTER TABLE main_app.comptes
            ADD CONSTRAINT comptes_role_sans_moderateur CHECK (role <> 'moderator');
    END IF;
END $$;

-- 2. L'administration peut corriger le nom complet et le téléphone d'un technicien.
--    Droit limité à ces DEUX colonnes : le reste de la table du chatbot reste en lecture seule
--    pour main_app_user, et il n'a toujours pas le droit de supprimer un technicien
--    (supprimer un compte ne supprime que l'accès, jamais l'historique du technicien).
GRANT UPDATE (full_name, phone) ON public.technicien TO main_app_user;
