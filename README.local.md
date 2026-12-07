# Lancer Déména en local (100 % local, avec Docker)

Ce guide lance **tout en local** : le frontend Nuxt **et** la stack Supabase
(Postgres, Auth, API REST, Studio). Rien ne part vers le cloud.

> Une stack Supabase 100 % locale repose sur plusieurs services (Postgres,
> GoTrue/Auth, PostgREST, Kong…). Le seul moyen réaliste de les faire tourner
> localement, c'est **Docker** via la CLI Supabase (`supabase start`).
> Sans Docker, on ne peut pas avoir de Supabase vraiment local : l'app devrait
> pointer vers un projet hébergé. Donc ici : **Docker est requis**.

## Prérequis

- **Docker** en marche (choisir un) :
  - `brew install orbstack` (léger, recommandé sur Mac) — ou
  - `brew install --cask docker` (Docker Desktop)
- **Supabase CLI** : `brew install supabase/tap/supabase`
- **Node.js 20+** et **pnpm**

Vérifie que le daemon Docker tourne :

```bash
docker info
```

## 1. Installer les dépendances

```bash
pnpm install
```

## 2. Initialiser la config Supabase locale

```bash
supabase init
```

Crée `supabase/config.toml` (à committer). Le dossier `supabase/.temp/` déjà
présent vient d'un `link` vers le cloud : il ne concerne pas le local et est
ignoré par git.

## 3. Charger le schéma comme migration

`supabase db reset` ne rejoue que les fichiers de `supabase/migrations/`.
Il faut donc y placer ton schéma :

```bash
mkdir -p supabase/migrations
cp supabase/schema.sql supabase/migrations/20250101000000_init.sql
```

Le schéma n'utilise que `pgcrypto` (fourni par l'image Postgres de Supabase) :
il est pleinement compatible avec le local.

## 4. Démarrer la stack locale

```bash
supabase start
supabase db reset     # applique la migration
supabase status       # affiche URL + clés + URLs Studio
```

La première fois, Docker télécharge les images (plusieurs centaines de Mo).
`supabase status` affiche notamment :

```
API URL: http://127.0.0.1:54321
anon key: eyJ...            <- JWT local (pas sb_publishable_)
service_role key: eyJ...
Studio URL: http://127.0.0.1:54323
Inbucket URL: http://127.0.0.1:54324   (boîte mail de test)
```

## 5. Configurer l'application

```bash
cp .env.example .env
```

Renseigne `.env` avec les valeurs **locales** de `supabase status` :

```bash
NUXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NUXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<anon key affichée par supabase status>
```

> En local, la clé est un JWT `anon` (pas `sb_publishable_...`). Elle se met
> bien dans `NUXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Le `.env` est ignoré par git.

## 6. Lancer le frontend

```bash
pnpm dev
```

Ouvre http://localhost:3000. Crée un compte : l'email de confirmation se
retrouve dans **Inbucket** (http://127.0.0.1:54324), ou désactive la
confirmation dans `supabase/config.toml` (`[auth.email] enable_confirmations = false`).

## Workflow au quotidien

```bash
supabase start          # démarre la stack (données conservées)
supabase stop           # arrête en gardant les données
supabase stop --no-backup   # arrête et supprime le volume (reset complet)
supabase db reset       # recrée la base et rejoue les migrations
supabase status         # retrouve URL et clés
```

Studio local (inspection tables, RLS, requêtes) : http://127.0.0.1:54323

## Optionnel : Edge Function notifications push

La fonction `send-due-notifications` (uniquement pour le push) se sert en local :

```bash
supabase functions serve send-due-notifications --env-file supabase/.env.local
```

Avec dans `supabase/.env.local` les secrets `VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. Sans ça, l'app tourne normalement,
seules les notifications push sont indisponibles.

## Commandes utiles

```bash
pnpm dev        # serveur de développement (http://localhost:3000)
pnpm typecheck  # vérification TypeScript
pnpm build      # build de production
pnpm preview    # prévisualiser le build
```

## Dépannage

- **`supabase start` échoue** : le daemon Docker n'est pas lancé → `docker info`
  doit répondre sans erreur, sinon démarre OrbStack/Docker Desktop.
- **Erreur Supabase dans l'app** : vérifie l'URL `127.0.0.1:54321` et la clé
  `anon`, puis **redémarre** `pnpm dev` (Nuxt ne recharge pas toujours `.env`).
- **Tables manquantes** : relance `supabase db reset`.
- **Port 3000 occupé** : `pnpm dev --port 3001`.
