# Café : préparation du stockage Supabase

Source de départ vérifiée avec le déploiement : `30df8b78884385f08a4b6f15055873615e78624e`.
Le site reste sur Vercel. Le runtime courant utilise exclusivement Supabase ; les anciens drapeaux de backend et credentials Redis sont ignorés. Une configuration PostgreSQL absente ou invalide échoue explicitement. Les paragraphes de préparation ci-dessous décrivent le déploiement source immuable archivé, pas un chemin réactivable dans ce runtime.
Aucun outil ci-dessous ne charge `.env`, ne crée un compte ou ne déploie le site.

## Stockage et accès

`lib/redis.js` conserve l’interface utilisée par tous les stores et utilise uniquement `pg` et les fonctions SQL déterministes `cafe.redis_command` et `cafe.redis_script`. Il n’existe aucun RPC HTTP public ni exécution de SQL/Lua arbitraire. Les six opérations Lua connues sont reconnus par empreinte ; un changement non pris en charge échoue explicitement.

Le schéma `cafe` contient `entries` et `migration_stages`. Il reste hors des schémas exposés de l’API Supabase. Les valeurs string/hash/list/zset gardent les types de lecture du SDK Upstash, les échéances absolues et la présence des valeurs nulles. Les valeurs numériques qui perdraient leur précision sont refusées. Les mutations et scripts sont transactionnels, avec verrous par clé. L’expiration est contrôlée à la lecture et un nettoyage physique borné retire au plus 100 expirés par transaction.

Le template SQL crée `cafe_runtime` sans LOGIN s’il n’existe pas. Il préserve le LOGIN déjà provisionné par l’opérateur, vérifie l’absence de privilèges administrateur et applique NOINHERIT. Il donne uniquement USAGE du schéma, les droits requis sur `entries`, une policy RLS dédiée et EXECUTE des fonctions privées. `anon` et `authenticated` n’ont pas accès. Le runtime n’a aucun droit sur `migration_stages` ni sur Bank/Health.

Configuration serveur, exclusivement privée :

- `CAFE_DATABASE_URL` : connexion du rôle `cafe_runtime` via le pooler Supabase.
- `CAFE_DATABASE_CA` : certificat racine PEM officiel si nécessaire.

TLS vérifie la chaîne et le nom d’hôte. Le `sslmode` de l’URL est retiré après validation pour ne pas remplacer le CA explicite. Les sockets/connexions locales non TLS sont réservés aux tests (`NODE_ENV=test`). Pas de repli silencieux vers une autre base. Le SSE `/api/stream` utilise Node pour accéder au pool TCP ; son format, ses ticks et sa rotation de 24 secondes sont conservés.

## Export privé Upstash

Créer un fichier 0600 hors dépôt avec `{allowExport:true,source:{url,token}}`. Les valeurs proviennent de la configuration source autorisée ; ne pas les passer en arguments de commande.

```sh
node migration/export-redis.mjs --config /private/config.json --out /private/cafe-snapshot
```

Le dossier de sortie doit être nouveau et hors Git (liens symboliques résolus). Permissions 0700/0600. Le dump couvre uniquement `cafe:*`, `newsletter:latest` et `nicknames`, avec TYPE/valeurs brutes/PTTL/TIME lus atomiquement pour chaque clé, ordre stable, SHA256 et comptes par type. Limites explicites : 20 000 clés et 128 MiB ; aucun résultat tronqué. Le terminal ne reçoit que comptes et empreintes.

**L’export n’est pas un snapshot global tant que des écrivains restent actifs.** Le manifeste dit `consistent:false`. Pour le passage final, bloquer les routes mutatrices et les crons au niveau HTTP, laisser finir les requêtes déjà démarrées, puis exporter. Une panne de stockage seule ne constitue pas un gel : les stores actuels peuvent retourner un succès local en mode dégradé.

## Export protégé depuis Vercel

Quand les anciens secrets Upstash ne sont pas relisibles, l’opérateur peut déployer le point de préparation `/api/internal/cafe-migration` en gardant le backend Upstash. Configuration serveur : `MIGRATION_ENABLED=true`, `MIGRATION_TOKEN_HASH=sha256(token)`, `MIGRATION_TOKEN_EXPIRES_AT` en ISO UTC. Le token brut reste privé et se transmet uniquement en `Authorization: Bearer`.

Le fichier de l’outil contient alors `{allowExport:true,requireFrozen:false,source:{kind:"runtime",baseURL:"https://www.dinelliscafe.com",token}}`. La même commande d’export lit des pages vérifiées par empreinte ; elle ne reçoit jamais les credentials Redis. Pour l’export final, utiliser `requireFrozen:true` : phase gelée et identifiant de contrôle stables, contrôle final revalidé, drainage terminé. Le délai conservateur est **310 secondes**, car le code source possède un handler `maxDuration=300`. Un délai inférieur exige une preuve opérateur de la limite effective.

