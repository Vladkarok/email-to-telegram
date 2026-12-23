# email-to-telegram

Des alias e-mail qui livrent le courrier dans Telegram. Créez une adresse
depuis un bot Telegram, choisissez qui peut y écrire, et lisez les messages
dans une conversation privée, un groupe ou un sujet de forum.

[English](README.md) · [Українська](README.uk.md) · [中文](README.zh-CN.md) ·
Français · [Italiano](README.it.md)

<img src="docs/assets/demo.webp" alt="Démo : créer un alias, envoyer un e-mail, le recevoir dans Telegram" width="380" />

## Deux façons de l'utiliser

**Le bot hébergé.** Ouvrez [@tgemails_Bot](https://t.me/tgemails_Bot), envoyez
`/start` et appuyez sur **Créer ma première adresse**, ou envoyez directement
`/newemail`. Une nouvelle adresse rejette tout le courrier tant que vous n'avez
pas autorisé d'expéditeur. Appuyez sur **Accepter le premier e-mail** pour
laisser entrer un e-mail puis autoriser son expéditeur, ou saisissez
l'expéditeur vous-même. Pas besoin de domaine, de serveur ni de compte
Cloudflare. Il existe une offre gratuite ; `/plan` dans le bot en affiche les
limites actuelles. Si vos besoins dépassent ces limites, écrivez à
[@yolovlad](https://t.me/yolovlad).

La documentation du bot hébergé (en anglais) se trouve sur le
[site du projet](https://vladkarok.github.io/email-to-telegram/). En cas de
problème, commencez par la
[page d'assistance](https://vladkarok.github.io/email-to-telegram/hosted/support/).
Avant d'en dépendre, lisez les
[règles d'utilisation](https://vladkarok.github.io/email-to-telegram/hosted/acceptable-use/)
et la [politique de confidentialité](https://vladkarok.github.io/email-to-telegram/hosted/privacy-and-data-requests/).

**Votre propre serveur.** Le code est sous licence MIT. Cloudflare Email
Routing reçoit le courrier de votre domaine, un petit Worker vérifie l'alias,
et une application Node sur votre serveur livre le message dans Telegram. Le
guide de déploiement est en anglais :
[First deployment guide](README.md#first-deployment-guide).

## À quoi ça sert

- les alertes d'applications, de serveurs et de supervision de disponibilité
- les notifications de CI, de déploiement et de GitHub
- les notifications SaaS qui se perdent dans une boîte trop pleine
- les automatisations capables d'envoyer un e-mail, comme un flux Power Automate
- les alertes d'une équipe dans un seul groupe ou sujet Telegram

Le bot fonctionne dans un seul sens, volontairement. Il n'envoie jamais
d'e-mail. Les copies stockées des messages et des pièces jointes expirent
(après 7 jours avec l'offre gratuite), et Telegram conserve les messages livrés.

## Modèle de confiance

N'utilisez pas ce projet comme coffre-fort ni pour transmettre des secrets,
codes de récupération, mots de passe, documents médicaux, juridiques ou
financiers, ou tout autre contenu très confidentiel.

Qui peut voir votre courrier :

- Cloudflare (achemine le courrier entrant) et Telegram (conserve les messages livrés)
- l'opérateur du serveur et toute personne ayant accès à ses sauvegardes
- toute personne ayant accès à la conversation Telegram de destination
- toute personne ayant accès au jeton du bot

Telegram est ici un canal pratique, pas un système d'alerte d'urgence.

## Commandes du bot

| Commande                                  | Rôle                                                                                         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| `/start`                                  | Ouvrir le menu de gestion en conversation privée                                             |
| `/newemail [nom]`                         | Créer un alias pour la conversation ou le sujet actuel                                       |
| `/listemail`                              | Lister vos alias                                                                             |
| `/pauseemail <nom>`                       | Mettre un alias en pause                                                                     |
| `/resumeemail <nom>`                      | Réactiver un alias en pause                                                                  |
| `/deleteemail <nom>`                      | Supprimer un alias                                                                           |
| `/settings <nom>`                         | Format d'affichage, dédoublonnage, mode confidentialité                                      |
| `/settings notices on\|off`               | Activer ou désactiver les avis sur les expéditeurs rejetés                                   |
| `/label <nom> <texte>`                    | Donner une courte étiquette à un alias (`--clear` la retire)                                 |
| `/allow add <nom> <e-mail_ou_domaine>`    | Autoriser un expéditeur                                                                      |
| `/allow remove <nom> <e-mail_ou_domaine>` | Retirer une autorisation                                                                     |
| `/allow list <nom>`                       | Voir les expéditeurs autorisés                                                               |
| `/usage`                                  | Usage de ce mois-ci et limites (bot hébergé)                                                 |
| `/plan`                                   | Offre actuelle et ses limites (bot hébergé)                                                  |
| `/billing`                                | Statut de facturation et détails de l'offre (bot hébergé)                                    |
| `/donate`                                 | Soutenir le projet (bot hébergé)                                                             |
| `/privacy`                                | Voir ce que le bot conserve et vos droits sur ces données                                    |
| `/export_me`                              | Télécharger une copie JSON de vos données (en message privé uniquement)                      |
| `/delete_me`                              | Supprimer votre compte et les données stockées (en privé ; journaux et sauvegardes expirent) |
| `/language`                               | Changer la langue du bot                                                                     |
| `/help`                                   | Aide                                                                                         |

## Licence

[MIT](LICENSE)
