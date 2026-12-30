# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog][kac] and this project
follows [Semantic Versioning][semver] for public releases.

[kac]: https://keepachangelog.com/en/1.1.0/
[semver]: https://semver.org/spec/v2.0.0.html

## Versioning note

Public versioning starts at `v1.0.0`. The project ran on a private
versioning track (`v1.x` through `v2.5.x`) during pre-public iteration;
those tags do not appear in the public repository's history. The
public `v1.0.0` release corresponds to the internal `v2.5.x` codebase
that has been running in production.

## [Unreleased]

## [1.24.0] — 2026-12-31

### Changed

- The bot spaces photo uploads by chat and album size. A burst in one chat
  can wait while the bot sends photos to another.
- After Telegram rate-limits an upload, the bot retries refused or unsent
  photos after at least 5, 10 and 20 minutes, respecting longer waits from
  Telegram. It sends download links for the photos still missing after
  those retries. An upload that timed out gets a link to avoid duplicates.

Migrations `0017` and `0018` add two columns to `delivery_logs` to keep track
of eligible photos and the next retry across restarts. No configuration
changes are required.

## [1.23.0] — 2026-12-30

You can now copy a new address and preview an email in Telegram. No migrations
or configuration changes are required.

### Added

- **Copy address** copies the alias from the creation message or the example.
- **Show example** lets the alias creator preview a sample in the current chat
  or topic. In privacy mode, the bot explains how private alerts work. The
  preview does not test mail delivery, use quota, or change the 15-minute
  window for the first real email.

## [1.22.1] — 2026-12-23

The hosted bot links to its rules. No migrations or configuration changes.

### Changed & Fixed

- **Links to the acceptable use rules:** `/help` of the hosted bot and the message
  about the weekly limit on new aliases now link to them.

## [1.22.0] — 2026-12-23

A new address takes its first mail without a tap. No migrations or configuration
changes.

### Changed & Fixed

- **A new alias waits for its first mail at once:** for 15 minutes it accepts one
  mail from any sender whose domain authenticates it, and offers to allow that
  sender under the mail. The button to wait 15 more minutes stays. Adding an
  allow rule yourself, pausing the alias or moving it to another chat ends the
  wait.
- **An allow rule added on a self-hosted instance ends the wait in the same
  transaction,** so no other mail can get in between.
- **The Gmail answer that hits the rule limit changes nothing:** it used to end
  the wait although no rule was saved.

## [1.21.0] — 2026-12-23

A new address can now take its first mail before you know who will send it, and
free accounts on a hosted instance get a weekly limit on new addresses.

### Upgrade notes

- **One database migration (`0016`)**, additive only: a column on
  `alias_activation`, and a column and a partial index on `delivery_logs`. The previous version keeps working with it.
- **Hosted mode:** a free account can create 5 aliases in 7 days, or as many as
  the free plan's alias limit if you raised that above 5. Aliases created in
  the last 7 days count from the first day. Self-hosted mode has no such limit.
- The `/export_me` JSON has schema version 8 (two new first-mail fields).

### Added

- **Accept the first mail:** a button on a new alias lets one mail in within 15
  minutes from any sender whose domain authenticates it. Under that mail the
  bot offers to allow the sender with one tap: the exact address at a public
  mailbox provider, the domain otherwise.
- **Weekly alias limit** for free accounts in hosted mode. Deleted aliases count
  too, and the bot names the day the next one can be created.
- `email_to_telegram_sender_intent_total` has the choice `first` with the steps
  `picked`, `offered` and `saved`.

### Changed & Fixed

- The messages for a new, a resumed and a still unused alias without allow rules
  start with that button; the question who will send is one tap away.
- **Notices about a bounced or rejected mail** no longer offer to allow the whole
  domain of a public mailbox provider such as Gmail. They offer to accept the
  first mail instead, also when the alias has no allow rules.

## [1.20.1] — 2026-12-23

A small logging fix. No migrations or configuration changes.

### Changed & Fixed

- **Logs:** the bot token in the URL of a failed Telegram request is redacted.

## [1.20.0] — 2026-12-23

Photos held back by a flood limit or an outage now arrive later instead of
being lost, and storage reserved for undelivered attachments is always given
back.

### Upgrade notes

- **One database migration (`0015`)**, additive only: three columns and one
  partial index on `delivery_logs`. The previous version keeps working with it.
- Mail still queued during the upgrade carries no recorded reservation. If it
  is then given up on before its attachments were stored, their bytes stay
  counted towards the owner's storage.

### Added

