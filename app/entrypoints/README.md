# Points d'entrée

Un fichier par serveur : c'est lui que Docker lance. Aucun autre fichier ne doit les importer (sauf les tests).

Contenu :

- `chatbot_api.py` : API du chatbot (FastAPI)
- `chatbot_web.py` : pages du chatbot et voix
- `auth.js`, `map.js`, `messaging.js`, `calls.js` : un serveur par fonctionnalité
