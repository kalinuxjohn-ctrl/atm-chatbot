# Contrôleurs du chatbot

Routes FastAPI du chatbot (adresse et contrôleur dans le même fichier).

Contenu :

- `chat_controller.py` : conversation, réponse en direct, historique
- `error_code_controller.py`, `usual_problem_controller.py` : codes d'erreur et pannes fréquentes
- `intervention_add_controller.py`, `intervention_controller.py` : interventions
- `image_controller.py`, `action_catalog_controller.py` : images et catalogue de solutions
- `*_admin_controller.py` : pages d'administration, protégées par la clé admin
