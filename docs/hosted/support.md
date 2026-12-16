---
title: Support
description: >-
  Common problems with the hosted email-to-telegram bot and how to fix them:
  missing mail, allow rules, alias creation, attachments, unwanted senders.
---

# Support — Common Issues

Five things that commonly go wrong, and how to fix them.

---

## 1. Emails are not arriving

**Most likely cause: no allow rule matches the sender.**

Every new alias starts with no allow rules. Mail from a sender that no rule
allows bounces back to that sender. Right after creation the bot asks who
will send to the alias (your own address, Gmail forwarding, or a service)
and adds the rules for that answer. A rule matches the address in the
email's `From:` line, and the sender's domain must authenticate the message
(DKIM or DMARC).

```
/allow add <alias> noreply@github.com   ← one address
/allow add <alias> github.com           ← every address at that domain
```

A domain rule covers that exact domain only: `github.com` does not cover
`mail.github.com`.

Check what rules are active:

```
/allow list <alias>
```

The bot tells you in a private message when an alias rejects mail. For a new
alias that has not received mail yet, that is the bounce notice. Once an
alias receives mail, a notice names the rejected sender's domain, at most once per alias
and domain in 7 days and at most 3 times a day. Either notice offers a
one-tap button that allows the domain when that domain authenticated the
message. To stop notices about an alias that already receives mail, tap
**Turn off these notices** or send `/settings notices off`.

**Forwarding from Gmail.** Gmail's automatic forwarding keeps the original
sender in the `From:` line, so a `gmail.com` rule does not cover forwarded
mail, and it lets every Gmail user write to the alias. To receive mail you
write from your own Gmail, allow that one address. To set up forwarding:

1. `/allow add <alias> google.com`. Gmail sends its forwarding confirmation
   code from `forwarding-noreply@google.com`.
2. In Gmail, open Settings → Forwarding and POP/IMAP, add the alias address,
   and enter the code that arrives in Telegram.
3. Add a rule for each sender whose mail you forward, or forward only those
   senders with a Gmail filter.

**Other causes to check:**

- Alias is paused — use `/resumeemail <alias>` to re-enable it.
- You are sending to the wrong address. The alias address is
  `<alias>@<hosted-domain>`, not your personal email. Confirm with
  `/listemail`.
- Monthly quota is exhausted. Check with `/usage` — once the limit
  resets at the start of the next calendar month, delivery resumes.
- Storage quota is full. New mail bounces back to its sender until space
  frees up; see [section 4](#4-attachments-are-missing-or-files-are-not-downloading).
- The message failed sender authentication (DKIM/DMARC). Allow rules only
  match mail that the sender's domain authenticates. Rare, but possible with
  some automated senders.

---

## 2. The bot is not responding

**In a private chat with the bot:**

- Send `/start`. If there is no reply at all, the bot may be temporarily
  unavailable — try again in a few minutes.
- If you previously blocked the bot in Telegram, unblock it first
  (Telegram → bot profile → Unblock).

**In a group chat:**

- The bot must be a member of the group. Add it with
  `@tgemails_Bot` if it is not already present.
- If the bot is present but not responding to commands, it may be in
  [privacy mode](https://core.telegram.org/bots/features#privacy-mode).
  Either promote it to admin, or send `/start` directly in the group to
  trigger the menu.

---

## 3. Alias creation is rejected

**Name already taken** — alias names are globally unique across all users
on the hosted instance. Try a different name.

**Name reserved or looks like a system mailbox / brand** — names such as
`admin`, `support`, `noreply`, `paypal-alerts`, `google-info` are blocked
to prevent impersonation. Pick a personal or project-specific name like
`newsletters`, `shopping`, or `myproject-ci`.

**Plan limit reached** — free accounts have a cap on the number of active
aliases. Use `/plan` to see your limit and `/listemail` to see how many you
have. Delete unused aliases with `/deleteemail <alias>` to free a slot, or
ask support about higher limits (see [Still stuck?](#still-stuck)).

---

## 4. Attachments are missing or files are not downloading

**Message or file is too large.** Every plan has a maximum incoming email
size shown in `/plan` (messages above that limit, including the 5 MiB default
on the free tier, are rejected). On higher limits, Telegram itself caps
bot-sent files at 50 MB; attachments that exceed Telegram's upload cap are
still stored for your retention period and delivered via expiring download
links.

**Storage quota exhausted.** Once your storage quota is full, new incoming
mail bounces back to its sender. Check with `/usage`. Stored mail and
attachments expire automatically when their retention period ends (shown in
`/plan`), and that frees space without any action from you. Deleting an
alias stops new mail to it, but what it already stored still stays until
retention ends. If you need more room, ask support about higher limits.

**Link has expired.** Attachment download links expire when the retention
period shown in `/plan` ends, and privacy-mode "View in browser" links are
single-use. Once a link has expired or been consumed, it cannot be re-opened;
ask the sender to resend the message if you still need the file.

---

## 5. Receiving unwanted mail / want to restrict senders

**Add an allow rule** to restrict an alias to only the senders you trust:

```
/allow add <alias> noreply@github.com
/allow add <alias> stripe.com
```

Only matching senders can deliver. Other mail bounces back to its sender.

**Pause the alias** to temporarily stop all delivery without losing the
address:

```
/pauseemail <alias>
```

**Delete the alias** if you no longer want it at all. This is permanent:

```
/deleteemail <alias>
```

A deleted alias can be re-created later (if the name is available), but
its mail history and settings are gone.

---

## Still stuck?

Contact support: [@yolovlad](https://t.me/yolovlad) on Telegram — include
your alias name and a brief description of the issue.

For data requests (export or deletion), use `/export_me` or `/delete_me`
directly in the bot. No need to contact support for these.
