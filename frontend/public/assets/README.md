# Images du frontend

Toutes les images modifiables du site sont rangées ici.

```
assets/
├── images/
│   ├── logo.svg              logo (en-têtes, pied de page, icône de l'onglet)
│   ├── home-background.svg   fond plein écran de l'accueil + fond de la barre latérale de l’ATM-Chatbot
│   └── app-background.svg    fond de la zone de conversation de l’ATM-Chatbot
└── avatars/
    └── videos/               image de repos + vidéos animées de chaque avatar (voir plus bas)
```

## Changer une image de fond ou le logo

**Le plus simple :** remplacez le fichier en gardant **exactement le même nom**.

**Pour utiliser un autre format** (photo `.jpg`, `.png`, `.webp`…) :

1. déposez l'image dans `assets/images/`, par exemple `assets/images/agence.jpg` ;
2. ouvrez `public/css/assets.css` et changez la ligne correspondante :

```css
--image-home-background: url("/assets/images/agence.jpg");
```

`assets.css` est le **seul** fichier où les chemins des fonds sont écrits.

Le logo est utilisé directement dans les pages HTML : remplacez simplement `logo.svg`
(format carré conseillé).

### Conseils

| Image | Conseil |
| --- | --- |
| Fond de l'accueil | Grande image (1920 × 1080 minimum), plutôt sombre. Un voile foncé est ajouté par-dessus pour que le texte blanc reste lisible. |
| Fond du chat | Image **claire et calme** : les messages s'affichent par-dessus. Une photo chargée gêne la lecture. |
| Logo | Carré, fond non transparent de préférence (il est affiché dans un carré arrondi). |

## Avatars

Les avatars (Technicienne, Technicien, Robot) sont **dessinés en code** (SVG) dans
`public/js/components/avatar.js`, et animés en CSS dans `public/css/components.css` :
respiration au repos, main au menton quand l’ATM-Chatbot réfléchit, « non » de la tête
en cas d'erreur, bouche et hochements quand il parle au Chat vocal. Le dessin reste net
à toutes les tailles. Si le système demande de réduire les animations, l'avatar reste fixe.

Pour utiliser une **image fixe sans animation** à la place du dessin :

1. déposez l'image dans `assets/avatars/`, par exemple `technicienne.png`. Format carré,
   visage centré : elle est affichée dans un cercle ;
2. dans `avatar.js`, décommentez la ligne `image:` de l'avatar voulu :

```js
female: {
  label: "Technicienne",
  image: "/assets/avatars/technicienne.png",
  ...
```

Une image d'avatar n'est pas animée. Si le chemin est faux, le dessin d'origine est
utilisé, et la raison est écrite dans la console du navigateur (F12).

## Après une modification

Avec Docker, reconstruisez le frontend (les fichiers sont copiés dans l'image) :

```powershell
cd frontend
docker compose up --build -d
```
