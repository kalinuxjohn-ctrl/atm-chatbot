# Images des épingles de la carte

Une image par catégorie de point, affichée dans l'épingle sur la carte
(voir `PIN_IMAGE_FILES` dans `../../js/mapPage.js`).

| Fichier                | Catégorie        |
|------------------------|------------------|
| `atm_site.svg`         | Site de GAB      |
| `tpe_client.svg`       | Client TPE       |
| `parts_depot.svg`      | Dépôt de pièces  |
| `difficult_access.svg` | Accès difficile  |
| `other.svg`            | Autre            |

Pour changer une image : remplacez le fichier en gardant **le même nom**.
Image carrée conseillée (SVG, ou PNG d'au moins 96×96 px). Pour un PNG,
changez aussi l'extension dans `PIN_IMAGE_FILES`.
Si une image manque, l'épingle affiche l'icône de secours de la catégorie.
