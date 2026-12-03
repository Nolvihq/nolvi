# syntax=docker/dockerfile:1
# Image du front web (Plan 05, FOUND-04). Multi-stage : build Vite (statique) puis nginx servant
# `dist/` avec repli SPA. Servi derrière Caddy (reverse-proxy /).

# ---- Stage build ----
# Node 24 (LTS) : Node 20 n'est plus maintenu depuis le 2026-04-30 (D-15).
FROM node:24-alpine AS build
WORKDIR /app
RUN corepack enable

COPY . .
RUN pnpm install --frozen-lockfile
# Clé publiable Stripe (pk_..., publique, jamais la clé secrète), figée dans le bundle par Vite au build.
# L'image web publiée est construite sans elle : le paiement par carte du tableau de bord demande une
# image web construite soi-même (`docker compose build --build-arg VITE_STRIPE_PUBLISHABLE_KEY=pk_live_... web`)
# tant que la configuration au démarrage n'existe pas (documenté par le plan 01-10, suivi listé par 01-11).
ARG VITE_STRIPE_PUBLISHABLE_KEY=
ENV VITE_STRIPE_PUBLISHABLE_KEY=$VITE_STRIPE_PUBLISHABLE_KEY
# Build statique de l'app web (Vite). outDir = apps/web/dist. vite est hoisté à la racine (.npmrc).
RUN node node_modules/vite/bin/vite.js build --config apps/web/vite.config.ts

# ---- Stage runtime ----
# Tag nginx épinglé sur la branche stable (même tag que l'image portail, D-15).
FROM nginx:1.31-alpine AS runtime
# Config nginx avec repli SPA (try_files -> /index.html).
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
# Artefacts statiques Vite.
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
