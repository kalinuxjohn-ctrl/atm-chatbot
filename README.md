# ATM-Chatbot et Espace techniciens

Application des techniciens de maintenance GAB et TPE : chatbot de diagnostic, carte, messagerie, appels vocaux et
administration. Un seul projet, organisé en **MVC** (Modèle, Vue, Contrôleur).

## Structure

```text
app/              code de l'application
  models/         M : accès à la base de données
  views/          V : pages HTML, CSS et JavaScript
  controllers/    C : reçoivent les requêtes, renvoient les réponses
  routes/         adresses de l'API (Node)
  services/       règles métier
  schemas/        contrôle des données reçues
  middlewares/    contrôles communs : connexion, rôle, erreurs (Node)
  core/           configuration, base, erreurs, traces
  jobs/           tâches ponctuelles
  entrypoints/    démarrage de chaque serveur
database/         migrations SQL, données de référence, chargement
docker/           images, gateway nginx, fichiers compose
requirements/     dépendances Python (celles de Node : package.json)
scripts/          lancement et outils
dev_tools/        outils de développement
tests/            tests (dossier local, non poussé)
```

Chaque dossier a son `README.md`. Dans `models`, `controllers`, `services` et `schemas`, un sous-dossier par
fonctionnalité :

| Dossier | Fonctionnalité | Langage |
|---|---|---|
| `chatbot` | diagnostic, interventions, codes d'erreur | Python (FastAPI) |
| `auth` | connexion et comptes | Node (Express) |
| `map` | carte | Node (Express) |
| `messaging` | messagerie | Node (Express) |
| `calls` | appels vocaux | Node (Express) |

## Parcours d'une requête

```text
navigateur -> gateway nginx -> contrôleur -> service -> modèle -> PostgreSQL
 (views)      (docker/gateway)  (+ schéma)   (règles)   (tables)
```

## Où ajouter du code

| Besoin | Endroit |
|---|---|
| Nouvelle adresse d'API | `app/controllers/<fonctionnalité>/` (et `app/routes/` pour Node) |
| Nouvelle règle métier | `app/services/<fonctionnalité>/` |
| Nouvelle table ou colonne | nouveau fichier dans `database/migrations/`, puis `app/models/` |
| Nouvelle page ou modification d'écran | `app/views/<page>/` |
| Nouveau réglage `.env` | `app/core/`, `docker/compose/compose.services.yaml` et `.env.example` |

## Lancer

```bash
docker compose up -d --build   # développement (WSL), avec un .env configuré
bash start-prod.sh             # production
```

`compose.yaml`, `start.sh` et les tests sont des fichiers de développement gardés sur le PC, non poussés sur GitHub.

Configuration, sécurité et dépannage : [GUIDE_DETAILLE.md](GUIDE_DETAILLE.md).
