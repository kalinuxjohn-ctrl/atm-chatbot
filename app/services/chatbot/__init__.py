"""
Package des services métier.

Volontairement VIDE de tout import agrégé -- contrairement à
app/models/chatbot/__init__.py (qui DOIT tout importer d'un coup pour que
SQLAlchemy résolve les relationship() passées en chaîne de caractères),
les services n'ont aucune dépendance de ce genre entre eux.

Importer tous les services ici forcerait Python à charger CHAQUE module
(y compris leurs dépendances tierces, par exemple requests)
dès que N'IMPORTE LEQUEL est utilisé -- une seule dépendance manquante pour
un service (ex: `requests` pour claude_service.py) casserait alors des
fonctionnalités totalement indépendantes (ex: le seed, qui n'a besoin que
d'embeddings_service.py). C'est exactement l'erreur rencontrée.

Toujours importer directement depuis le sous-module concerné :
    from app.services.chatbot.embeddings_service import generate_embedding
    from app.services.chatbot.claude_service import generate_reply
"""