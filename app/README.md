# Code de l'application

Tout le code, organisé en **MVC** : le modèle (données), la vue (pages), le contrôleur (requêtes). Dans chaque couche, un sous-dossier par fonctionnalité : `chatbot` (Python), `auth`, `map`, `messaging`, `calls` (JavaScript / Node).

Contenu :

- `models/` : lecture et écriture en base
- `views/` : pages HTML, CSS et JavaScript du navigateur
- `controllers/` : reçoivent les requêtes et renvoient les réponses
- `routes/` : adresses de l'API reliées aux contrôleurs (Node)
- `services/` : règles métier
- `schemas/` : contrôle des données reçues et renvoyées
- `middlewares/` : contrôles communs avant les contrôleurs (Node)
- `core/` : configuration, base de données, erreurs, traces
- `jobs/` : tâches lancées à part
- `entrypoints/` : fichiers qui démarrent chaque serveur
