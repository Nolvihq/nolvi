# syntax=docker/dockerfile:1
# Image du portail client (D-16). Multi-stage : build Vite (statique) puis nginx servant `dist/`
# avec repli SPA. Servie derrière Caddy sur l'origine du portail (:5174 en local) : Caddy envoie
# `/portal/*` à l'API, pas à cette image, pour que les appels du portail et leur cookie restent
# sur la même origine.

# ---- Stage build ----
# Node 24 (LTS) : Node 20 n'est plus maintenu depuis le 2026-04-30 (D-15).
FROM node:24-alpine AS build
WORKDIR /app
RUN corepack enable

COPY . .
RUN pnpm install --frozen-lockfile
# Build statique du portail (Vite). outDir = apps/portal/dist. vite est hoisté à la racine (.npmrc).
RUN node node_modules/vite/bin/vite.js build --config apps/portal/vite.config.ts

# ---- Stage runtime ----
# Tag nginx épinglé sur la branche stable (même tag que l'image web, D-15).
FROM nginx:1.31-alpine AS runtime
# Config nginx avec repli SPA (try_files -> /index.html).
COPY apps/portal/nginx.conf /etc/nginx/conf.d/default.conf
# Artefacts statiques Vite.
COPY --from=build /app/apps/portal/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
