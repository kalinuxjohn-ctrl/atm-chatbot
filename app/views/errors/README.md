# Pages d'erreur

Affichées par le gateway à la place des pages par défaut de nginx (`docker/gateway/snippets/security-headers.conf`).

Contenu : une page `.html` (navigation) et une réponse `.json` (appel d'API) pour chaque cas

- `not-found` : adresse inconnue (404)
- `refused` : demande illisible ou non autorisée (400, 405, 414)
- `too-large` : envoi trop volumineux (413)
- `too-many` : trop de demandes (429)
