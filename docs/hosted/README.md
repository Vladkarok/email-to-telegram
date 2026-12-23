---
title: Hosted bot
description: >-
  The hosted email-to-telegram bot @tgemails_Bot: what it is, who runs it, its
  policies, and how to reach the operator.
permalink: /hosted/
---

# Hosted bot

[@tgemails_Bot](https://t.me/tgemails_Bot) is the hosted instance of
`email-to-telegram`. You create addresses in the bot and mail sent to them
arrives in Telegram. You need no domain, no server and no Cloudflare account.

One independent operator runs it as a donation-supported service. These pages
are written by the operator and are not legal advice.

> **Status:** Hosted is free and supported by donations: one free tier for
> everyone, no paid plans, no automated billing, and no self-serve checkout.

## Getting started

Open the bot, send `/start` and tap **Create my first address**, or send
`/newemail`. For 15 minutes a new address accepts one mail from any verified
sender; allow that sender with one tap under the mail, or enter a sender
yourself. All other mail is rejected.

`/plan` shows the current limits of the free tier. `/help` lists common commands.

## Policies and support

- [Support](./support.md): five things that commonly go wrong, and how to fix
  them
- [Privacy and data requests](./privacy-and-data-requests.md): what is stored,
  where, for how long, and how to export or erase it
- [Acceptable use](./acceptable-use.md): what the service is for, what is
  prohibited, and how to report abuse
- [Pricing and terms](./pricing-and-terms.md): the free tier, donations, and
  case-by-case arrangements

## Contacts

- **Support and higher limits:** [@yolovlad](https://t.me/yolovlad) on
  Telegram. Include your alias name and a short description of the issue.
- **Privacy, data access and erasure:** `vladyslavkarpenko3@gmail.com`. Export
  and deletion are self-serve in the bot with `/export_me` and `/delete_me`;
  email covers what the bot cannot handle.
- **Abuse reports:** `vladyslavkarpenko3@gmail.com`, with `ABUSE:` at the start
  of the subject line.
- **Bugs and ideas:**
  [GitHub issues](https://github.com/Vladkarok/email-to-telegram/issues).

## Running it yourself

The hosted bot runs the same MIT-licensed code that is in the repository. The
[first deployment guide](https://github.com/Vladkarok/email-to-telegram#first-deployment-guide)
covers setting up your own instance.
