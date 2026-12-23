---
title: Privacy and data requests
description: >-
  What the hosted email-to-telegram bot stores, where, for how long, who
  receives it, and how to export or erase your data.
---

# Hosted Privacy And Data Requests

What the hosted `email-to-telegram` service stores, where it runs, and how to
export or erase your data. Written by the operator; not legal advice or a
formal DPA.

> **Status:** The hosted service is free and supported by donations, with no
> automated billing or self-serve checkout (see
> [Pricing and terms](./pricing-and-terms.md)).

## Who Runs This Service

Hosted `email-to-telegram` is operated as an independent personal service by an
individual operator (not a company). The operator is a Ukrainian citizen
currently resident in Italy. The service is offered on a best-effort basis and
is not a commercial product.

Because the operator is resident in the EU, EU data protection law (GDPR)
applies. See **International Data Transfers** below for how the EU→Ukraine
hosting situation is handled.

## What The Hosted Service Processes

Hosted `email-to-telegram` receives inbound email for aliases you create and
delivers accepted messages to Telegram.

Depending on your settings and message content, the hosted service may process:

- Telegram user IDs, usernames, language codes, chat IDs, chat titles, and
  forum topic IDs needed for delivery
- alias local parts, hosted recipient domains, and allow-rule settings
- email metadata such as sender, recipient, subject, received time, message
  size, delivery status, and attachment metadata
- raw email files while retention settings require them
- attachments and attachment download links while retention settings require
  them
- privacy-view links, and when a view or download link was first used (it stops
  working 10 minutes later)
- for a new alias whose mail bounced because no allow rule matched: the
  sender domain of the bounced message, kept up to 7 days to offer the
  one-tap allow in the bounce notice, plus when notices were sent and when the
  alias first delivered mail (no sender addresses, subjects or bodies)
- when an alias waits for its first mail (from its creation, or when you tap
  "Accept the first mail"): until when it waits, which mail came in and when, and
  its sender (the domain, or the exact address at a public provider), kept up to
  7 days to offer the one-tap allow; like allow rules, it is stored unencrypted
  even when the host encrypts mail metadata
- when the one reminder was sent that no mail has reached your first alias
  yet (sent at most once per account, 48 hours after that alias was created)
- for an alias that already receives mail and rejected a sender: a SHA-256
  hash of the rejected sender's domain, the alias and when the notice went
  out, kept 7 days to send at most one notice per alias and domain and at most
  3 a day; when that domain authenticated the message and a one-tap Allow
  button is offered, the authenticated domain is also stored in the activation
  record for up to 7 days until tapped or expired
- whether you turned these notices off (`/settings notices on|off`)
- operator notes and optional review dates when higher limits are granted
  manually
- operational logs, abuse blocks, alias-creation rate-limit records, and usage
  counters

## Retention

Plan retention controls how long raw email and attachment data are kept for
hosted delivery, retry, privacy-view, and download workflows. Your effective
retention period is shown by `/plan` in the bot (currently 7 days on the free
tier).

The sender domain stored for a bounce notice is deleted at most 7 days after
the bounce (plus one 15-minute cleanup run), whether or not the notice was
delivered and whatever happened to the alias since. The same holds for the
hashed sender domain of a notice about a rejected sender and for the sender kept
to offer the one-tap allow under a first mail.

Operational logs, abuse records, and encrypted backups expire on separate
schedules:

- **Off-site database dumps (Cloudflare R2):** encrypted before upload; kept
  for 7 daily, 4 weekly, and 6 monthly snapshots (so deleted account metadata
  can remain inside encrypted historical dumps for up to ~6 months until those
  snapshots roll off).
- **Off-site VM copy (Backblaze B2):** encrypted before upload; keeps only the
  latest weekly whole-VM snapshot (overwritten each week).
- **Failed-deploy logs:** if a release deploy fails, the last 200 lines of
  container logs are saved on the host under `deploy-logs/` for debugging.

