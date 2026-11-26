# Mise à niveau de Kessel (v1.2 vers v1.3)

Ce document décrit la mise à niveau d'une instance self-host existante, et l'installation d'une instance neuve.

## Avant toute mise à jour

Faites une sauvegarde de la base. Kessel n'en réalise aucune automatiquement.

```bash
docker compose exec postgres pg_dump -U <user> -d <db> -Fc > kessel-<date>.dump
```

Remplacez `<user>` et `<db>` par `POSTGRES_USER` et `POSTGRES_DB` de votre `.env`. Pour restaurer : `pg_restore -U <user> -d <db> --clean kessel-<date>.dump`.

## Mise à niveau d'une instance v1.2

Jusqu'à la v1.2, le schéma était créé par une synchronisation directe, sans historique de migrations. À partir de la v1.3, le schéma est appliqué uniquement par des migrations versionnées.

Au premier démarrage de l'API v1.3 :

1. l'API compare votre base au schéma v1.2 de référence ;
2. si la base est identique, l'historique `_prisma_migrations` est créé automatiquement (baseline), puis les migrations v1.3 sont appliquées ;
3. si la base diverge, le conteneur refuse de démarrer et sort avec le code 2, sans aucune écriture et sans relance automatique.

Causes possibles d'un code 2 : colonne ou table ajoutée à la main, index modifié, instance restée sur une version antérieure à la v1.2, ou migration partiellement appliquée par un outil tiers.

Que faire en cas de code 2 :

1. lisez le message dans `docker compose logs api` : il décrit l'écart détecté ;
2. restaurez la sauvegarde ou annulez la modification manuelle à l'origine de l'écart ;
3. si l'instance est en v1.1, suivez la section suivante ;
4. relancez `docker compose up`.

## Instances encore en v1.1

Passez d'abord par l'image v1.2 (démarrez-la une fois jusqu'à ce que l'API réponde sur `/api/health`), puis passez à la v1.3. La baseline automatique ne reconnaît que le schéma v1.2.

## Acomptes et chiffre d'affaires encaissé

Au déploiement, le chiffre d'affaires encaissé de mois passés augmente une fois. Les acomptes et soldes déjà encaissés avant la v1.3, qui n'ont pas de facture, sont désormais comptés en HT à leur vrai mois d'encaissement. Ce changement est attendu, il ne se reproduit pas aux déploiements suivants.

- Le chiffre d'affaires facturé d'une facture déjà émise ne change pas : aucune facture d'acompte n'est créée rétroactivement.
- Pour une facture finale émise après la mise à niveau qui reprend un acompte antérieur sans facture, le HT de cet acompte s'ajoute au facturé du mois de la facture. Pour une facture émise avant la mise à niveau, il n'entre que dans la rentabilité cumulée du projet, jamais dans la série mensuelle.
- Les paiements de solde en attente créés automatiquement avant la v1.3 disparaissent des listes et ne sont comptés dans aucun agrégat. Aucun appel n'est fait à Stripe et aucun paiement n'est annulé.
- Le HT d'un acompte historique est recalculé depuis le budget figé du projet ; un budget illisible retombe sur le taux de TVA par défaut de l'organisation. Faites relire ces montants par votre comptable.

### Paiements encaissés pendant la mise à niveau

L'API applique elle-même les migrations au démarrage de son conteneur. N'exécutez pas `prisma migrate deploy` à la main pendant que l'ancienne API tourne encore, et arrêtez toute seconde instance avant de démarrer la v1.3.

