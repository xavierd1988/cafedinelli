# Café Dinelli · Suite XS

Site : https://www.dinelliscafe.com · Centre : https://xs-app-control-center.vercel.app

Code canonique de Café Dinelli. Le dépôt est relié au projet Vercel `cafedinelli` : une mise à jour de `main` publie le site. Les données du chat, des tendances et des robots vivent dans le schéma privé `cafe` du projet Supabase `xs-cockpit`.

## Branches

- `main` : version stable, déployée sur Vercel.
- `develop` : préparation des prochaines versions.
- `feature/<sujet>` : travail isolé avant intégration.

Le centre XS référence les autres applications : [Bank](https://github.com/xavierd1988/xs-bank), [Focus](https://github.com/xavierd1988/xs-focus), [Health](https://github.com/xavierd1988/xs-health) et [Ithac](https://github.com/xavierd1988/xs-ithac).

## Documentation

| Sujet | Document |
| --- | --- |
| Présentation des tendances : rubriques, deux sources côte à côte, badges | `docs/trends-desk.md` |
| Collecte Google Trends + Google News toutes les 10 min, rapport, scripts de stockage | `docs/continuous-keywords.md` |
| « Search demand » : échantillon DataForSEO publié en fichier statique | `docs/search-demand.md` |
| Newsletter, vitrine, popups et scrapers du matin | `SCRAPE_PIPELINE.md` |
| Codes admin, endpoints, notifications | `REFERENCE.md` |
| Stockage Supabase et outils de migration | `migration/README.md` |

## Développement

```sh
npm ci
npm run dev
npm run build
```

Lire `AGENTS.md` et la documentation Next.js incluse avant de modifier le code. Les dépendances sont verrouillées par `package-lock.json`.

## Configuration

Configurer les valeurs privées dans Vercel et dans un fichier `.env.local` ignoré par Git. Ne pas les placer dans ce dépôt.

| Variable | Usage |
| --- | --- |
| `CAFE_STORAGE_BACKEND=supabase` | Stockage canonique |
| `CAFE_DATABASE_URL` | Connexion PostgreSQL du rôle dédié `cafe_runtime` |
| `CAFE_DATABASE_CA` | Certificat CA pour TLS vérifié |
| `GROQ_API_KEY` | Générations existantes |
| `CRON_SECRET` | Authentification des tâches planifiées |
| `NEWSLETTER_SECRET` | Opérations newsletter |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `NTFY_TOPIC` | Notifications lorsqu’elles sont configurées |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | Sur Vercel (Production) : collecte DataForSEO automatique (`docs/search-demand.md`). Aussi dans `.env.local` pour `scripts/collect-search-demand.mjs --run` |

Upstash n’est plus utilisé par le fonctionnement en production. Les outils historiques de migration qui le mentionnent servent à la traçabilité et ne constituent pas un stockage de secours. Les anciennes voies d’administration de migration ont été retirées de l’API publique.

Les exports, messages, bases et sauvegardes restent hors Git. L’exclusion Gitleaks vise uniquement une capacité fictive de test, avec son empreinte précise dans l’historique ; elle ne masque aucun dossier.

## Vérifications

Tendances : `node scripts/test-news-trial.mjs`, `node scripts/test-news-feeds.mjs`, `node scripts/test-google-trends.mjs`, `node scripts/test-news-trial-ui.mjs`, `node scripts/test-search-demand.mjs`, `node scripts/test-search-demand-schedule.mjs`, `node scripts/test-trend-signals.mjs` et `node scripts/test-storage-scripts.mjs` (bloque toute modification d’un script de stockage non reconnue par Supabase), puis `npm run build`.

Les tests de stockage et de chat utilisent des données synthétiques. Les commandes de migration qui exigent des configurations privées ne doivent pas être exécutées comme un test ordinaire. Aucun nouveau message public n’est nécessaire pour vérifier une modification de documentation.