- **Photos sent later:** when the text of a mail arrived but its photos did
  not (a flood limit, an outage, a restart in between), the retry worker sends
  download links for them as a reply once Telegram allows it, for up to a day
  (#247).
- **Alert on lost photos:** the `lost_mail` health check also fails when three
  or more mails lost photos for good within an hour (#247).

### Changed & Fixed

- **Attachment storage accounting:** the storage reserved for a mail's
  attachments is recorded with the mail and given back whichever way it is
  closed before they were stored, also when its raw email is already gone
  (#247).
- **Raw email storage** is no longer given back twice when two cleanup runs
  overlap (#247).
- **Long lists of photo links** are split over several messages instead of
  being refused by Telegram for their length (#247).

## [1.19.2] — 2026-12-23

More memory headroom and two small delivery and recovery fixes.

### Upgrade notes

- **No database migrations are required.**

### Changed & Fixed

- **App memory limit:** the Compose files now allow the app container 512 MB
  instead of 256 MB. This is a ceiling, not a reservation (#245).
- **Privacy mode retries:** mail that could not be delivered before its view
  link expired (or is about to, within five minutes) is closed and no longer
  counts towards the monthly limit, instead of arriving with a link that does
  not open (#246).
- **Pending mail metadata:** a stored metadata file with unexpected contents is
  logged and skipped, so it no longer keeps the app from starting. The key
  rewrap and encryption backfill commands report how many such files they
  could not read (#246).

## [1.19.1] — 2026-12-23

Maintenance release for message rendering, pending mail, account erasure and
Telegram flood limits. Upgrading is recommended.

### Upgrade notes

- **No database migrations are required.**
- Pending mail stored by an earlier version is still recovered after the
  upgrade.

### Changed & Fixed

- **Message rendering:** the work and memory spent on a message stay in
  proportion to its size, with a shared limit for the text and HTML
  conversions of one message (#244).
- **Message body:** use the plain-text part when the HTML part shows nothing to
  a reader, including one with only invisible characters, and show the alt text
  of images in `/view` (#244).
- **Pending mail:** mail waiting to be queued stays bound to the alias and owner
  it was accepted for, and recovery leaves it alone while its request is still
  running (#244).
- **Account erasure:** `/deleteme` also removes the owner's pending mail,
  including that of deleted aliases and inactive domains, and reports stored
  metadata that could not be checked instead of leaving it out (#244).
- **Telegram flood limits:** a `retry_after` now holds back every later send of
  the same delivery attempt, and the classic-message fallback is refused only
  after an attempt whose outcome is unknown (#244).
- **Attachment streams:** close every opened attachment file when sending fails
  or the client disconnects, and wait for a file to open before serving it
  (#244).
- **Dependencies:** `sanitize-html` 2.18.2 (#242) and `domutils` 4.1.2 (#243).

## [1.19.0] — 2026-12-22

Delivery reliability and recovery hardening, a 10-minute repeat window for
attachment and view links, better operator failure visibility, and cleaner
Telegram group/DM handling.

### Upgrade notes

- **No database migrations are required.**
- **Standalone Docker Compose (`docs/examples/docker-compose.standalone.yml`):**
  documented commands now pass `--env-file .env`, so `PGDATA_VOLUME` in `.env`
  now takes effect. Check `PGDATA_VOLUME` in `.env` before running the updated
  command on an existing standalone install so Compose attaches to your
  existing Postgres volume.

### Changed & Fixed

- **Dead-route auto-pause and owner notice:** automatically pause an alias via
  `routing_version` CAS when a target forum topic is deleted or a fresh probe
  confirms a removed bot / unreachable chat, and send a single localized DM to
  the owner linking back to the alias card (`/listemail`) without redirecting
  mail into General (#237).
- **Telegram rate-limit handling:** respect `retry_after` within a bounded wait
  budget, allow one photo retry on explicit `429` by re-opening the attachment
  stream, and track post-text attachment losses in
  `email_to_telegram_attachments_lost_total` (#237).
- **Safer plaintext cleaning:** strip only trailing `>` quote blocks and their
  attribution line, preserve inline quotes and forwarded messages, require
  strict RFC 3676 `-- ` with at most 10 trailing lines for signatures, append a
  `[… N quoted lines hidden]` note when lines are removed, and align plaintext
  copy across all four locales (#237).
- **Recovery crash and age bounds:** stop retrying pending raw emails after 3
  crashes or once older than `RAW_EMAIL_TTL_HOURS`, recording `recovery_crash`
  and `recovery_expired` loss stages (#237).
- **10-minute link repeat window and hardened `/view`:** keep `/dl` and `/view`
  links reusable for 10 minutes after first open (non-sliding, egress charged
  per served request), disable `HEAD` on `/dl`, refund egress on pre-response
  disconnects, bound HTML size and tag nesting in `/view`, and show the error
  page on parse failure before charging egress (#238).
- **Operator visibility and resilience:** trip inbound health on
  `invalid_signature` at `/inbound/preflight` (cleared by any valid signature),
  write 4 KiB in the disk health probe, add uptime checks for lost mail,
  stalled pending files, and nightly backups, normalize inbound alias lookup to
  lowercase, unwrap Drizzle Postgres error causes (`23505` duplicate handling),
  and warn instead of aborting startup on missing sample attachment files after
  a DB-only restore (#238).
- **Hosted group auth and DM guidance:** ignore passive group chatter and other
  bots' commands in hosted group auth so bystanders do not create accounts or
  consume signup limits; reply with a rate-limited hint and action buttons to
  stray free text in private DMs (#240).
- **Standalone Compose and CI hygiene:** require `POSTGRES_PASSWORD` in
  `docs/examples/docker-compose.standalone.yml`, pass `--env-file .env` in
  standalone docs, and push CI images to GHCR with the workflow `github.token`
  (#239).

## [1.18.1] — 2026-12-22

Security hardening of inbound mail handling. Self-hosters should upgrade.

### Upgrade notes

- **No database migrations are required.**
- If you run Caddy in front of the app, copy the updated log redaction filters
  from `Caddyfile` (or `docs/examples/Caddyfile`) so `/dl/` and `/view/` tokens
  and inbound routing headers are scrubbed from proxy logs.

### Security & Fixed

- Harden sender address and domain comparison across mail parsing,
  authentication, and allow-rule evaluation, and add an overall deadline and
  signature cap on sender checks (#235).
- Bound inbound mail parsing and HTML/table rendering work while preserving
  link targets and full body content in plain-text delivery (#235).
- Limit global HTTP request body size (`64 KiB`), apply request and header
  timeouts, enforce a byte-based upload budget with idle-connection cutoffs on
  `/inbound/raw`, and validate inbound headers after rate limiting (#235).
- Expand the reserved alias list (`administrator`, `mailerdaemon`, `sysadmin`,
  `ssladmin`) (#235).
- Redact `/dl/` and `/view/` link tokens and inbound routing headers from Caddy
  proxy logs (#235).
- Update `semver` from `7.7.4` to `7.8.6` (#232).

## [1.18.0] — 2026-12-13

Stripe self-serve billing is removed in favor of operator-managed and donation
modes, deferred attachment delivery and storage quota accounting are hardened
against crashes and retries, and Telegram group prompts no longer swallow
unrelated messages or lose state to stale button taps.

### Upgrade notes

- **No database migrations are required** — existing Stripe columns and tables
  remain in place for zero-downtime compatibility.
- Hosted instances that still set `BILLING_PROVIDER=stripe` must switch to
  `none` or `donation` before upgrading (startup now rejects `stripe`). Leftover
  `STRIPE_*`, `BILLING_SUCCESS_URL`, and `BILLING_CANCEL_URL` variables are
  ignored.
- Before deploying on a hosted instance that previously ran Stripe, verify no
  users still carry active Stripe links
  (`SELECT count(*) FROM users WHERE stripe_customer_id IS NOT NULL OR stripe_subscription_id IS NOT NULL`)
  and remove the old Stripe webhook endpoint.

### Changed

- CLI `--paid-through YYYY-MM-DD` now resolves to end-of-day UTC
  (`23:59:59.999Z`), matching the admin UI and eliminating day-boundary
  billing-attention drift.
- `/allow remove` now reports when no allow rule matches instead of claiming
  removal (all four locales), and the allow-rules menu deletes rules by primary
  key.
- Slash commands and inline menu callbacks now share unified alias mutations
  (`pause`, `resume`, `label`, `renderMode`) with SQL `status <> 'deleted'`
  guards so concurrent soft-deletes cannot resurrect tombstoned aliases.
- Invalid or unknown storage encryption modes now fail fast everywhere
  (including backfill sidecars) instead of silently falling back to plaintext.

### Fixed

- Deferred attachment preparation, orphan-file cleanup, and storage quota
  release now run atomically across initial delivery, retries, and terminal
  failures without losing attachments or leaking reserved bytes.
- Failed `.eml` deletion after rejection now records a discard-only state so
  recovery never resurrects a rejected email, and `markDeliveryLogProcessing`
  guards status transitions to prevent duplicate sends during retry races.
- Inline add-rule (`aa`) and label-edit (`ale`) prompts register pending state
  only after Telegram accepts the message edit; replacing or closing a group
  menu message clears any hidden prompt on it; stale Cancel taps no longer
  clear prompts on other messages or buttonless `/newemail` retries; and queued
  quick-allow picks (`qr`) are rejected after Cancel.
- Fixed `scripts/render-preview.ts` when invoked without `--mode`, cached
  runtime config at startup, and added a GDPR table-completeness test guard.

### Removed

- Removed the Stripe self-serve billing integration (`BILLING_PROVIDER=stripe`,
  `STRIPE_*` / `BILLING_SUCCESS_URL` / `BILLING_CANCEL_URL`, `/billing/*` HTTP
  routes, `/upgrade`, `/portal`, `--keep-stripe-link`, and the `stripe` npm
  dependency). Existing database columns and tables are retained for
  zero-downtime compatibility; hosted instances use `BILLING_PROVIDER=none` or
  `donation` with operator-managed plans.

## [1.17.0] — 2026-12-08

When an alias that already gets mail rejects a sender, its owner now hears
about it, with a one-tap allow and a switch to turn these notices off. Each
rejection is logged per alias, and bare `/settings` answers again.

### Added

- When an alias that already receives mail rejects a sender, the owner gets
  a private message naming the sender's domain, with a one-tap Allow when
  that domain authenticated the message, the Allow rules button, and Turn
  off these notices. At most one per alias and sender domain in 7 days and 3
  per account a day. On by default; `/settings notices on|off` or the toggle
  in bare `/settings` (in a DM) changes it. The dedupe key is a SHA-256 hash
  of the domain, deleted after 7 days. `/export_me` (schema version 7) adds
  the setting and the notices of the last 7 days. Migration `0014` adds
  `users.rejection_notices_enabled` and the `sender_rejection_notices` table.
  New metrics: `email_to_telegram_rejection_notices_total{result}` and
  `email_to_telegram_rejection_notice_mutes_total{via}`.

### Changed

- Every mail rejected at the raw stage for a known alias now writes one
  `inbound.raw.rejected` log line with the alias id, the owner id and the
  reason (no sender, no subject). A sender rejected on an alias that already works was silent
  before, so a question like "why did this alias stop getting mail" had no
  answer in the logs.
- A double tap that Telegram refuses as "message is not modified" is now
  logged at debug instead of error.

### Fixed

- `/settings` with no alias, and its reply to a wrong command, now answer.
  The usage lines were sent as HTML with an unescaped `<alias-name>`, so
  Telegram refused the whole message and the bot said nothing.

## [1.16.0] — 2026-12-08

A first alias that gets no mail in 48 hours brings one reminder. In a group,
prompts say to answer with a reply, and Move keeps your list of chats private.
An alias with no allowed sender is marked as such.

### Fixed

- The alias list and alias menus no longer show "active" for an alias with no
  allow rule, which rejects all mail: it shows "no sender allowed yet" until a
  sender is allowed.
- Move in a group no longer shows the list of your other chats to the whole
  group. The bot sends the list to your private chat, where your own private
  chat is also offered as a target. If it cannot write to you there, the group
  message says how to open the private chat.
- `/resumeemail` no longer says mail will be delivered again when the alias
  allows no sender. It says the address rejects all mail until a sender is
  allowed and asks who will send to it.
- In a group, the name, allow-rule, label and "who will send to it?"
  prompts now say to send the answer as a reply to the prompt. A bot in
  Telegram's privacy mode (the default) never receives a plain message in a
  group, so a typed answer got no response. Checked on staging.
- The storage-full notice no longer tells users to delete stored mail, which
  they cannot do. It says stored mail and attachments are removed
  automatically when their retention period ends.
- `/usage` no longer calls accepted mail "billable". The service runs on
  donations, so the line and its note now refer to the monthly limit.
- The README no longer says a new address works a few seconds after
  `/newemail`. It says the bot asks who will send to it and adds the allow
  rule, and that the address rejects all mail until it has one.
- The add-rule prompt, its confirmations, the allow rules menu header and the
  `/allow` replies show the full address instead of the local part. The prompt also says that a
  domain rule covers that exact domain only.
- The `/newemail` prompt no longer promises that Auto name picks `inbox`,
  since names on the shared domain can get a suffix.

### Added

- An "Onboarding" row on the app dashboard: alias creations by result, first
  `/start` shown vs tapped, the "who will send to it?" answers and the no-mail
  reminders.
- One reminder per user, 48 hours after their first alias was created, when
  no mail has reached any of their aliases and no bounce notice went out. It
  comes in the user's DM, so only users with a DM open with the bot get
  it, and only while they can still manage the alias. With no allow rule yet
  it asks who will send to the alias; with a rule it asks for a test from an allowed address and says
  which chat the mail will arrive in. It is sent at most once per account,
  only for a first alias up to 7 days old, and only on the hosted service.
  Migration `0013` adds `users.activation_nudged_at`; `/export_me` includes
  it (export schema version 6).
- `email_to_telegram_activation_nudges_total{result,rules}`: reminders sent,
  blocked by the user, or failed, by whether the alias had an allow rule.

## [1.15.0] — 2026-12-08

A new alias asks who will send to it and sets its allow rules, a first
`/start` gets one Create button, and allowing a bounced sender says to ask
for a resend.

### Changed

- `/start` in a DM by a user with no alias and no group to manage is one
  message with one button, 📧 Create my first address, which opens the name
  prompt for the DM. Before, it showed the chat list, then the chat's menu,
  then 📧 New Email. Everyone else still gets the chat list.
- After a new allow rule is added with the one-tap button on a bounce notice,
  or by hand (`/allow`, the add-rule prompt, a quick pick) as the first rule
  since a bounce notice for that alias went out in the last 7 days, with
  nothing delivered, the reply adds that the bounced mail was not kept and
  the sender has to send it again.
- The message after creating an alias asks who will send to it: ✉️ My own
  address, ↪️ Gmail forwarding or 🌐 A service or app. Each asks for one
  value and adds the rules: your address (with a reminder to send a test
  from it), your Gmail address plus google.com for Gmail's forwarding code,
  or the service's domain or address. Before, it explained Gmail forwarding
  to everyone and offered quick picks.
- New add-rule prompts no longer offer a `gmail.com` quick pick. It let
  every Gmail user write to the alias and did not cover forwarded mail.

### Fixed

- `/start`, `/privacy`, `/delete_me` and `/export_me` sent in the chat of an
  open name or allow-rule prompt now end that prompt and remove its buttons,
  as every other command already did.

### Added

- `email_to_telegram_first_run_total{step}`: those welcomes shown and their
  Create button tapped.
- `email_to_telegram_sender_intent_total{choice,step}`: answers to "who will
  send to it?" picked and saved.

## [1.14.0] — 2026-12-08

Postgres 18, and fixes to the bot's name prompts and chat menus.
**Self-hosted installs must move their data before upgrading**:
see "Postgres 18 (v1.14.0)" in the README.

### Changed

- The database runs on Postgres 18 (was 16) in a new external volume,
  `email-to-telegram-pgdata18` (`PGDATA_VOLUME` renames it), mounted at
  `/var/lib/postgresql` as the 18 image expects. Compose no longer creates the
  database volume: a new install runs `docker volume create
email-to-telegram-pgdata18` once. The app image ships the Postgres 18 client
  for the nightly backup and is built on Alpine 3.25.

### Added

- `scripts/pg-major-upgrade.sh` moves the database of a running stack into the
  new volume: it stops the app, copies the roles, the data and the database's
  own grants and settings, compares them and the migration head, marks the
  copy complete and never touches the old volume. `--check` rehearses the move
  without keeping anything.
- The deploy script handles a Postgres major change: moving up, it requires a
  complete copy of this stack with no app run since; moving down (a rollback),
  it requires the older volume. Either way the app must be stopped, and the
  database is recreated before migrating so the migration never runs on the
  other major's data. It also refuses a volume left by a failed copy.
- `email_to_telegram_alias_name_attempts_total{result,attempt}`: alias
  creations from the bot, and whether they came after a turned-down name.

### Fixed

- In a group, ✖ Cancel on the name prompt and ⬅️ Back to the chat list no
  longer turn the bot's message into the list of every chat the tapper
  manages, with their plan and alias count, for the whole group to see. Any
  member could do it, with their own list. Cancel now works only for the
  user who opened the prompt and removes it; the group's own menu has ✖ Close
  instead of Back. The list still opens in the DM.
- In a DM, a name the bot turns down (taken, invalid, too long, reserved,
  cooling down) no longer ends the name prompt: the reply says to send the
  new name, and the next message is tried, for up to three tries, each
  within 5 minutes of the last. Before, the retry was silently ignored. `/newemail <name>` in a
  DM works the same way, and so does an invalid value on the add-rule
  prompt, where a quick pick now ends the prompt. In a group a turned-down
  answer still ends the prompt, so later chat is not taken as a name.
- A prompt is answered only in the chat it was shown in: text or commands the
  user sends in another chat no longer answer or end it.
- Alias names are lowercased, so "Alerts" typed on a phone creates `alerts`
  instead of being refused.
- ⏭ Auto name in a forum topic creates the alias in that topic, not in
  General, and so does a name typed on a prompt opened from a topic's menu.
  `/newemail` sent as a reply in a group without topics no longer stores the
  reply thread as a topic, which made delivery fail.
- `/allow` with an unknown alias name shows the name formatted instead of raw
  HTML tags.
- The alias and allow-rule limit replies, and the quota notices, offer an
  upgrade only where plans are sold self-serve (Stripe). In donation mode and
  with manual billing they name the operator contact instead; manual billing
  no longer points at `/upgrade`, which there says plans are not sold.
- Chat menus no longer show the DM as "🏠 🏠 Name (DM)" or "👤 🏠 Name (DM)":
  DM chat rows are stored without the icon, and the menus drop it from DM
  rows stored before.
- Counts read "1 alias", "3 aliases" instead of "alias(es)": the alias and
  allow-rule list headers, and the `/delete_me` summary in all four
  languages.

## [1.13.7] — 2026-11-27

A fix to monthly-limit accounting for mail that could not be delivered.

### Fixed

- A mail that could not be delivered before its stored copy expired (for
  example, Telegram failing for longer than the retention period) is no
  longer counted against the owner's monthly limit, as when the retry gives
  up on it earlier. Cleanup now leaves a mail a retry is sending at that
  moment to the retry, so the mail is refunded only when it is lost, and
  once.

## [1.13.6] — 2026-11-27

An internal restructuring of mail delivery and admission, with no change
in behaviour, and end-to-end tests that check it.

### Changed

- The delivery, inbound admission, quota and alias code was reorganised so
  that the first delivery and retries share one delivery attempt, and every
  inbound rejection reason is decided by one table. Mail handling, replies
  and limits behave as before.

### Added

- End-to-end scenario tests (`tests/scenarios/`) run the real server
  against a real database with a fake Telegram: attachments and download
  links, the hourly cap, sender rejection, and Telegram failures with
  retries. They pass on this release and on v1.13.5.

## [1.13.5] — 2026-11-21

Fixes for failure paths found in a code review, a sturdier deploy script
and dependency updates.

### Fixed

- **One bad attachment no longer breaks the others.** An attachment whose
  name is longer than 255 characters, or whose name or type contains a NUL
  byte, made the database reject it and silently undo the whole email's
  attachment records: the message arrived with dead download links and the
  storage quota was not given back. Names and types are now cut to fit, and
  each attachment is saved separately, so a failure drops only that one.
- **Temporary files of encrypted attachments are removed.** With
  `STORAGE_ENCRYPTION_MODE=local-v1`, a failed decryption or a download the
  client aborted left the decrypted file in `/tmp` until the container
  restarted.
- **A download link survives a server error.** When the file could not be
  opened, the one-time link stayed used up. It can now be tried again until
  it expires.
- The chat menu no longer asks Telegram about other users' private chats,
  which could never be offered anyway.
- The "Rule removed" notice appears only after the access check; a user
  without rights to the alias sees "Access denied".
- Admin panel: a user id too large for the database gives "Invalid user ID"
  or an empty search result instead of an error page.
- `POST /billing/checkout` and `/billing/portal` answer 401 instead of 500 to
  a request without a body.
- Deploy script: a Ctrl-C during the health wait is no longer lost, the
  availability probe no longer leaves its `curl` or `sleep` behind, and it
  cannot flood the log on bash 5.3.0 to 5.3.9.

### Changed

- The README and the admin code now say that a manually granted plan does
  not expire on its own: after the paid-through date the user is listed
  under Billing Attention and keeps the plan until an operator changes it.
- The README says that the plan's `retentionDays`, not the TTL settings,
  decides how long a user's mail is kept, in self-hosted mode too.

### Security

- `joi` 18.3.2 (through `mailauth` 8.0.6): GHSA-4528-x5fx-h6hg.
  `fast-xml-parser` 5.12.0.

## [1.13.4] — 2026-10-27

Dependency release: fastify 5.12.6 (security) and zod 4 for the
configuration.

### Changed

- `zod` 4 validates the configuration. A bad value now produces the zod 4
  message (`Invalid input: expected string, received undefined` instead of
  `Required`). Integer settings above 2^53 are refused instead of read
  imprecisely, and URL settings lose surrounding spaces.

### Security

- `fastify` 5.12.6: header-name rules in a `propertyNames` schema are now
  matched against the lowercased request headers (GHSA-389g-gv7q-r4x8,
  CVE-2026-107832). The app has no such schema, so it was not exposed.

## [1.13.3] — 2026-10-26

Dependency release with a stricter reading of encoded sender names, plus
operations work: the monitoring watches itself and Docker waits for the
VM's address at boot.

### Added

- **The monitoring is watched too.** `infra/monitor-check/` installs a
  5-minute timer on each VM that reports to healthchecks.io: Prometheus
  targets down, containers running without their published ports, and
  Promtail stopped or dropping log batches. A problem is reported once two
  runs in a row see it. See `docs/operations/monitoring.md`, "Monitoring
  check".

### Fixed

- **Staging logs no longer bounce off Loki every night.** Staging's Promtail
  now tails the json-file logs with the same pipeline as prod instead of
  following the Docker API through a socket proxy (removed). The proxy cut
  the idle stream every 10 minutes and each reconnect resent the app's last
  lines; after the 02:00 UTC backup line Loki rejected them for two hours,
  and the monitor check reported it every night. Nothing was lost (the
  rejected lines were duplicates). Stream labels lose `container_name` and
  `container_id`, as on prod.
- **Docker waits for the VM's address at boot.** The docker role installs a
  `docker.service` drop-in that holds Docker back until the VM has its
  private IPv4 address (at most 3 minutes). Before, a host reboot could start
  containers before the DHCP lease, and their ports on that address stayed
  unbound until the container was recreated; after the staging reboots of
  2026-10-12 and 2026-10-17 the Loki gateway was unreachable and prod logs
  were lost for ten days.

### Security

- `mailparser` 3.12, `mailauth` 8 and `nodemailer` 10.2. mailparser no longer
  turns a From made only of encoded words into an address when the decoded
  text looks like one (`=?UTF-8?B?…?=` decoding to `Support <help@bank.com>`).
  Such a From is now a display name: the privacy alert says
  `Sender: unknown sender` and the From line shows the quoted name, as for any
  other name-only From.
- `sanitize-html` 2.18.1 drops its `deepmerge` dependency (scanners report
  CVE-2026-93753 there; sanitize-html only merged its own configuration).
- `fast-uri` 3.1.9 (through fastify's ajv): four URI parsing and
  normalization advisories, among them GHSA-w74x-v6f9-j3xg and
  GHSA-wjr9-j795-jxcr.

## [1.13.2] — 2026-10-21

Maintenance release: one rare recovery race fixed and dependencies updated.

### Fixed

- The retry worker no longer recovers mail whose original request is still
  running. Recovery skips pending files younger than two minutes, so a
  delivery can no longer lose its raw email to a duplicate recovered copy.

### Security

- `sanitize-html` 2.18.0 (three XSS advisories: `meta` refresh URLs,
  `noscript` in `nonTextTags`, prefixed SVG animation elements). The web
  view's tag allowlist allows none of these, so it was not affected.
- Dev dependency `vite` 8.3.4.

## [1.13.1] — 2026-10-07

Operations release: deploys run one script that migrates first and rolls
back on its own. The bot behaves exactly as in 1.13.0.

### Changed

- **Scripted deploys with automatic rollback.** Every app deploy runs
  `.github/scripts/deploy-app.sh`: it pulls the release, migrates while the
  old version keeps serving, replaces the app, and waits for it to be
  healthy and ready. A release that is not healthy within 90 seconds is
  rolled back to the image that ran before, and the run fails. Each deploy
  log reports how long the app was unreachable. Compose and migration
  output stay in private files on the host.
- New migrations with shapes that can break the running release need a
  `-- compat:` marker, checked in CI (see CONTRIBUTING).

## [1.13.0] — 2026-10-07

Deploys no longer lose what users send the bot while it restarts.

### Changed

- **Messages and button taps sent during a restart are answered after
  it.** The bot used to discard everything Telegram queued while it was
  down. It now handles the queue when it starts, in order, within
  Telegram's 24-hour retention. Text messages older than 10 minutes
  (`STALE_TEXT_UPDATE_MAX_AGE_S`) are skipped and counted; taps,
  membership changes and chat migrations are always handled.
- **Shutdown has one 25-second deadline** and Docker waits 30 seconds
  (`stop_grace_period`). The update in progress and deliveries in flight
  finish first; anything cut at the deadline stays in the delivery log for
  the retry worker. Only one retry run at a time.
- The health check turns healthy only once the bot is polling; the
  healthcheck `start_period` is 60 seconds.
- Migrations run on their own connection with a 5-second lock timeout and
  a 2-minute statement timeout.
- The app runs under Docker's init (`init: true`), so a stop signal during
  startup is no longer ignored.

### Added

- `email_to_telegram_bot_updates_skipped_total{reason}` and a "Stale bot
  updates" panel on the Operations dashboard.

## [1.12.2] — 2026-10-07

Measurement release: the bot behaves exactly as in 1.12.1.

### Added

- **Local rich downgrades by reason.**
  `email_to_telegram_rich_ineligible_total{reason}` counts deliveries sent
  as classic messages because the body hit a rich-message limit (input
  size, text, blocks, table columns, nesting depth) or because the
  delivery header or attachments tipped it over. Counted per acknowledged
  send, not while rich sending is off, not for privacy mode. A new
  Operations panel shows it next to the rich vs classic outcomes, as a
  baseline before any change to how wide tables are rendered.

## [1.12.1] — 2026-10-07

Operations release: production logs, host and database metrics, and safer
deploys. The bot behaves exactly as in 1.12.0.

### Added

- **Production app logs in Loki.** A host agent (`monitoring/agent/`,
  deployed by `deploy-monitoring-agent.yml`) runs Promtail on prod, which
  tails the app container's Docker logs only and pushes them over TLS with
  basic auth to the operator's Loki, kept 7 days. The app's logging gains
  the compose `labels` it filters on and rotates at 10 MB × 3.
- **Host and Postgres metrics** from `node_exporter` and
  `postgres_exporter` on both VMs (TLS and basic auth on the private
  network, a read-only `etg_monitor` role), and the off-site backup's age.
  The Operations dashboard's Host & database and Logs rows now have data.

### Changed

- Host deploys are serialized per VM (queued GitHub jobs, a host lock),
  time-bounded, and staging deploys the image its own run built.
- The hosted privacy page says how long logs are kept and how a formal
  erasure request reaches them.

### Fixed

- Staging Promtail discovered every container and lost whole batches to
  Loki's "at least one label pair is required" error; it now asks Docker
  for the app container only.

## [1.12.0] — 2026-10-07

New aliases explain their own bounces, sender names lose their stray quotes,
and the nightly backup cleans up after itself.

### Added

- **Bounce notice for new aliases.** When mail to an alias that has not
  received anything yet bounces because no allow rule matches the sender,
  the owner gets one private message: which alias, which sender domain,
  and that rules match the address in the email's From line. When that
  domain authenticated the message, the notice has an **Allow
  &lt;domain&gt;** button that adds the rule in one tap (it allows every
  address at the domain and works for 7 days); **📋 Allow Rules** opens the
  rules menu. An alias with no rules gets a notice without a domain. At
  most one notice per alias per 24 hours and three in total, only while
  the alias has no delivery yet and is at most 7 days old (or its owner has
  never had mail accepted). The sender domain is kept with the button for
  7 days, then removed; `/export_me` includes it, `/delete_me` removes it,
  and `/privacy` says so. Migration `0011` adds the `alias_activation`
  table and backfills first deliveries.
- Metrics `email_to_telegram_activation_notices_total{stage,result}` and
  `email_to_telegram_activation_allows_total{result}`, with two panels in
  the Operations dashboard.

### Changed

- **`email_addresses.max_emails_hour` is dropped** (migration `0012`). It
  has not been read since 1.10.0. A rollback to 1.11.0 works as before; a
  rollback to 1.10.0 or older first needs `ALTER TABLE email_addresses ADD
COLUMN max_emails_hour integer NOT NULL DEFAULT 60`.
- CI also runs the real-Postgres test suites (`TEST_DATABASE_URL`).

### Fixed

- The From line showed every sender name in quotes, as in
  `"GitHub" <noreply@github.com>`. Telegram messages and the privacy view
  now show `GitHub <noreply@github.com>`. A name keeps its quotes when it
  contains `<`, `>`, `@`, `,`, `;` or `:`, or a lookalike such as the
  full-width `＠`, so it cannot pass for an address. A name with no address
  keeps them too. A message with an empty From now shows `unknown` instead
  of a blank sender. The stored From and allow rules are unchanged.
- **A display name could pick the domain on the privacy alert's Sender
  line.** The alert took the domain from the first `<…>` in the From text,
  so an encoded display name such as `Support <help@bank.com>` made it say
  `bank.com` for mail from another domain. The Sender line now shows the
  domain of the parsed From address, the one the From line shows. A From
  with no `user@domain` address, such as a bare `bank.com`, shows
  `unknown sender`, as does a malformed address such as
  `a@evil.com@bank.com` or `<a@bank.com;evil.com>`, and a domain with
  zero-width or direction-changing characters. The domain is what the
  From header claims; it does not prove who sent the message. A line break in a name-only From could also
  add a fake line to the alert; the line now goes through the same
  sanitizer as the message header.
- The bounce notice and its replies show the sender domain as code, so
  Telegram does not turn it into a link.
- **`scripts/backup.sh` no longer leaves temp files behind.** A nightly
  `.backup-*.archive-meta` was left on every run, and a run killed by a
  signal could leave a partial plaintext dump and the database credentials
  file in the backups volume. Every exit path, `HUP` included, now removes
  this run's own files (named per run, so a concurrent run's files are
  never touched), and leftovers of killed runs are swept at the start of
  each run.

## [1.11.0] — 2026-10-06

Clearer allow rules for new aliases, a monitoring rework that counts what
matters, and logs that no longer carry message data.

### Added

- **Delivery metrics**: `email_to_telegram_build_info{version}`,
  `email_to_telegram_delivery_latency_seconds{path}` (from receipt to the
  first Telegram message), `email_to_telegram_delivery_backlog{state}` with
  the age of the oldest undelivered mail,
  `email_to_telegram_deliveries_lost_total{stage}` (also counts mail whose
  raw copy expired before delivery), and `users{state="ever_delivered"}`.
- **Grafana**: the Application dashboard becomes **Operations** (is mail
  getting from sender to Telegram, how fast, where is it lost), a new
  **Product** dashboard (30 days, UTC) holds the funnel and daily volumes,
  and every dashboard marks process starts. Hourly and daily panels are real
  buckets, so their totals add up. See `docs/operations/monitoring.md`.

### Changed

- **After `/newemail`** the bot says that a rule matches the address in the
  email's From line, and how to forward from Gmail: allow `google.com` first
  so Gmail's confirmation code arrives. Quick picks are now `google.com`,
  `github.com` and `gmail.com`. The add-rule prompt, the empty rules menu and
  `/help` say the same, in all four languages.
- Preflight mail over the hourly cap is counted as `deferred`, not
  `rejected`, in `email_to_telegram_inbound_preflight_total`.
- Counters for known outcomes start at 0, so dashboards show 0 instead of
  "No data".
- App migration `0010` adds a partial index for the delivery backlog query.
  It applies on startup and is ignored by older images.
- The drizzle schema no longer lists `email_addresses.max_emails_hour`; the
  column stays in the database for one more release so a rollback to 1.10.0
  keeps working.

### Fixed

- **Logs no longer carry message data.** Database errors logged their SQL
  parameters (subject, From, attachment names) and pg row values; they now
  log the SQL text, the error code and object names only. The hosted
  blocklist logs the block's id instead of the blocked address, and the
  bot logs a chat's type instead of its title.
- The hosted support page listed `/allow add <alias> @example.com` and `*`,
  which the bot never accepted, and said rejected mail was dropped silently.

### Security

- Cloudflare Worker dev dependencies: `sharp` 0.35.5 through an npm override
  (librsvg advisory; wrangler still pins 0.35.4).

## [1.10.0] — 2026-10-06

Plan limits move out of the code, the free plan doubles its monthly mail, and
the inbound path stops losing or permanently bouncing mail it should not.

### Added

- **`PLAN_LIMITS`**: a JSON env var that overrides single limits of single
  plans, e.g. `PLAN_LIMITS={"free":{"deliveredEmailsMonth":300}}`. Anything
  not named keeps the code default. Unknown plans or keys and out-of-range
  values stop startup. It takes effect when the container is recreated
  (`docker compose up -d`), not on `docker compose restart`. See
  `.env.example` for keys and bounds.
- `/plan` lists the per-alias hourly cap.

### Changed

- **Free plan: 200 delivered emails a month** (was 100).
- **The per-alias hourly cap is a plan limit**, `aliasEmailsPerHour`
  (default 60 on every plan, so nothing changes by default). Self-hosters:
  the `email_addresses.max_emails_hour` column is no longer read; set
  `PLAN_LIMITS={"free":{"aliasEmailsPerHour":N}}` instead. The column stays
  until a later release.
- **Mail over the hourly cap is deferred, not bounced.** Preflight answers
  429, the Worker turns that into a temporary SMTP failure, and the sending
  server retries once the hour frees a slot. It used to be a permanent 550.
- READMEs and the hosted terms point to `/plan` for current limits instead of
  stating numbers.

### Fixed

- **Mail from a sender the alias does not allow now bounces.** When an alias
  had allow rules and the From matched none of them, the raw upload answered
  202 and dropped the message, so the sender saw success. It now answers 403
  (a 550 bounce), the same as a sender that fails authentication, which also
  stops the response from revealing which domains an alias allows.

## [1.9.0] — 2026-10-06

Every alias now looks the same, and new aliases start with rich rendering.

### Changed

- **One message frame for every alias.** Text-only emails and `plaintext`
  aliases get the same quoted From/To/Subject header, divider and paragraph
  body as HTML mail. `plaintext` still sends the email text literally.
- **`html` is the default render mode** for new aliases. Existing aliases
  keep their setting; switch with `/settings <alias> html|plaintext`.
- `/help` ends with where to report problems: the operator contact and the
  GitHub issues page.

### Removed

- The `markdown` render mode. It had no users; any alias still set to it
  renders as `html`.

## [1.8.0] — 2026-10-06

Rich messages for the mail that actually arrives: links and attachments no
longer force the plain-text layout.

### Added

- **Links in rich messages.** Emails with links, including every Gmail and
  Outlook forward, now keep native tables and headings. Links in the source
  are clickable, bare `https://` and `mailto:` text becomes a link, and
  attachment downloads appear as an "Attachments:" paragraph with the same
  one-time links as before. Verified on staging that Telegram draws no link
  preview for rich messages and never requests a linked URL before a click,
  so one-time attachment links stay unused until you open them.
- **Golden rendering tests** over real, redacted emails (a Veeam Agent
  report and its Gmail forward) and `npm run render:preview -- file.eml` to
  see exactly what Telegram would receive.

### Fixed

- A sender could stall delivery with a URL followed by tens of thousands of
  closing brackets; trimming is now linear.
- Directional-control characters are stripped from attachment filenames so
  an extension cannot be disguised.

## [1.7.0] — 2026-10-06

Rich-message polish and a dependency wave that clears every open
Dependabot alert.

### Changed

- **Tables in rich messages** are drawn with cell borders and compact
  padding, matching the source email instead of a borderless grid.
- **Message header.** From/To/Subject is now a quote block with bold
  labels, separated from the email body by a divider. Header fields are
  capped at 512 characters so a crafted subject cannot overflow the message.
- **Sender authentication.** An aligned DKIM pass now authenticates a From
  domain that publishes no DMARC record; previously a DMARC pass was
  effectively required. A DMARC lookup that fails temporarily still yields
  a temporary failure. With mailauth 7 (RFC 9989 Tree Walk), `adkim=s` is
  enforced and a subdomain with its own DMARC record no longer aligns with
  a parent-domain signature.
- **Node 24.** The Docker image and CI run on Node 24. The supported
  minimum for self-hosters is Node 22.19.
- **Releases.** The release workflow refuses a new tag whose commit does
  not carry the matching `package.json` version. Redeploys of existing tags
  are unaffected.

### Security

- mailauth 4.13 → 7.1 (nodemailer 10.0.14, undici 8.11.2): closes
  GHSA-prgh-xp8r-p3m5, GHSA-g57g-f23g-4646, GHSA-6vj9-mwq6-2f5v,
  GHSA-8vvx-rff5-p5rq and the undici 7.x advisory set.
- fastify 5.12.1 → 5.12.5: GHSA-p68q-wchp-6fh7 (authentication bypass via
  malformed URLs), GHSA-667r-xxjv-c9mm, GHSA-hwr6-493r-vm6h,
  GHSA-9q9j-q6p8-xq58, GHSA-4mh8-r7rc-xpvc.
- fast-uri, fast-copy, brace-expansion and wrangler bumps for the remaining
  alerts.

## [1.6.3] — 2026-09-22

Healthchecks.io fail signal on sustained probe failures; clearer quota
notices and plan commands in donation mode.

## [1.6.2] — 2026-09-12

Uptime alert debounce and log redaction; dependency advisories in the
Cloudflare Worker closed.

## [1.6.1] — 2026-08-15

Telegram rich email rendering: structured HTML emails are delivered as
rich messages with headings, lists and native tables, with a classic text
fallback.

## [1.6.0] — 2026-07-21

Alias chat mobility: aliases are no longer tied for life to the chat they
were created in.

### Added

- **Move an alias to another chat.** From the alias menu, tap
  **📦 Move to another chat** and pick any group, channel, or your own
  private chat with the bot that you administer. The alias address never
  changes — only where its mail arrives. Permissions on both the source and
  the destination are re-checked at the moment you confirm.
- **Forum topics.** Deliver an alias into a specific forum topic: open that
  topic, run `/listemail` there, and tap **📌 Deliver in this topic**. A
  **📤 Deliver in General** button sends it back to the General topic at any
  time.
- **Orphan recovery.** If the bot is removed from a group, that group's
  aliases no longer disappear from every menu. Their creator can now move or
  delete them from a private chat with the bot, freeing the alias name for
  reuse.
- **Close button** on the chat, alias-list, and alias-detail menus, so a
  menu can be dismissed instead of lingering in the conversation.
- A durable, append-only audit record of every move and migration, wired
  into the existing data-export and account-deletion flows.

### Changed

- Each delivery attempt now resolves its destination with a single fresh
  read, so an email's text and its attachments always arrive together in
  the same chat, even if the alias is moved mid-delivery.

### Fixed

- **Group → supergroup upgrades are now invisible.** When Telegram upgrades
  a group to a supergroup (which changes the chat's internal id), aliases
  follow the chat automatically and mail keeps arriving. Previously such
  upgrades silently broke delivery.
- An alias whose chat has become permanently unreachable can no longer get
  stuck in a state where it cannot be managed or removed.

### Notes

- New database migration `0009` adds the move-audit table and an
  alias routing-version column. It applies automatically on startup and is
  inert on the previous release, so rollback is a normal image rollback.

## [1.5.0] — 2026-07-15

### Added

- A weekly reminder while the monthly email quota remains exhausted,
  suppressed in the week of the initial quota notice.
- A hosted-mode warning once per month when accepted mail reaches
  80–99% of the monthly email quota.

### Changed

- Donation-mode `/upgrade` explains how to contact the operator for
  higher limits and presents `/donate` as an optional gift. Other billing
  providers without self-service use operator-managed wording.

### Fixed

- `/usage` now counts rejection events caused by monthly email limits,
  storage limits, or inactive subscriptions across all inbound paths.
- French and Italian Telegram language preferences are saved correctly;
  missing preferences are repaired on the next bot interaction.
- Ukrainian count messages use the correct plural forms.
- Quota counters and notices use the same usage month when processing
  crosses a UTC month boundary.

## [1.4.3] — 2026-07-07

The operator dashboard uses a two-column grid that collapses on narrow
screens, with table overflow fixed and dates and usernames kept on one line.

## [1.4.2] — 2026-07-07

The operator console gains a dark palette, branded navigation, table row
hover states, aligned details, focus rings, and clearer status messages.

## [1.4.1] — 2026-07-07

Quota notices point to `/upgrade`, which offers Stripe checkout or operator
contact depending on the billing mode.

## [1.4.0] — 2026-07-07

### Added

- A localized private Telegram notice to the alias owner when mail is
  rejected for monthly email limits, storage limits, or an inactive
  subscription, sent once per reason per month.

### Fixed

- Permanently failed deliveries refund the monthly email quota charged
  when the email was accepted, including across UTC month boundaries.

### Removed

- Unenforced user and chat limits from plan definitions and the chat
  limit displayed by `/plan`.
- The misleading **Users (allowed)** dashboard panel. The metric remains
  available for self-hosted operators.

## [1.3.0] — 2026-07-06

### Added

- Activation metrics for users with an undeleted alias and users whose
  mail was accepted into processing during the current month.
- Grafana panels for inbound acceptance and rejection reasons, deferred
  and permanently failed deliveries, activation, daily delivery volume,
  growth trends, alias status, and staging error logs.

### Changed

- Both Grafana dashboards default to production. Hourly panels use event
  increases, route latency excludes probes, and idle delivery success
  rates show gaps instead of zero.
- Prometheus retention increases from 15 to 90 days for monthly trends.

## [1.2.1] — 2026-06-20

Inbound uptime checks alert the operator when Worker signature or replay
failures occur with no accepted mail in the last hour. Idle mailboxes and
normal per-message rejections do not trigger the alert.

## [1.2.0] — 2026-06-10

### Changed

- Transient Telegram failures retry until the raw email expires instead
  of exhausting three attempts. The default outage tolerance is 24 hours;
  retries pause while Telegram is unreachable.
- Deleted alias names are immediately reusable by their previous owner;
  other users must wait 24 hours. Deleted alias records are purged after
  seven days once no delivery logs reference them.
- `/usage` includes permanently failed deliveries in its failure count.

### Fixed

- Alias addresses are unique across users, including legacy aliases
  without a domain assignment.
- Choosing an alias name already in use returns a clear reply instead of
  silently failing or changing the requested name.
- Old delivery logs without raw email are purged correctly instead of
  failing every cleanup cycle with a database syntax error.

### Security

- Raw inbound uploads require v2 Worker signatures; deploy the updated
  Cloudflare Worker before upgrading the application.
- Attachment links use hashed-token lookup only. The legacy token column
  is removed, so older application images cannot be used after migration.

## [1.1.0] — 2026-05-26

### Added

- A GitHub Pages landing page for hosted policies and operations docs.
- A README demo showing the email-to-Telegram workflow.

### Changed

- `/help` shows billing commands only when self-service Stripe billing
  is enabled. The Telegram command menu omits commands requiring arguments
  and keeps a shorter list of common commands.
- Hosted pricing describes the free, donation-supported beta and
  operator-arranged higher limits instead of unavailable paid plans.
- Hosted policies highlight `/export_me`, `/delete_me`, and
  `/deleteemail` for self-service data access and deletion, and provide
  the abuse-reporting contact.

### Fixed

- The Cloudflare Worker logs a missing SPF pass instead of rejecting
  mail solely because its headers do not show one.

### Security

- Allow rules require a DKIM/DMARC-aligned message From address; claimed
  and SMTP envelope senders no longer authorize delivery. The
  `/allow add-claimed` command is removed.
- Worker v2 signatures cover routing headers as well as the message
  body, and replayed inbound signatures are rejected.
- New attachment links store hashed tokens. Downloads are served as
  binary attachments and claim the link and reserve quota before opening
  stored files.
- Public onboarding and data-request commands are rate-limited to five
  requests per minute per user.
- Secrets must be at least 32 characters and reject common weak prefixes.
  Encrypted-storage backups require encrypted database archives unless
  plaintext backups are explicitly enabled; production Stripe billing
  rejects test keys.
- Runtime dependency updates fix SQL injection, request-validation
  bypasses, path traversal, HTML sanitization bypasses, and related
  advisories. Vitest is upgraded to address development dependency alerts.

## [1.0.0] — Initial public release

Planned scope for the first public-tagged release:

### Features

- Cloudflare Email Routing inbound layer.
- Cloudflare Worker preflight that validates aliases and streams raw
  MIME to the VPS.
- VPS application that parses mail, stores raw `.eml` files and
  attachments, and delivers to Telegram chats, groups, or forum topics.
- Telegram bot for alias management:
  `/start`, `/newemail`, `/listemail`, `/deleteemail`, `/pauseemail`,
  `/resumeemail`, `/settings`, `/allow add|remove|list`, `/language`,
  `/help`.
- Per-alias allow rules (`email` or `domain` precision).
- Per-alias hourly delivery cap.
- Privacy mode with browser reveal link.
- Attachments with expiring download links.
- Optional local storage encryption for raw email and attachments.
- Health checks, backups, structured Pino logs, deduplication.
- Self-hosted Prometheus + Grafana + Loki monitoring stack
  (`monitoring/`) with bearer-token-authenticated `/metrics`.
- i18n foundation: English and Ukrainian bot messages, `/language`
  selection.
- Hosted-mode flag with planned managed billing (to be implemented).

### Documentation

- Full first-deployment guide in `README.md` (Cloudflare zone, DNS,
  Worker, VPS, Telegram bot, Docker Compose).
- Standalone first-deploy example under `docs/examples/`.
- Operations runbook for the monitoring stack under `docs/operations/`.
- Hosted-service draft policies (acceptable use, pricing direction,
  privacy and data requests) under `docs/hosted/`.

[Unreleased]: https://github.com/Vladkarok/email-to-telegram/compare/v1.24.0...HEAD
[1.24.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.23.0...v1.24.0
[1.23.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.22.1...v1.23.0
[1.22.1]: https://github.com/Vladkarok/email-to-telegram/compare/v1.22.0...v1.22.1
[1.22.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.21.0...v1.22.0
[1.21.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.20.1...v1.21.0
[1.20.1]: https://github.com/Vladkarok/email-to-telegram/compare/v1.20.0...v1.20.1
[1.20.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.19.2...v1.20.0
[1.19.2]: https://github.com/Vladkarok/email-to-telegram/compare/v1.19.1...v1.19.2
[1.19.1]: https://github.com/Vladkarok/email-to-telegram/compare/v1.19.0...v1.19.1
[1.19.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.18.1...v1.19.0
[1.18.1]: https://github.com/Vladkarok/email-to-telegram/compare/v1.18.0...v1.18.1
[1.18.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.17.0...v1.18.0
[1.17.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.16.0...v1.17.0
[1.16.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.15.0...v1.16.0
[1.15.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.14.0...v1.15.0
[1.14.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.13.7...v1.14.0
[1.13.7]: https://github.com/Vladkarok/email-to-telegram/compare/v1.13.6...v1.13.7
[1.13.6]: https://github.com/Vladkarok/email-to-telegram/compare/v1.13.5...v1.13.6
[1.13.5]: https://github.com/Vladkarok/email-to-telegram/compare/v1.13.4...v1.13.5
[1.13.4]: https://github.com/Vladkarok/email-to-telegram/compare/v1.13.3...v1.13.4
[1.13.3]: https://github.com/Vladkarok/email-to-telegram/compare/v1.13.2...v1.13.3
[1.13.2]: https://github.com/Vladkarok/email-to-telegram/compare/v1.13.1...v1.13.2
[1.13.1]: https://github.com/Vladkarok/email-to-telegram/compare/v1.13.0...v1.13.1
[1.13.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.12.2...v1.13.0
[1.12.2]: https://github.com/Vladkarok/email-to-telegram/compare/v1.12.1...v1.12.2
[1.12.1]: https://github.com/Vladkarok/email-to-telegram/compare/v1.12.0...v1.12.1
[1.12.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.11.0...v1.12.0
[1.11.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.10.0...v1.11.0
[1.10.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.9.0...v1.10.0
[1.9.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.6.3...v1.7.0
[1.6.3]: https://github.com/Vladkarok/email-to-telegram/compare/v1.6.2...v1.6.3
[1.6.2]: https://github.com/Vladkarok/email-to-telegram/compare/v1.6.1...v1.6.2
[1.6.1]: https://github.com/Vladkarok/email-to-telegram/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.4.3...v1.5.0
[1.4.3]: https://github.com/Vladkarok/email-to-telegram/compare/v1.4.2...v1.4.3
[1.4.2]: https://github.com/Vladkarok/email-to-telegram/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/Vladkarok/email-to-telegram/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/Vladkarok/email-to-telegram/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/Vladkarok/email-to-telegram/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Vladkarok/email-to-telegram/releases/tag/v1.0.0
