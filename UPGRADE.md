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

## Rotation du secret des liens de paiement

1. Placez l'ancien couple dans `PAYMENT_LINK_SECRET_PREVIOUS` (`<ancien kid>:<ancien secret>`).
2. Définissez le nouveau secret dans `PAYMENT_LINK_SECRET` et un nouveau `PAYMENT_LINK_KID`.
3. Redémarrez l'API.

Les liens déjà envoyés restent valides : ils sont vérifiés par empreinte et rattachés à leur kid.

Ne faites pas tourner `BETTER_AUTH_SECRET` tant que des liens hérités (kid `legacy`) doivent encore être réaffichés : il faudrait alors les régénérer.

## Liens de paiement existants

Les liens de paiement de facture déjà émis (non payés) expirent 30 jours après le déploiement de la v1.3. Au-delà, régénérez le lien depuis la facture.

## Installation neuve

1. `cp .env.example .env` puis renseignez les secrets.
2. **Obligatoire** : générez `PAYMENT_LINK_SECRET` avec `openssl rand -base64 48` et renseignez-le dans `.env` avant le premier démarrage.
3. Optionnel : configurez `SMTP_*` et `MAIL_FROM` pour activer l'envoi d'e-mails.
4. `docker compose up`.

Une instance mise à jour sans `PAYMENT_LINK_SECRET` démarre quand même, afin de ne pas couper un self-host existant. Tant que le repli sur `BETTER_AUTH_SECRET` est actif, l'API journalise au démarrage un avertissement explicite : « PAYMENT_LINK_SECRET absent ». Ajoutez la variable à la prochaine maintenance.
