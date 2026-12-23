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

Every new alias starts with no allow rules. Apart from its first mail, mail from
a sender that no rule allows bounces back to that sender. There are two ways to
add the first rule:

- **Accept the first mail.** A new alias waits 15 minutes for one mail from any
  sender whose domain authenticates it (DKIM or DMARC). The mail is delivered,
  and a button under it allows the sender: the exact address at a public
  provider such as Gmail, the whole domain otherwise. Until you tap that button,
  the sender's next mail is rejected. A button on the message lets it wait 15
  more minutes.
- **Enter a sender** asks who will send to the alias (your own address, Gmail
  forwarding, or a service) and adds the rules for that answer.

A rule matches the address in the email's `From:` line, and the sender's domain
must authenticate the message.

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

The bot tells you in a private message when an alias rejects mail (best-effort):

- **New alias (bounce notice):** up to 3 notices over the alias's lifetime, at
  most once every 24 hours, until it receives its first mail.
- **Working alias (rejected-sender notice):** once an alias has received mail,
  a notice names the rejected sender's domain, at most once per alias and domain
  in 7 days and at most 3 times a day.

Either notice offers a one-tap button that allows the domain when that domain
authenticated the message. When the sender is at a public provider such as Gmail,
or the mail bounced because the alias had no rules at all, the button is **Accept the first mail** instead.
To stop rejected-sender notices across your account
for working aliases, tap **Turn off these notices** or send
`/settings notices off`.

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

- The bot must be a member of the group, and managing aliases in a group
  requires you to be a group creator or admin. Add `@tgemails_Bot` if it is not
  already present.
- Run `/newemail` directly inside the group (or forum topic) to create an alias
  for that chat. Sending `/start` in a group points you back to a DM with the
  bot.
- If Telegram's [bot privacy mode](https://core.telegram.org/bots/features#privacy-mode)
  is active (the default), the bot cannot read plain messages in a group:
  answer its prompts by **replying directly to the prompt message**, or promote
  the bot to group admin.

---

## 3. Alias creation is rejected

**Name already taken** — alias names are globally unique across all users
on the hosted instance. Try a different name.

**Name reserved or looks like a system mailbox / brand** — names such as
`admin`, `support`, `noreply`, `paypal-alerts`, `google-info` are blocked
to prevent impersonation. Pick a personal or project-specific name like
`newsletters`, `shopping`, or `myproject-ci`.

**Plan limit reached** — free accounts have a cap on the number of aliases
(paused aliases also count toward this limit). Use `/plan` to see your limit
and `/listemail` to see how many you have. Delete unused aliases with
`/deleteemail <alias>` to free a slot, or ask support about higher limits (see
[Still stuck?](#still-stuck)).

**Weekly limit reached** — a free account can create 5 aliases in 7 days, and
deleted ones count too. The bot names the day you can create the next one. To
use an alias for another sender, change its allow rules instead of creating a
new one.

---

## 4. Attachments are missing or files are not downloading

**Message is too large.** Every plan has a maximum incoming email size shown in
`/plan` (on the free tier, whole emails over 5 MiB are rejected). Supported
images up to 10 MiB are sent directly as Telegram photos; all other attachments
are stored on the server and delivered as **short-lived download links**.

**Link has expired or was already used.** An attachment download link stops
working 10 minutes after its first download, or when its TTL or your plan
retention ends, whichever comes first. Within those 10 minutes you can download
the file again; repeats do not extend the time, and each one counts toward your
monthly download quota. In a group chat, the first download starts the
10 minutes for everyone. Alias privacy-mode "View in browser" links (enabled per
alias via `/settings <alias>`) work the same way, counted from the first time
the email is opened. After that the link cannot be re-opened — ask the sender to
resend if you still need the file.

**Storage or download quota exhausted.** Check with `/usage`. When storage
quota is full, new incoming mail bounces back to its sender; when monthly
download (egress) quota is full, attachment downloads and privacy views are
blocked until the next calendar month. Stored mail and attachments expire
automatically when their retention period ends (shown in `/plan`), freeing
storage without any action from you. Deleting an alias stops new mail to it,
but what it already stored stays until retention ends. If you need more room,
ask support about higher limits.

---

## 5. Receiving unwanted mail / want to restrict senders

A new alias accepts one mail from any verified sender in its first 15 minutes.
After that only allowed senders get in, and each allow rule **expands** who can
send to the alias. To stop unwanted mail from a previously allowed sender or
domain, inspect your rules and remove the overly broad one:

```
/allow list <alias>
/allow remove <alias> example.com
```

If you only want mail from one specific sender at that domain, replace the
domain rule with an exact address:

```
/allow add <alias> alerts@example.com
```

Only matching senders can deliver. Other mail bounces back to its sender.

**Pause the alias** to temporarily stop all delivery without losing the
address:

```
/pauseemail <alias>
```

**Delete the alias** if you no longer want it at all. Disable any forwarding
pointed at the address before deleting it:

```
/deleteemail <alias>
```

Deleting an alias immediately stops new mail and removes its settings. Already
stored raw files and attachments expire at the end of their retention window.
After a 24-hour cooldown, the alias name becomes available for other users to
register.

---

## Still stuck?

Contact support: [@yolovlad](https://t.me/yolovlad) on Telegram — include
your alias name and a brief description of the issue.

For data requests (export or deletion), use `/export_me` or `/delete_me`
directly in the bot. No need to contact support for these.