Si un acompte est tout de même encaissé par une version antérieure sur une base déjà migrée (seconde instance, migration lancée à la main, retour temporaire à l'image v1.2), il est rattaché aux acomptes historiques au démarrage suivant de l'API. Il est compté à son mois d'encaissement (date de dernière mise à jour du paiement), sans facture d'acompte, et apparaît dans « Acomptes à déduire » comme un acompte sans facture. Le nombre de paiements rattachés figure dans `docker compose logs api`.

Un tel acompte doit être déduit du solde du projet. L'émission d'un solde qui ne le déduit pas est refusée, et le dialogue d'émission propose « Déduire de cette facture ». Revoyez les soldes en brouillon après un démarrage dont les journaux annoncent des acomptes rattachés. Les acomptes encaissés avant la mise à niveau, marqués par la migration, ne déclenchent pas ce refus. Un solde déjà en brouillon au moment de la mise à niveau peut donc partir sans les déduire : vérifiez chacun de ces brouillons avant de l'émettre.

Les colonnes concernées de la table `Payment` sont `legacyUninvoiced` (acompte historique sans facture) et `legacySweptAt` (date du rattachement au démarrage, vide pour un acompte marqué par la migration).

## Image Node 22

L'image de l'API est désormais basée sur `node:22-slim` (au lieu de `node:20-slim`). Reconstruisez l'image : `docker compose build api`. Pour le développement local, utilisez Node 22.

## Nouvelles variables d'environnement

| Variable | Défaut | Comportement si absente |
|----------|--------|-------------------------|
| `PAYMENT_LINK_SECRET` | aucun (32 caractères minimum) | Repli sur `BETTER_AUTH_SECRET` (kid `legacy`) avec un avertissement au démarrage ; l'API démarre quand même |
| `PAYMENT_LINK_KID` | `v1` | Identifiant du secret courant |
| `PAYMENT_LINK_SECRET_PREVIOUS` | vide | Anciens secrets encore acceptés, au format `kid:secret,kid:secret` |
| `SMTP_HOST` | aucun | Mode console : les e-mails sont journalisés, les envois sont désactivés dans l'interface |
| `SMTP_PORT` | `587` | |
| `SMTP_SECURE` | `false` | |
| `SMTP_USER` | aucun | |
| `SMTP_PASSWORD` | aucun | |
| `MAIL_FROM` | aucun | Obligatoire dès que `SMTP_HOST` est défini |
| `SIGNUP_MODE` | `closed` | Inscription fermée : le premier compte s'ouvre avec le code d'installation. `open` exige `SMTP_HOST` (l'API refuse de démarrer sinon) |
| `CAPTCHA_ENABLED` | `false` | Pas de captcha sur l'inscription |
| `QUOTA_AI_PER_MONTH`, `QUOTA_PDF_PER_MONTH` | vide | Illimité en mode fermé ; 20 générations IA et 50 PDF par mois et par organisation en mode ouvert |
| `LEGAL_TERMS_VERSION`, `LEGAL_PRIVACY_VERSION` | version fournie | Format `AAAA-MM-JJ` ; la changer demande une nouvelle acceptation à chaque compte |
| `LEGAL_TERMS_FILE`, `LEGAL_PRIVACY_FILE` | vide | Modèle fourni, à compléter ; sinon chemin d'un fichier Markdown monté dans le conteneur |
| `EXPORT_TTL_DAYS` | `7` | Validité des liens de téléchargement des exports, de 1 à 30 jours |
| `PROCESSOR_{HOSTING,SMTP,STRIPE,AI}_{NAME,COUNTRY,ROLE}`, `PROCESSOR_AI_REGION` | vide | Sous-traitants affichés dans la politique de confidentialité |
| `AI_PROVIDER` | vide | IA désactivée. Valeurs : `anthropic`, `bedrock`, `openai-compatible` (voir « IA : fournisseur déclaré ») |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_AWS_REGION` | vide | Requis selon le fournisseur déclaré |
| `APP_ORIGIN` | `http://localhost` | Origine publique de l'application |
| `EINVOICE_CREDENTIALS_KEYS` | vide | Trousseau `kid:<64 hex>,kid:<64 hex>` qui chiffre les identifiants de plateforme agréée. Sans lui, la connexion à une plateforme agréée répond « non configurée » ; l'API démarre quand même |

## IA : fournisseur déclaré (AI_PROVIDER)

L'IA ne démarre plus sur la seule clé `ANTHROPIC_API_KEY`, et Kessel n'a plus de modèle par défaut : le fournisseur et le modèle sont ceux que vous déclarez.

**Si votre instance utilisait l'IA avec `ANTHROPIC_API_KEY` seule**, ajoutez à votre `.env` :

```
AI_PROVIDER=anthropic
KESSEL_AI_MODEL=<identifiant du modèle à utiliser>
```

Sans `AI_PROVIDER`, l'API démarre, l'IA est désactivée et le journal indique : « ANTHROPIC_API_KEY est renseignée mais AI_PROVIDER est vide : l'IA est désactivée. Ajoutez AI_PROVIDER=anthropic et le modèle pour la réactiver (voir UPGRADE.md). »

Une configuration incomplète empêche l'API de démarrer, avec un message qui nomme les variables manquantes (par exemple « Configuration IA incomplète : AI_PROVIDER=openai-compatible exige AI_BASE_URL. Renseignez-les, ou videz AI_PROVIDER pour désactiver l'IA. »). Une valeur inconnue d'`AI_PROVIDER` est refusée de la même façon.

Variables requises par fournisseur (`KESSEL_AI_MODEL` l'est toujours) :

| `AI_PROVIDER` | Variables requises | Facultatives |
|---------------|--------------------|--------------|
| `anthropic` | `ANTHROPIC_API_KEY` | |
| `openai-compatible` (Mistral, Scaleway, OVHcloud, Ollama, OpenAI) | `AI_BASE_URL` | `AI_API_KEY` (serveur local sans clé) |
| `bedrock` | `AI_AWS_REGION` | identifiants AWS par la chaîne par défaut |

Déclarez aussi `PROCESSOR_AI_NAME`, `PROCESSOR_AI_COUNTRY` et `PROCESSOR_AI_REGION` : la politique de confidentialité n'affiche le sous-traitant IA que si l'IA est configurée, avec ces valeurs (« Non renseigné » si vides). Rien n'est déduit de l'URL du fournisseur.

Délais : chaque appel au fournisseur dure au plus 120 s, un réessai automatique est fait quand la réponse du modèle est mal formée, et le pire cas de bout en bout est de l'ordre de 8 minutes (2 essais applicatifs, un réessai du SDK `anthropic` ou 2 tentatives `bedrock`, 120 s chacun ; `openai-compatible` n'a pas de réessai de transport, soit 4 minutes au plus). Réglez le délai de lecture de votre reverse proxy en conséquence.

Fournisseur `openai-compatible` : il couvre Mistral, Scaleway, OVHcloud, Ollama et OpenAI, par `POST {AI_BASE_URL}/chat/completions` avec `response_format: json_object`. Le paramètre `max_tokens` est envoyé : les modèles de raisonnement OpenAI qui exigent `max_completion_tokens` ne sont pas pris en charge. Choisissez un modèle dont le contexte est d'au moins 16 000 jetons (brief, grille de tarifs et exemples gagnés tiennent dans ce budget). La prise en charge de `response_format: json_object` dépend du service : aucun modèle n'est annoncé « testé » sans passage réel.

Changer `AI_PROVIDER`, le modèle ou une clé exige un redémarrage de l'API : la configuration est lue au démarrage, sans bascule à chaud.

## Rotation du secret des liens de paiement

1. Placez l'ancien couple dans `PAYMENT_LINK_SECRET_PREVIOUS` (`<ancien kid>:<ancien secret>`).
2. Définissez le nouveau secret dans `PAYMENT_LINK_SECRET` et un nouveau `PAYMENT_LINK_KID`.
3. Redémarrez l'API.

Les liens déjà envoyés restent valides : ils sont vérifiés par empreinte et rattachés à leur kid.

Ne faites pas tourner `BETTER_AUTH_SECRET` tant que des liens hérités (kid `legacy`) doivent encore être réaffichés : il faudrait alors les régénérer.

## Rotation de la clé des identifiants de plateforme agréée

1. Générez une nouvelle clé : `node -e "console.log('k2:'+require('crypto').randomBytes(32).toString('hex'))"`.
2. Placez-la EN TÊTE de `EINVOICE_CREDENTIALS_KEYS` et gardez l'ancienne à la suite : `k2:<nouvelle>,k1:<ancienne>`.
3. Redémarrez l'API.

Les identifiants déjà enregistrés restent lisibles, car chaque connexion garde l'identifiant de la clé qui l'a chiffrée. Les nouvelles connexions utilisent la clé de tête. Retirez l'ancienne clé seulement quand plus aucune connexion ne l'utilise, ou faites reconnecter la plateforme depuis les réglages.

## Liens de paiement existants

Les liens de paiement de facture déjà émis (non payés) expirent 30 jours après le déploiement de la v1.3. Au-delà, régénérez le lien depuis la facture.

## Installation neuve

1. `cp .env.example .env` puis renseignez les secrets.
2. **Obligatoire** : générez `PAYMENT_LINK_SECRET` avec `openssl rand -base64 48` et renseignez-le dans `.env` avant le premier démarrage.
3. Optionnel : configurez `SMTP_*` et `MAIL_FROM` pour activer l'envoi d'e-mails.
4. `docker compose up`.
5. Créez le premier compte avec le code d'installation (voir la section suivante).

Une instance mise à jour sans `PAYMENT_LINK_SECRET` démarre quand même, afin de ne pas couper un self-host existant. Tant que le repli sur `BETTER_AUTH_SECRET` est actif, l'API journalise au démarrage un avertissement explicite : « PAYMENT_LINK_SECRET absent ». Ajoutez la variable à la prochaine maintenance.

## Inscription, onboarding et RGPD (v1.3 phase 4)

Cette section décrit ce que la phase change pour l'opérateur. Les textes légaux fournis sont des modèles : faites-les relire par un juriste avant d'ouvrir l'instance au public.

### Mode d'inscription : `SIGNUP_MODE`

- **`closed` (défaut)** : une instance sans compte affiche un code d'installation dans `docker compose logs api`. Saisissez-le sur la page de connexion pour créer le premier compte. Le code change à chaque redémarrage de l'API tant qu'aucun compte n'existe, et ne sert plus une fois le premier compte créé. Ensuite, l'inscription est fermée.
- **`open`** : instance d'essai, ouverte à toute personne. Le mode exige un serveur SMTP : sans `SMTP_HOST`, l'API refuse de démarrer avec « SIGNUP_MODE=open exige un serveur SMTP : renseignez SMTP_HOST ou passez SIGNUP_MODE=closed. » et sort avec un code non nul. Les quotas par défaut sont de 20 générations IA et 50 PDF par mois et par organisation ; surchargez-les avec `QUOTA_AI_PER_MONTH` et `QUOTA_PDF_PER_MONTH`.

### Comptes existants

Au premier démarrage, les comptes déjà présents sont marqués « email vérifié » une seule fois. À leur prochaine connexion, un écran d'acceptation leur présente les conditions d'utilisation et la politique de confidentialité en vigueur.

### Réinitialiser un mot de passe sans SMTP

Sans SMTP, le lien « Mot de passe oublié » n'envoie rien. Un administrateur ayant accès au conteneur réinitialise le mot de passe en une commande :

```bash
docker compose exec api node apps/api/dist/cli.js reset-password <email>
```

La commande remplace le mot de passe, ferme toutes les sessions du compte et affiche une seule ligne sur le terminal : `Nouveau mot de passe pour <email> : <mot de passe>`. Ce mot de passe n'est écrit dans aucun journal de l'application : notez-le, transmettez-le à la personne et demandez-lui de le changer. Ne redirigez pas la sortie de la commande vers un fichier ni vers un journal. La commande supprime aussi les liens de réinitialisation encore en attente pour ce compte. Quand `SMTP_HOST` est renseigné, la commande refuse : l'utilisateur passe par « Mot de passe oublié » sur la page de connexion.

### Avant d'ouvrir l'inscription (`SIGNUP_MODE=open`)

L'ouverture est le dernier réglage à changer. Tant que ces points ne sont pas réunis, les emails de vérification risquent d'atterrir en spam et les inscriptions de rester bloquées.

1. **SPF** : le domaine d'envoi autorise le fournisseur SMTP.
2. **DKIM** : les clés du fournisseur sont publiées dans la zone DNS.
3. **DMARC** : commencez par une politique `p=none`, avec une adresse de rapport, avant de durcir.
4. **Alignement** : le domaine de `MAIL_FROM` est celui qui est signé par DKIM et couvert par SPF.
5. **Envoi réel** : envoyez un email de vérification vers une boîte externe (pas un alias de votre domaine) et lisez l'en-tête `Authentication-Results` : SPF, DKIM et DMARC doivent y valoir `pass`.

### Réseau et adresses

- Derrière un autre reverse proxy que le Caddy fourni, configurez les proxies de confiance pour que `X-Forwarded-For` donne l'adresse réelle du client : la limite de débit des inscriptions et l'audit en dépendent.
- Ne publiez jamais le port 3000 de l'API (pas de `ports:` sur le service `api`) : seul Caddy doit l'atteindre. Un accès direct permet de falsifier `X-Forwarded-For` et contourne la limite de débit des inscriptions.
- Si un CDN ou un autre proxy se place devant Caddy, déclarez-le explicitement dans `trusted_proxies` de Caddy. Sans cela, Caddy ne fait pas confiance à l'en-tête transmis par le CDN et toutes les requêtes semblent venir du CDN.
- Le code d'installation est écrit en clair dans les journaux du conteneur de l'API. Une fois le premier compte créé il ne sert plus, mais il reste dans l'agrégateur de journaux si vous en utilisez un : limitez l'accès à ces journaux, ou purgez la ligne après l'installation.
- Après 20 saisies erronées du code d'installation (toutes adresses confondues), Kessel tire un nouveau code et l'écrit de nouveau dans les journaux : le code précédent ne vaut plus rien. Un tiers peut donc, sans rien deviner, rendre un code périmé : si votre saisie est refusée alors que le code est correct, relisez la dernière ligne « Code d'installation » des journaux du conteneur de l'API et utilisez celle-là. Tant que le premier compte n'existe pas, l'API ne doit pas être exposée à Internet sans contrôle d'accès.
- `BETTER_AUTH_URL` doit être l'URL publique en HTTPS : les liens des emails de vérification et de réinitialisation en sont construits.

### En-têtes de sécurité

Le `Caddyfile` fourni pose sur toutes les réponses (web, API et erreurs de Caddy) trois en-têtes, qui remplacent ceux de l'amont :

- `Referrer-Policy: no-referrer` : le lien de réinitialisation de mot de passe porte son jeton dans l'URL.
- `X-Content-Type-Options: nosniff` : le navigateur ne devine pas le type d'un fichier téléchargé (exports, fichiers du portail).
- `X-Frame-Options: DENY` : aucune page de Kessel ne peut être intégrée dans une iframe d'un autre site. Le paiement Stripe n'est pas touché : c'est un iframe de Stripe dans nos pages, pas l'inverse. Si vous voulez intégrer une page de Kessel ailleurs, remplacez cet en-tête par `Content-Security-Policy "frame-ancestors https://votre-site.example"`.

`Strict-Transport-Security` n'est pas posé : le `Caddyfile` fourni écoute en HTTP (`:80`), sans TLS, et un navigateur ignore cet en-tête sur HTTP. Quand vous remplacez `:80` par votre domaine (Caddy obtient alors le certificat et termine le TLS), ajoutez dans le bloc `header` :

```
Strict-Transport-Security "max-age=31536000"
```

Ne l'ajoutez qu'une fois HTTPS vérifié de bout en bout : le navigateur refusera ensuite le HTTP pour ce domaine pendant un an. Derrière un autre reverse proxy qui termine le TLS, posez l'en-tête sur ce proxy. Aucune `Content-Security-Policy` n'est fournie : elle doit autoriser `js.stripe.com` et dépend de votre déploiement.

Après une modification du `Caddyfile`, validez-le avant de redémarrer : `docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile`.

### Textes légaux

Les conditions d'utilisation et la politique de confidentialité sont des modèles. Pour les remplacer, montez un fichier Markdown en lecture seule dans le conteneur de l'API et indiquez son chemin dans `LEGAL_TERMS_FILE` et `LEGAL_PRIVACY_FILE`. Changez ensuite `LEGAL_TERMS_VERSION` et `LEGAL_PRIVACY_VERSION` (format `AAAA-MM-JJ`) : chaque compte devra accepter la nouvelle version. Déclarez vos sous-traitants avec les variables `PROCESSOR_*` pour qu'ils figurent dans la politique de confidentialité. Kessel ne fixe pas de durée de conservation et ne vaut pas avis juridique : ces choix relèvent de votre responsabilité.

Montez chaque fichier directement : bind mount d'un fichier (`./cgu.md:/legal/cgu.md:ro`), pas un répertoire de secret Docker ni un ConfigMap Kubernetes. Ces montages exposent le fichier par un lien symbolique (`..data/`) qui sort du répertoire du fichier désigné ; Kessel refuse ce cas (protection contre les liens symboliques vers l'extérieur) et l'API répond 503 sur le texte concerné, de façon permanente. Quand un texte répond 503, les journaux de l'API portent une ligne `Texte légal indisponible : terms (ENOENT)` : le code est `ENOENT` (fichier absent), `EACCES` (droit de lecture manquant), `OUTSIDE_MOUNT` (lien symbolique sortant), `PATH_TRAVERSAL`, `NOT_A_FILE` ou `TOO_LARGE` (plus de 200 Ko). Le chemin n'y figure jamais.

