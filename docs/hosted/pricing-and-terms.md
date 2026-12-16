---
title: Pricing and terms
description: >-
  The hosted email-to-telegram bot is free and supported by donations: one free
  tier, optional donations, and case-by-case arrangements. No paid plans.
---

# Hosted Pricing And Terms

How the hosted `email-to-telegram` service is offered and supported. Written by
the operator; not legal advice.

> **Status:** The hosted service is free for everyone and supported by
> donations. There are no paid plans, no automated billing, and no self-serve
> checkout. You can support the service with optional donations or reach out
> personally if you need higher limits (see below).

## Self-Hosting

The project is MIT-licensed. Self-hosting is free, well-documented, and the
recommended path for serious or high-volume use. See the
[first deployment guide](https://github.com/Vladkarok/email-to-telegram#first-deployment-guide)
in the repository README for setup.

## Free Tier

Hosted is a single free tier for everyone, supported by donations.

- One inbound shared domain (operator-managed).
- Daily abuse-prevention rate limit on new alias creations (**10 per Telegram
  user per day**; failed attempts for already-taken names do not consume a
  slot).
- No automated billing. The free tier has limits on aliases, monthly
  emails and storage; `/plan` in the bot shows the current ones. Reasonable
  use is welcome; bulk, marketing, or shared-domain-reputation-risky use is
  not — see [Acceptable use](./acceptable-use.md).
- Self-serve account wipe (`/delete_me`) and data export (`/export_me`) are
  live — see [Privacy and data requests](./privacy-and-data-requests.md).

## Donations

If hosted is useful to you, donations help cover the operator's
infrastructure costs:

- In the bot: `/donate`
- Direct: <https://buymeacoffee.com/vladkarok>

Donations are **not** a subscription, do not unlock additional limits, and
do not create a contractual relationship.

## Custom Arrangements

For anything that goes beyond the casual free tier — higher volume, a
custom inbound domain, specific availability requirements, a formal
data-processing addendum — reach out personally and we will discuss what
is realistic:

- Telegram: [@yolovlad](https://t.me/yolovlad)
- Email: `vladyslavkarpenko3@gmail.com`

These are handled case-by-case. There is no online checkout and no self-serve
upgrade flow.

## Higher Limits

There are no self-serve paid plans, subscriptions, or automated billing. When
the operator grants higher limits by hand, it is recorded as an operator note
with an optional review date. If self-serve plans are ever introduced in the
future, terms will be published in advance.

## Data And Abuse

Hosted data export, erasure, abuse handling, and shared-domain reputation
controls are described in:

- [Hosted bot overview](./README.md)
- [Acceptable use](./acceptable-use.md)
- [Privacy and data requests](./privacy-and-data-requests.md)