## Telegram Delivery

When an email is delivered to Telegram, Telegram receives the message content
needed for that delivery. If privacy mode is enabled, Telegram receives a
minimal alert and a browser view link instead of the full email body.

Telegram is a separate service with its own terms and privacy practices.

## Sub-processors

The following third parties receive data from hosted `email-to-telegram` in
the course of delivering the service:

- **Cloudflare, Inc.** — receives inbound email at your alias addresses via
  Cloudflare Email Routing, then forwards each message to the hosted backend
  via a Cloudflare Worker. Cloudflare also provides DNS and TLS termination
  for the hosted domain. Cloudflare may temporarily process message
  envelopes and bodies as part of routing.
  Cloudflare R2 also stores the nightly off-site copies of the database
  backup, encrypted on the hosted backend before upload with keys that are
  not stored with them.
- **Backblaze, Inc.** — Backblaze B2 stores weekly encrypted copies of the
  hosted backend's virtual machine images for disaster recovery. The images
  are encrypted before upload with a key that is not stored with them;
  Backblaze cannot read them.
- **Telegram FZ-LLC** — receives delivered message content (or, in privacy
  mode, minimal delivery notifications) for the Telegram chats you configure.
- **Healthchecks.io** — receives uptime ping signals (no message content, no
  user PII) from the hosted backend at a fixed interval.

There are no third-party error tracking, analytics, advertising, or session
recording sub-processors. Application logs and metrics are stored on
operator-controlled infrastructure (see **Data Location**) and are not
shared with external observability vendors.

## Data Location

Application processing, the Postgres database, raw email storage,
operational logs, and metrics are all hosted on operator-controlled hardware
located in Ukraine. There is no third-party cloud database. Encrypted
backup copies are stored off site with Cloudflare R2 and Backblaze B2, as
listed above.

Cloudflare's edge presence and Telegram's delivery infrastructure are
globally distributed and operated by those vendors under their own terms.

## International Data Transfers

The operator is resident in the EU (Italy) and acts as the data controller.
The hosting infrastructure is located in Ukraine. The European Commission
has not issued a formal adequacy decision for Ukraine under GDPR Article 45.

Using the hosted bot requires transferring your account data and inbound email
to that operator-controlled server in Ukraine so the bot can deliver your mail.
`/start` points to this policy, and there is no separate opt-in checkbox before
`/newemail`. Do not use the hosted instance if you do not want your mail
transferred to Ukraine — the project is MIT-licensed and can be self-hosted on
your own server. You can stop at any time and erase your account with
`/delete_me` in a DM (see **Erasure** below).

Cloudflare and Telegram transfers are governed by those vendors' published
data protection terms (Cloudflare DPA and Telegram terms of service); the
operator does not control where Cloudflare or Telegram route or store data.

## Logging

The hosted backend writes structured application logs on the
operator-controlled hardware in Ukraine. They contain identifiers and error
context: Telegram user and chat IDs, client IP addresses from HTTP view and
download requests, alias names, delivery and error codes. They do not contain
message content. The legal basis is the operator's legitimate interest in
security and operations.

Logs are kept in two places, both on that hardware:

- The operator's log store (Loki), on the same hardware, collects the
  application logs. Its retention is set to 7 days; older entries are deleted
  in the background after that.
- The container log files on the server rotate by size (three files of
  10 MB each) and are removed when the application container is recreated,
  which happens on every release deploy. They have no age limit: on a quiet
  service they can hold lines older than 7 days until the next rotation or
  recreate.

`/delete_me` does not remove identifiers from logs one by one. They expire
with the log store's retention and, in the local files, with rotation or the
next recreate. A formal erasure request that cannot wait is handled by the
operator in both places: the matching entries are deleted from the log store,
and the application container is recreated on its current version, which
removes its old log files. Redeploying an unchanged version does not recreate
the container, so the operator forces the recreate and checks that the old
container and its log files are gone. The log store does not write searches
or delete requests into its own log. It keeps the delete request itself,
which names the identifier, in its records on the same hardware as the record
that the erasure was carried out.