Le proxy bloque les API avant leur logique de fallback pendant le gel, y compris les GET mutateurs/crons. Les seules exceptions sont l’endpoint opérateur authentifié et un health minimal. Après import vérifié, la transition `activate` interdit définitivement de rouvrir l’ancienne source ; puis l’opérateur bascule le backend et met `MIGRATION_ENABLED=false`. Désactivés, proxy et endpoint ne dépendent plus d’Upstash.

## Import et répétition locale

Appliquer le template SQL dans un PostgreSQL de répétition ou dans le schéma cible explicitement autorisé. L’import utilise une connexion opérateur propriétaire du schéma ou un rôle temporaire dédié aux deux tables Café ; le rôle runtime ne peut pas importer les métadonnées de migration.

Le fichier privé de configuration doit contenir `target:{allowImport:true,stagingId,databaseURL,databaseCA?}`. Ajouter `localRehearsal:true` uniquement pour une base locale de test.

```sh
node migration/import-redis.mjs --config /private/config.json --snapshot /private/cafe-snapshot
```

Les outils opérateur utilisent des délais bornés distincts du runtime : requête client 90 secondes et `SET LOCAL statement_timeout='60s'` dans chaque transaction d’import/activation (sans modifier la session suivante). Les INSERT sont limités à 1 MiB et 100 lignes ; la relecture exacte utilise des pages de 8 lignes et un SHA incrémental. Le CLI ne publie en erreur qu’une phase fixe et un code validé.

L’import vérifie les permissions et empreintes du dump, refuse une cible non vide non reconnue, un autre stagingId ou tout état autre que `staging`. Il remplace atomiquement le contenu du staging, préserve les échéances absolues et vérifie chaque clé/type/valeur/échéance avant commit. Les entrées déjà expirées restent exclues. L’import ne marque jamais la cible active. L’outil opérateur séparé ci-dessous exige une autorisation et une empreinte figée avant d’activer la cible ; tout réimport est alors refusé. Ne jamais réinitialiser un staging actif.

## Vérification

```sh
node scripts/test-cafe-postgres.mjs
node --test scripts/test-supabase-store.mjs scripts/test-cafe-storage-migration.mjs scripts/test-cafe-chat-postgres.mjs
node --test scripts/test-news-trial.mjs scripts/test-cafe-news.mjs scripts/test-news-feeds.mjs
```

Les tests PostgreSQL créent un cluster temporaire privé sur socket Unix, sans TCP ni Supabase distant, puis l’arrêtent et le suppriment. Ils couvrent RLS, privilèges, concurrence, NX/TTL, listes/hashes/zset, scripts Trends, conservation de sept jours, import et garde d’activation. Le test chat appelle les vraies routes locales et vérifie les messages partagés, le SSE, surnoms, participants, anti-spam et expirations de présence/sièges/modération. Il n’envoie aucune notification externe.

La source est vérifiée en lecture seule. Après la bascule, l’opérateur publie une seule fois le message exact autorisé `Test technique — migration Supabase`, observe le même message dans deux vrais onglets, puis le retire précisément. Le bar utilise `POST /api/seats`; le salon est séparé (`/api/secret-room`). Vérifier une place libre avant publication. Attention : le DELETE existant choisit par IP, pas par identifiant/session ; le retrait strict d’un test doit comparer les champs de son reçu exact. Le compteur de présence et la préférence de surnom sont indexés par IP : deux onglets sur le même réseau ne représentent pas nécessairement deux visiteurs uniques.

## Activation et nettoyage opérateur

Ajouter `target.allowActivate:true` et `target.snapshotSha256` dans la configuration privée, puis :

```sh
node migration/operate-store.mjs --config /private/config.json --snapshot /private/cafe-final --action activate
```

L’activation exige un export final `consistent:true` avec contrôle source `frozen`, le même stagingId et SHA256. Elle prend le même verrou transactionnel que l’import et revérifie chaque entrée encore vivante avant de marquer `active`. Un retry sur le même staging déjà actif ne réimporte ni ne modifie les nouvelles écritures.

Pour retirer uniquement la publication autorisée après preuve dans les deux onglets, ajouter `target.allowCleanupTest:true` et `cleanup:{entry,regular}` contenant les reçus exacts (id, sessionId, timestamp, message ; id, nickname, timestamp, message pour l’historique), puis :

```sh
node migration/operate-store.mjs --config /private/config.json --action cleanupTest
```

La fonction privée n’est accordée qu’au rôle opérateur. Elle verrouille les clés dans le même ordre que les stores, compare les reçus, retire au plus un message récent exact et ne change aucun compteur. Un reçu par empreinte rend les retries idempotents, même en présence de doublons identiques.

Les stores canoniques refusent tout succès local en cas de panne PostgreSQL. Les conversations Mike/Eye utilisent une mutation atomique connue, un identifiant de génération et une comparaison avant réponse/suppression ; aucun appel IA ne retient un verrou SQL. Les clients du chat retirent leur bulle optimiste sur erreur et préservent le texte à réessayer.
