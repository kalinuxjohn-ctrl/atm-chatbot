# Gateway de la main app : nginx officiel, variante NON-ROOT (écoute sur 8080).
FROM python:3.12-slim AS branded-html
# Les adresses publiques ne changent pas : chaque dossier de app/views/ prend ici le nom de son URL.
COPY app/views/home/home.html /html/home.html
COPY app/views/admin /html/admin
COPY app/views/chatbot_portal /html/atm-chatbot
COPY app/views/shared /html/shared
COPY app/views/unavailable /html/__unavailable
COPY app/views/errors /html/__errors
COPY scripts/build_branding.py /build_branding.py
ARG APP_NAME=atm-chatbot
RUN APP_NAME="$APP_NAME" python /build_branding.py /html

FROM nginxinc/nginx-unprivileged:1.27-alpine

COPY docker/gateway/nginx.conf /etc/nginx/nginx.conf
COPY docker/gateway/snippets/ /etc/nginx/snippets/
COPY --from=branded-html /html/ /usr/share/nginx/html/

# Réglages de l’ATM-Chatbot (clé admin du chatbot, secret partagé avec son API) :
# au démarrage, l'image remplace les ${VARIABLES} du modèle par celles de
# l'environnement et écrit le résultat dans /tmp (seul dossier inscriptible :
# le système de fichiers du conteneur est en lecture seule).
COPY docker/gateway/templates/ /etc/nginx/templates/
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp

# Vérifie la configuration dès la construction de l'image : une erreur de
# syntaxe se voit au build, pas au démarrage en production.
RUN nginx -t -c /etc/nginx/nginx.conf

EXPOSE 8080