Logs are not shipped to any third-party log aggregation, error tracking, or
analytics service. Internal log aggregation (Prometheus / Grafana / Loki)
runs on the same operator-controlled infrastructure.

## Donations And Higher Limits

The hosted service has no automated billing or online checkout. Optional
donations are handled externally (for example, via Buy Me a Coffee). When the
operator grants higher limits manually, only a short reference note and
optional review date are stored on your account.

Do not send payment card details to hosted `email-to-telegram` support.

## Data Export

Run `/export_me` in a DM with the bot to receive a JSON export built from your
live data (60-second cooldown per user). The export includes:

- account metadata, chats, aliases, allow rules, alias move history, and custom
  domains
- per-row delivery metadata, delivery attempts, and attachment manifests (when
  local encryption is enabled on the host, `envelopeFrom`, `headerFrom`, and
  `subject` are stored redacted as `null`)
- usage counters, storage usage, and operator limit notes
- bounce-notice and first-mail state per alias (one-tap token redacted), 48-hour reminder
  timestamp, rejected-sender notice toggle (`user.rejectionNoticesEnabled`),
  and rejected-sender notice timestamps from the last 7 days (without domain
  hashes)

Raw email bodies and attachment bytes are intentionally excluded from the
self-serve export — they can exceed Telegram's 50 MiB bot upload limit. Email
the operator if you need raw bytes.

Email fallback at `vladyslavkarpenko3@gmail.com` is used for cases the bot
cannot handle directly: requests for raw email bodies or attachment files,
exports too large to deliver via Telegram, requests from a Telegram account
you no longer control, or formal GDPR data-access requests.

Target handling time for the email fallback:

- acknowledge the request within 7 calendar days
- complete the export within 14 calendar days when identity and ownership are
  clear

## Erasure

Hosted account owners can self-serve deletion of hosted account records,
aliases, allow rules, bounce-notice state and rejected-sender notices, custom
domains, delivery logs, and
stored raw email and attachment files by running `/delete_me` in a DM with the
bot. The bot shows
a preview of what will be wiped and asks for inline confirmation. On confirm,
deletion happens immediately.

Self-serve deletion is paused if an account still carries legacy external
billing records that require operator review. In that case, message the
operator to clear those records before erasing the account.

Email fallback at `vladyslavkarpenko3@gmail.com` is used for cases the bot
cannot handle directly: requests from a Telegram account you no longer
control, partial-file-delete failures the bot surfaces, formal GDPR erasure
requests, and any case where ownership requires manual verification.

Some records are not removed immediately by `/delete_me`:

- alias-creation rate-limit counters (`hosted_onboarding_attempts`) currently
  keep the Telegram user ID bucket key for abuse prevention;
- identifiers in application logs expire on the schedules under **Logging**;
- encrypted historical backups expire on the schedules under **Retention**;
- records required for security, fraud prevention, legal compliance, or abuse
  investigation may be retained as needed.

Target handling time for the email fallback:

- acknowledge the request within 7 calendar days
- complete erasure within 30 calendar days unless retention is legally
  required

## Ownership Verification

Before exporting or deleting workspace data, we may require proof that the
requester controls the Telegram account associated with the hosted workspace.

If ownership is unclear, export or deletion will not proceed until ownership is
verified.

## Privacy And Abuse Contact

For privacy, data access, or erasure requests, contact
`vladyslavkarpenko3@gmail.com`.

For abuse, phishing, malware, or shared-domain reputation issues, contact
`vladyslavkarpenko3@gmail.com` (same address; mark the subject line
`ABUSE:` to help triage).

For security vulnerabilities in the software, see the
[Security Policy](https://github.com/Vladkarok/email-to-telegram/blob/main/SECURITY.md).