### Exports

Chaque utilisateur peut demander l'export de ses données personnelles (RGPD). L'organisation dispose en plus d'un export mensuel, qui exige un SMTP configuré pour envoyer le lien de téléchargement. La validité des liens se règle avec `EXPORT_TTL_DAYS`.

Quelques comportements à connaître :

- **Archive plafonnée.** Les documents d'une archive (PDF des factures et des avoirs, Factur-X, propositions, fichiers du portail) sont plafonnés à 1 Gio au total. Au-delà, les documents restants ne sont pas inclus : `manifest.json` les liste dans `missing` avec la raison `archive_size_limit`.
- **Exports interrompus.** Un export en cours depuis plus d'environ 17 minutes (génération, envoi de l'email, marge) est considéré comme mort. Il n'est plus récupéré au démarrage s'il est plus récent : le passage de 04:00 le passe en échec `INTERRUPTED`, et l'export mensuel du mois concerné se relance à la main depuis la page des données.
- **Génération bloquée.** Une génération qui ne rend jamais la main (appel réseau sans délai) est abandonnée au bout du même délai d'environ 17 minutes : la file avance, l'API journalise `Export <identifiant> abandonné : plafond … dépassé` et la ligne devient périmable comme celle d'un processus mort. La tâche abandonnée n'est pas arrêtée (Node ne sait pas interrompre un appel en cours) ; elle ne peut plus faire passer la ligne en `DONE` une fois celle-ci close par la péremption.
- **Doublon d'email possible.** Si le serveur SMTP met plus de 30 secondes à répondre puis envoie tardivement, ou si l'export passe en échec après l'envoi, l'owner peut recevoir l'email du mois et voir malgré tout une ligne en échec. Une relance manuelle enverra alors un second email.
- **Relance manuelle.** Elle reste permise quand l'export mensuel est désactivé : seul le passage automatique dépend du réglage.
- **Suppression d'organisation.** La route est limitée à 5 requêtes par 15 minutes et par utilisateur (429 au-delà). Un verrou ou une instruction trop longue répond 503 sans rien supprimer : réessayez. Si un export finissait après la purge du stockage (cas improbable), son archive resterait sous `exports/{identifiant d'organisation}/` : retirez-la à la main.
- **Coupure de connexion pendant la suppression d'organisation.** Si la connexion à Postgres se coupe exactement pendant le `COMMIT`, l'API répond en erreur sans savoir si la suppression a été validée. Quand elle l'a été, les données ont disparu mais la purge du stockage n'a pas eu lieu : les objets restent sous `invoices/{identifiant d'organisation}/`, `exports/{identifiant d'organisation}/` (bucket signé) et `portal/{identifiant d'organisation}/` (bucket du portail). Si, après une telle erreur, l'organisation n'existe plus, retirez ces préfixes à la main. Cas rare, accepté : une instance par client.
- **Verrou consultatif et génération en cours.** Les passages planifiés (export mensuel, nettoyage) s'exécutent sous un verrou consultatif Postgres lié à la connexion. Si cette connexion se coupe, Postgres libère le verrou mais la tâche en cours n'est pas arrêtée : une seconde instance pourrait alors prendre le verrou et exécuter le même passage en parallèle. Les transitions de statut des exports sont conditionnelles en base, mais un email d'export peut partir deux fois. Cas accepté : Kessel suppose une seule instance de l'API par client (voir « Réseau et adresses »).

### Variables transmises par le compose

Le `docker-compose.yml` transmet désormais à l'API `STRIPE_SECRET_KEY`, `PORTAL_JWT_SECRET` et `WEBHOOK_ENCRYPTION_KEY` depuis votre `.env`, en plus des variables de cette phase. Vérifiez qu'elles y sont renseignées avant la mise à jour.
