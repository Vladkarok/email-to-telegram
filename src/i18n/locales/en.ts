export const en = {
  localeName: "English",
  language: {
    choose: "<b>Language</b>\n\nChoose the language I should use for bot messages.",
    current: (name: string) => `Current language: <b>${name}</b>`,
    saved: (name: string) => `Language set to ${name}.`,
    unavailable:
      "Language selection is temporarily unavailable while the database migration is pending.",
    buttonEnglish: "English",
    buttonUkrainian: "Українська",
    buttonFrench: "Français",
    buttonItalian: "Italiano",
    closeButton: "✖ Close",
    invalidLanguage: "Invalid language.",
  },
  common: {
    groupReplyHint: "Send your answer as a reply to this message.",
    accessDenied: "⛔ Access denied.",
    tooManyRequests: "⚠️ Too many requests. Please slow down.",
    hostedAccountInactive: "⛔ Your hosted account is not ready for alias creation right now.",
    aliasCreationUnavailable:
      "❌ Alias creation is not available right now. Please try again later.",
    noHostedAccount: "❌ No hosted account found. Use /start to set one up.",
    aliasNotFound: "❌ Alias not found.",
    aliasNotFoundShort: "Alias not found.",
    chatNotFoundShort: "Chat not found.",
    ruleNotFoundShort: "Rule not found.",
    closeButton: "✖ Close",
    acceptableUse: (url: string) => `<a href="${url}">Acceptable use rules</a>`,
    languageHint: "🌐 Also available in Українська, Français, Italiano — use /language to switch.",
  },
  start: {
    openDmButton: "💬 Open DM",
    privateChatRedirect: "Manage email aliases in our private chat 👇",
    dmTitle: (name: string) => `${name} (DM)`,
    privacyDisclaimer:
      "ℹ️ By using this bot you agree to our data handling. Use /privacy to view the policy, /delete_me to remove your data at any time.",
    firstRunWelcome:
      "Welcome! I make email addresses for you. Mail sent to them arrives in this chat.\n\nTo use me in a group, add me there and send /newemail.",
    createFirstButton: "📧 Create my first address",
  },
  chatMenu: {
    welcomePrefix: "👋 Welcome! All email aliases are managed here.\n\n",
    noChats:
      "No chats registered yet.\n\nAdd me to a group to manage email aliases for it, or use me here in DM.",
    noChatsEdit: "No chats registered yet.\n\nAdd me to a group to manage email aliases for it.",
    selectChat: "Select a chat to manage:",
    planFooter: (planName: string, used: number, limit: number) =>
      `Plan: ${planName} | ${used}/${limit} aliases used`,
    newEmailButton: "📧 New Email",
    listEmailsButton: "📋 List Emails",
    backButton: "⬅️ Back",
    managing: (chatTitle: string) => `Managing: <b>${chatTitle}</b>`,
  },
  freeText: {
    hint: "I'm not sure what to do with this message. Use the buttons below, or send /help to see all commands.",
    allChatsButton: "👥 All chats",
  },
  help: {
    support: (contact: string, issuesUrl: string) =>
      `Problems or ideas? Message ${contact} or open an issue: ${issuesUrl}`,
    billingManual: `<b>Plan and usage</b>
/billing — account plan and quota status
/plan — show your current plan and limits
/usage — show this month's accepted/delivered/failed/rejected counts and quotas`,
    text: (billingSection: string, settingsHelp: string, safetyNotes: string) => `<b>📖 Help</b>

<b>Menu</b>
/start — open the management menu
/language — choose bot language

<b>Aliases</b>
/newemail — create a new email alias
/newemail &lt;alias&gt; — create one immediately with a specific name
/listemail — list all your aliases
/pauseemail &lt;alias&gt; — pause an alias
/resumeemail &lt;alias&gt; — resume a paused alias
/deleteemail &lt;alias&gt; — delete an alias
/settings &lt;alias&gt; — change render mode, body dedup, or privacy mode
/settings notices on|off — notices about rejected senders

${settingsHelp}

<b>Allow rules</b>
An allow rule lets a sender deliver mail to an alias. A rule matches the address in the email's From line; Gmail's automatic forwarding keeps the original sender.
/allow list &lt;alias&gt;
/allow add &lt;alias&gt; &lt;email_or_domain&gt;
/allow remove &lt;alias&gt; &lt;email_or_domain&gt;
${billingSection}
<b>Privacy &amp; data</b>
/privacy — view privacy info
/export_me — export your data (GDPR)
/delete_me — delete your account and data

/donate — support the project
/help — show this message

${safetyNotes}

💡 After creating an alias, allow a sender. Without an allow rule it accepts its first mail at most.`,
  },
  renderGuidance: {
    plaintextGuidance:
      "Plaintext: sends the text without formatting. A signature and the quoted message at the end of a reply are left out; a note shows how many quoted lines were hidden.",
    htmlGuidance: "HTML: use your mail client's rich-text toolbar. Do not type raw HTML tags.",
    bodyDedupOn:
      "Body dedup: on. Future emails with the same body may be suppressed for this alias. Message-ID duplicates are still blocked when that header is present.",
    bodyDedupOff:
      "Body dedup: off. Repeated alerts with the same body still deliver. Recommended for alarm aliases. Message-ID duplicates are still blocked when that header is present.",
    privacyOn:
      "Privacy mode: on. Telegram gets a minimal alert and a browser view link. The email body stays out of Telegram, and attachment downloads are generated only after the browser view is opened.",
    privacyOff:
      "Privacy mode: off. Telegram receives the rendered email body and any attachment handling allowed by the alias settings.",
    renderModeHelp: [
      "<b>Render Modes</b>",
      "plaintext — sends the text without formatting, and leaves out a signature and the quoted message at the end of a reply",
      "html — use Gmail or mail-client formatting buttons, not raw <code>&lt;b&gt;</code> tags",
    ].join("\n"),
    bodyDedupHelp: [
      "<b>Body Dedup</b>",
      "Message-ID duplicates are still blocked when that header is present",
      "new aliases default to body dedup off",
      "body dedup off — repeated alerts with the same body still deliver (recommended for alarm aliases)",
      "body dedup on — future emails with the same body may be suppressed for that alias",
    ].join("\n"),
    privacyModeHelp: [
      "<b>Privacy Mode</b>",
      "privacy off — Telegram receives the rendered email body",
      "privacy on — Telegram receives only a minimal alert and a browser view link",
      "opening that link in the browser asks for one more confirmation before the email body is revealed",
    ].join("\n"),
    safety: [
      "<b>Safety Notes</b>",
      "Use this for operational alerts and convenience forwarding, not for secrets or regulated/confidential data.",
      "Mail content may be visible to the VPS operator, backups, Telegram chat members, and anyone with access to the bot or destination chat.",
      "Do not rely on Telegram forwarding as your only life-safety or paging channel.",
    ].join("\n"),
  },
  newemail: {
    autoNameButton: "⏭ Auto name",
    cancelButton: "✖ Cancel",
    customDomainButton: "✏️ Custom domain…",
    manageAliasButton: "⚙️ Manage alias",
    prompt: (chatTitle: string) =>
      `📧 Creating alias for <b>${chatTitle}</b>\n\n` +
      "Send an alias name (e.g. <code>alerts</code>), or tap Auto name and I will pick one for you.",
    nameTooLong: "❌ Name too long. Max 32 characters.",
    invalidName: "❌ Invalid name. Use only Latin letters, digits, dots, hyphens and underscores.",
    retryHint: "Send the new name here.",
    sharedDomainUnavailable: "⛔ Your hosted account is not ready for alias creation right now.",
    uniqueNameFailed: "❌ Could not pick a unique alias name. Try a different one.",
    chatUnavailable:
      "❌ This chat is currently unavailable — it may have just been upgraded to a supergroup. Please try again in a moment.",
    nameTaken: "❌ That name is already taken. Try a different one.",
    nameCooldown:
      "❌ That name was recently deleted by another user and is cooling down. Try again later or pick a different name.",
    created: (fullAddress: string, chatNote: string, minutes: number) =>
      `✅ Email alias created!\n\n📧 <code>${fullAddress}</code>${chatNote}\n\n⏳ For the next ${minutes} minutes it accepts one mail from any verified sender. Send one, or start the sign-up you need the address for: under the mail you can allow its sender with one tap.\n\nAll other mail is rejected until you allow its sender.`,
    deliveringTo: (chatTitle: string) => `\nDelivering to: <b>${chatTitle}</b>`,
    aliasLimitReached: (used: number | undefined, limit: number, more: string) =>
      `📦 Plan limit reached: ${used ?? limit}/${limit} aliases used. ${more}`,
    weeklyLimitReached: (limit: number, date: string, rules: string) =>
      `📦 The free plan allows ${limit} new aliases in 7 days, and you have used them all. Deleted ones count too. You can create the next one on ${date}.\n\n${rules}`,
    cancelledToast: "Cancelled.",
    invalidAllowFormat:
      "❌ Invalid format. Use a domain (e.g. <code>github.com</code>) or email (e.g. <code>user@example.com</code>).",
  },
  aliasDemo: {
    copy: "📋 Copy address",
    show: "📨 Show example",
    subject: "Demo · Your first email",
    body: "This example shows how forwarded mail looks in Telegram. It doesn’t test delivery or count as your first email.",
    privacy:
      "🔒 Example · Privacy mode is on. For real mail, you’ll see a short alert with a one-time link. This preview doesn’t test delivery.",
    unavailable: "This preview is no longer available.",
    failed: "I couldn’t confirm the example was sent. Try again in a moment.",
  },
  firstMail: {
    acceptButton: "📨 Accept the first mail",
    nameSenderButton: "✍️ Enter a sender",
    waitAgainButton: (minutes: number) => `🔄 Wait ${minutes} more minutes`,
    notActive: "This alias is paused or deleted.",
    waitingToast: (minutes: number) => `Waiting for ${minutes} minutes.`,
    waiting: (address: string, minutes: number, where: string) =>
      `⏳ For the next ${minutes} minutes, the first mail to <code>${address}</code> gets in, whoever sends it. Mail that fails the sender check (DKIM/DMARC) is still rejected.\n\nSend one yourself, or start the sign-up you need the address for. The mail will arrive in ${where}, with a button to allow its sender.`,
    offer: (address: string, sender: string) =>
      `This was the first mail to <code>${address}</code>. Allow <b>${sender}</b>? Until you do, its next mail is rejected.`,
  },
  senderIntent: {
    question: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nWho will send to it? Once you add a sender, only senders you allow can reach it.`,
    ownButton: "✉️ My own address",
    gmailButton: "↪️ Gmail forwarding",
    appButton: "🌐 A service or app",
    backButton: "‹ Back",
    addSenderButton: "➕ Add a sender",
    ownPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nSend the email address you will write from, such as <code>name@proton.me</code>.`,
    gmailPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nSend your Gmail address. I will allow it and google.com, which sends Gmail's forwarding confirmation code.`,
    appPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nSend the domain the mail comes from, such as <code>github.com</code>, or one exact address. A rule matches the address in the email's From line.`,
    aliasChat: "the alias's chat",
    thisChat: "this chat",
    invalidEmail: "❌ Send one email address, such as <code>name@example.com</code>.",
    ownSaved: (address: string, sender: string, where: string) =>
      `✅ Mail from <b>${sender}</b> can now reach <code>${address}</code>.\n\nSend a test from ${sender} to that address. It will arrive in ${where}.`,
    gmailSaved: (address: string, sender: string, where: string) =>
      `✅ Allowed: <b>${sender}</b> and google.com.\n\n1. In Gmail, open Settings → Forwarding and POP/IMAP and add <code>${address}</code>. The confirmation code will arrive in ${where}.\n2. Forwarded mail keeps its original sender. Allow each sender you forward, such as github.com, with ➕ Add a sender.\n\nTo check now, send a mail from ${sender} to <code>${address}</code>.`,
    appSaved: (address: string, sender: string, where: string) =>
      `✅ Mail from <b>${sender}</b> can now reach <code>${address}</code>. It will arrive in ${where}.`,
  },
  activationNudge: {
    noRules: (address: string) =>
      `No mail has reached <code>${address}</code> yet. The address rejects all mail until you allow a sender. The quickest way: accept the first mail, then allow its sender with one tap.`,
    withRules: (address: string, where: string) =>
      `No mail has reached <code>${address}</code> yet. To check that it works, send a test from an address you allowed. It will arrive in ${where}.`,
  },
  deadRouteNotice: {
    topicDeleted: (address: string, chat: string) =>
      `<code>${address}</code> is paused. The topic it delivers to in ${chat} no longer exists.\n\nThe email that just came in could not be delivered, and neither can earlier mail still waiting for a retry. New mail is rejected, and its senders get a bounce.\n\nTo get mail again, tap ⚙️ Manage alias and choose “📤 Deliver in General” or “📦 Move to another chat”. For another topic, send /listemail in that topic and pick the alias there. Then tap “▶️ Resume”.`,
    chatUnreachable: (address: string, chat: string) =>
      `<code>${address}</code> is paused. I can no longer reach ${chat}: I was removed from it, or it was deleted.\n\nThe email that just came in could not be delivered, and neither can earlier mail still waiting for a retry. New mail is rejected, and its senders get a bounce.\n\nTo get mail again, tap ⚙️ Manage alias and choose “📦 Move to another chat”, or add me back to the old one. Then tap “▶️ Resume” on the alias. You can also find it with /listemail.`,
  },
  listemail: {
    noAliasesForChat: "📭 No aliases for this chat.\n\nCreate one with /newemail <name>",
    noAliases: "📭 No aliases yet.\n\nUse /start to create one.",
    aliasesForChat: (count: number) => `📬 Aliases for this chat (${count}):`,
    allAliases: (count: number) => `📬 All your aliases (${count}):`,
    manageHint: "<i>Tap an alias below to manage it.</i>",
    orphanHeader: "<b>⚠️ Unreachable chat</b>",
    orphanHint:
      "<i>The bot is no longer in the chat these deliver to. You can move them somewhere else or delete them to free the name.</i>",
    orphanButton: (localPart: string) => `⚠️ ${localPart}`,
    orphanMenuHeader: (address: string) =>
      `⚠️ <code>${address}</code>\n\nIts chat is no longer reachable, so mail cannot be delivered. Move it to another chat, or delete it to free the name.`,
    orphanUnavailable: "This alias is reachable again — open it from the list.",
  },
  aliasMenu: {
    createFirstButton: "📧 Create First Email",
    emptyHeader: (chatTitle: string) => `📭 <b>${chatTitle}</b>\n\nNo aliases yet.`,
    listHeader: (chatTitle: string, count: number) =>
      `📬 <b>${chatTitle}</b> — ${count} ${count === 1 ? "alias" : "aliases"}\n\nTap an alias to manage it.`,
    statusActive: "active",
    statusPaused: "paused",
    statusNoSender: "no sender allowed yet",
    statusDeleted: "deleted",
    allowRulesHeader: "<b>Allow rules:</b>",
    allowRulesEmpty: "⚠️ None — all mail rejected",
    allowRulesWaiting: "⏳ None yet — waiting for the first mail",
    detailLines: (params: {
      label: string | null;
      address: string;
      statusIcon: string;
      statusText: string;
      renderMode: string;
      privacyOn: boolean;
      bodyDedupOn: boolean;
      rulesText: string;
    }) => {
      const labelLine = params.label ? `🏷️ <b>${params.label}</b>\n` : "";
      return (
        labelLine +
        `📧 <code>${params.address}</code>\n` +
        `Status: ${params.statusIcon} ${params.statusText}\n` +
        `Render: <code>${params.renderMode}</code>\n` +
        `Privacy mode: <code>${params.privacyOn ? "on" : "off"}</code>\n` +
        `Body dedup: <code>${params.bodyDedupOn ? "on" : "off"}</code>\n\n` +
        `<b>Allow rules:</b>\n${params.rulesText}`
      );
    },
    pauseButton: "⏸ Pause",
    resumeButton: "▶️ Resume",
    deleteButton: "🗑 Delete",
    allowRulesButton: "📋 Allow Rules",
    settingsButton: "⚙️ Settings",
    editLabelButton: "✏️ Edit Label",
    clearLabelButton: "🧹 Clear Label",
    setLabelButton: "🏷️ Set Label",
    backButton: "⬅️ Back",
    deleteConfirmHeader: (address: string) =>
      `⚠️ Delete this email alias?\n\n📧 <code>${address}</code>\n\nFuture emails sent to this address will be rejected.`,
    deleteConfirmYes: "🗑 Yes, delete",
    deleteConfirmCancel: "⬅️ Keep alias",
    moveButton: "📦 Move to another chat",
    moveToOwnDm: "👤 My private chat with the bot",
    moveOwnDmTitle: "your private chat",
    movePickerHeader: (address: string) =>
      `📦 Move <code>${address}</code>\n\nPick where its mail should arrive from now on. The address itself does not change.`,
    moveNoTargets: (address: string) =>
      `📦 Move <code>${address}</code>\n\nNo other chats available. Add the bot to a group or channel you administer, then try again.`,
    movePickerSentToDm: (address: string) =>
      `📦 Move <code>${address}</code>\n\nI sent you the list of chats in our private chat, so this group does not see it.`,
    movePickerDmBlocked: (address: string, bot: string | null) =>
      `📦 Move <code>${address}</code>\n\nThe list of your chats is shown only in a private chat. Open ${bot ?? "a private chat with me"}, press Start, then tap Move here again.`,
    moveConfirmHeader: (address: string, target: string) =>
      `📦 Move <code>${address}</code> to <b>${target}</b>?\n\nFuture mail arrives there. A forum starts in General; you can send it to a specific topic afterwards.`,
    moveConfirmYes: "📦 Yes, move it",
    moveConfirmCancel: "⬅️ Cancel",
    moveDone: (address: string, target: string) =>
      `✅ <code>${address}</code> now delivers to <b>${target}</b>.`,
    // Shared how-to shown after a move into a supergroup and on the alias
    // detail menu. There is no topic picker (Telegram gives bots no way to
    // list a forum's topics), so the only path is to act from inside the topic.
    topicHowTo: `💡 <b>Forum with topics?</b> Mail arrives in General. To deliver into a specific topic: open that topic, send <code>/listemail</code> there, tap the alias, then tap “📌 Deliver in this topic”.`,
    moveDeniedToast: "⛔ You can no longer manage this alias.",
    moveDenied: (reason: string) => {
      const detail: Record<string, string> = {
        actor_not_admin: "You are not an administrator of that chat.",
        not_admin: "The bot must be an administrator of that channel.",
        cannot_post: "The bot cannot post messages in that channel.",
        not_member: "The bot is not a member of that chat.",
        cannot_send: "The bot is not allowed to send messages there.",
        foreign_dm: "Mail can only be moved to your own private chat.",
        dm_not_here:
          "Open this alias from our private chat first, then move it there — that way I know I can reach you.",
        probe_failed: "That chat could not be checked right now. Try again shortly.",
        chat_migrated:
          "That chat was just upgraded to a supergroup, so its address changed. Open the move menu again to pick it fresh.",
      };
      return `⛔ Move cancelled.\n\n${detail[reason] ?? "That chat cannot receive mail."}`;
    },
    topicButton: "📌 Deliver in this topic",
    topicGeneralButton: "📤 Deliver in General",
    topicSet: "✅ Mail for this alias now arrives in this topic.",
    topicCleared: "✅ Mail for this alias now arrives in General.",
  },
  allowRulesMenu: {
    addRuleButton: "➕ Add Rule",
    backButton: "⬅️ Back",
    headerEmpty: (address: string, waiting: boolean) =>
      `📋 <b>${address}</b> — Allow Rules\n\n${waiting ? "⏳ No rules yet — waiting for the first mail." : "⚠️ No rules — all mail is rejected."}\n\nAdd the domain or email from the From line of the mail you expect. Forwarding from Gmail? Allow google.com first for the confirmation code.`,
    headerWithRules: (address: string, count: number) =>
      `📋 <b>${address}</b> — ${count} ${count === 1 ? "allow rule" : "allow rules"}\n\nTap ❌ to remove a rule.`,
  },
  aliasResolver: {
    ambiguous: (input: string) =>
      `❌ Alias <code>${input}</code> matches more than one inbox. Use the full address (name@domain.tld) to disambiguate.`,
    forbidden: "⛔ Access denied.",
    notFoundDm: (input: string) =>
      `❌ Alias <code>${input}</code> not found. See /listemail for your aliases.`,
    notFoundGroup: (input: string) =>
      `❌ Alias <code>${input}</code> not found in this chat. See /listemail.`,
  },
  aliasActions: {
    deleteUsage: "Usage: /deleteemail <alias-name>",
    deleted: (address: string) =>
      `🗑 Alias <code>${address}</code> deleted. Future emails will be rejected.`,
    pauseUsage: "Usage: /pauseemail <alias-name>",
    alreadyPaused: (address: string) => `⏸ Alias <code>${address}</code> is already paused.`,
    paused: (address: string) =>
      `⏸ Alias <code>${address}</code> paused. Emails will be rejected until resumed.`,
    resumeUsage: "Usage: /resumeemail <alias-name>",
    alreadyActive: (address: string) => `✅ Alias <code>${address}</code> is already active.`,
    resumed: (address: string) =>
      `▶️ Alias <code>${address}</code> resumed. Emails will be delivered again.`,
    resumedNoRules: (address: string) =>
      `▶️ Alias <code>${address}</code> resumed. It rejects all mail until you allow a sender. The quickest way: accept the first mail, then allow its sender with one tap.`,
    pausedToast: "Paused.",
    resumedToast: "Resumed.",
    deletedToast: "Deleted.",
    keptToast: "Kept.",
    routingChanged:
      "⚠️ This alias changed while you were deciding — it may have been moved to another chat. Nothing was done. Open it again to see its current state.",
    cancelledToast: "Cancelled.",
  },
  settingsCommand: {
    usage: [
      "Usage: /settings <alias-name> [plaintext|html]",
      "Usage: /settings <alias-name> dedup <on|off>",
      "Usage: /settings <alias-name> privacy <on|off>",
      "Usage: /settings notices <on|off>",
    ].join("\n"),
    renderModeSet: (address: string, mode: string, guidance: string) =>
      `✅ Render mode for <code>${address}</code> set to <b>${mode}</b>.\n${guidance}`,
    bodyDedupSet: (address: string, on: boolean, guidance: string) =>
      `✅ Body dedup for <code>${address}</code> set to <b>${on ? "on" : "off"}</b>.\n${guidance}`,
    privacySet: (address: string, on: boolean, guidance: string) =>
      `✅ Privacy mode for <code>${address}</code> set to <b>${on ? "on" : "off"}</b>.\n${guidance}`,
    header: (address: string) => `⚙️ Settings for <code>${address}</code>`,
    renderModeLine: (mode: string) => `Render mode: <b>${mode}</b>`,
    privacyLine: (on: boolean) => `Privacy mode: <b>${on ? "on" : "off"}</b>`,
    bodyDedupLine: (on: boolean) => `Body dedup: <b>${on ? "on" : "off"}</b>`,
    privacyButton: "Privacy",
    bodyDedupButton: "Body Dedup",
    backButton: "⬅️ Back",
    invalidModeToast: "Invalid mode",
    modeSetToast: (mode: string) => `✅ Mode set to ${mode}`,
    bodyDedupToast: (on: boolean) => `Body dedup ${on ? "enabled" : "disabled"}`,
    privacyToast: (on: boolean) => `Privacy mode ${on ? "enabled" : "disabled"}`,
    accountHeader: "<b>Account</b>",
    rejectionNoticesLine: (on: boolean) =>
      `Notices about rejected senders: <b>${on ? "on" : "off"}</b>`,
    rejectionNoticesGuidance:
      "When an alias that already receives mail rejects a sender, the bot tells you in this chat, at most 3 times a day.",
    rejectionNoticesButton: "Notices about rejected senders",
    rejectionNoticesSet: (on: boolean) =>
      `✅ Notices about rejected senders set to <b>${on ? "on" : "off"}</b>.`,
    rejectionNoticesToast: (on: boolean) =>
      `Notices about rejected senders ${on ? "enabled" : "disabled"}`,
  },
  allowCommand: {
    usage: `Usage:
  /allow add <alias_or_address> <email_or_domain>
  /allow remove <alias_or_address> <email_or_domain>
  /allow list <alias_or_address>

Examples:
  /allow add alerts-ab12cd@example.com github.com
  /allow add alerts-ab12cd user@example.com
  /allow list alerts-ab12cd`,
    aliasNotFound: (alias: string) => `❌ Alias <code>${alias}</code> not found.`,
    listEmpty: (alias: string, waiting: boolean) =>
      `📋 No allow rules for <code>${alias}</code>.\n\n${waiting ? "The alias is waiting for its first mail." : "All mail is currently rejected."}`,
    listHeader: (alias: string, lines: string) =>
      `📋 Allow rules for <code>${alias}</code>:\n\n${lines}`,
    removed: (alias: string, value: string) =>
      `✅ Removed allow rule for <code>${alias}</code>: ${value}`,
    removeNotFound: (alias: string, value: string) =>
      `ℹ️ No allow rule for <code>${alias}</code> matches ${value}.`,
    resendHint:
      "Mail to this alias bounced recently and was not kept. If it came from this sender, ask them to send it again.",
    retryHint: "Send the new value here.",
    invalidFormat:
      "❌ Invalid format. Use a domain (e.g. <code>github.com</code>) or email (e.g. <code>user@example.com</code>).",
    alreadyExists: (address: string, icon: string, value: string) =>
      `ℹ️ Allow rule already exists for <code>${address}</code>: ${icon} ${value}`,
    added: (address: string, icon: string, value: string) =>
      `✅ Added allow rule for <code>${address}</code>: ${icon} ${value}`,
    subscriptionInactive: (address: string) =>
      `⛔ <code>${address}</code> is not attached to an active hosted account.`,
    limitReached: (address: string, used: number | undefined, limit: number, more: string) =>
      `📦 Plan limit reached for <code>${address}</code>: ${used ?? limit}/${limit} allow rules used. ${more}`,
    createUnavailable: "❌ Allow rule creation is not available right now. Please try again later.",
    addRulePrompt: (fullAddress: string) =>
      `📋 Add allow rule for <code>${fullAddress}</code>\n\nA rule matches the address in the email's From line. A domain rule covers that exact domain only: <code>github.com</code> does not cover <code>mail.github.com</code>. Tap a quick pick, or send a domain (e.g. <code>github.com</code>) or email (e.g. <code>user@example.com</code>).`,
    addingToast: "Adding…",
    removedToast: "Rule removed.",
  },
  label: {
    usage: "Usage: /label <alias-name> <text>\n• To clear: /label <alias-name> --clear",
    cleared: (address: string) => `🧹 Label cleared for <code>${address}</code>.`,
    tooLong: "❌ Label too long. Max 64 characters.",
    setSuccess: (label: string, address: string) =>
      `🏷️ Label set: <b>${label}</b> · <code>${address}</code>`,
    prompt: (address: string, currentLabel: string | null) => {
      const current = currentLabel ? `\n\nCurrent label: <b>${currentLabel}</b>` : "";
      return `🏷️ Set label for <code>${address}</code>${current}\n\nSend the new label (max 64 characters), or tap Cancel.`;
    },
    cancelButton: "✖ Cancel",
    clearedToast: "Label cleared.",
    cancelledToast: "Cancelled.",
    emptyInput: "❌ Label cannot be empty. Try again or tap Cancel.",
  },
  billingCommands: {
    planSelfHosted:
      "ℹ️ Billing is not enabled in self-hosted mode. /plan is only available on the hosted service.",
    usageSelfHosted:
      "ℹ️ Billing is not enabled in self-hosted mode. /usage is only available on the hosted service.",
    billingSelfHosted:
      "ℹ️ Billing is not enabled in self-hosted mode. /billing is only available on the hosted service.",
    usageUnavailable: "❌ Usage data is temporarily unavailable. Please try again shortly.",
    billingUnavailable: "❌ Billing data is temporarily unavailable. Please try again shortly.",
    manualBilling: (contact: string) =>
      `ℹ️ Self-serve payments are unavailable on your account.\n\n` +
      `Your plan is managed personally by the operator — contact ${contact} to upgrade, renew, cancel, or ask billing questions.`,
    manualBillingDonation: (contact: string) =>
      `ℹ️ This instance runs on a donation model — subscriptions are not sold here.\n\n` +
      `Need higher limits? Message ${contact} to discuss your use case.\n` +
      `If the bot is useful to you, you can support the project with /donate — donations are gifts, not payment for service.`,
  },
  donate: {
    title: "☕ Support the project",
    body: "This bot is free to use and maintained as a personal project.\nIf it's useful to you, a small donation keeps the lights on.\n\nDonations are gifts, not payment for service — there are no perks tied to a donation.",
    button: "💛 Donate",
    unavailable: "ℹ️ Donations are not configured on this instance.",
  },
  privacy: {
    text: (supportContact: string | null, policyUrl: string | null) =>
      `<b>🔒 Privacy</b>

This bot stores only what's needed to deliver email to your Telegram chats:

• <b>Telegram account:</b> your user id, username, and language code
• <b>Chats:</b> ids and titles where the bot is installed
• <b>Aliases:</b> the email addresses you create and their settings
• <b>Delivery logs:</b> per-email metadata (sender, subject, timestamps, byte counts) for retention/quota enforcement
• <b>Billing records:</b> plan, subscription status, payment references (if applicable)
• <b>Bounce notices:</b> when mail bounces because no allow rule matches, the sender's domain is kept up to 7 days to offer a one-tap allow
• <b>Reminder:</b> when the one reminder that no mail has reached your first alias yet was sent

Email bodies and attachments are stored only as long as your plan's retention allows, then purged.

<b>Your rights</b>
• <b>Access / export:</b> run /export_me to download a JSON copy of your data
• <b>Erasure:</b> run /delete_me to remove your data
• <b>Withdraw consent:</b> stop using the bot and run /delete_me

${policyUrl ? `Full policy: ${policyUrl}\n` : ""}${supportContact ? `Contact: ${supportContact}` : ""}`.trim(),
  },
  deleteMe: {
    prompt: (aliasCount: number, deliveryCount: number, billingCount: number) =>
      `<b>⚠️ Delete all your data?</b>

This will permanently remove:
• ${aliasCount} email ${aliasCount === 1 ? "alias" : "aliases"} and their allow rules
• ${deliveryCount} delivery log ${deliveryCount === 1 ? "entry" : "entries"} (incl. stored bodies and attachments)
• ${billingCount} billing ${billingCount === 1 ? "record" : "records"}
• Your usage counters, custom domains, and account row

This action <b>cannot be undone</b>. Confirm to proceed.`,
    confirmButton: "🗑 Yes, delete everything",
    cancelButton: "✖ Cancel",
    activeSubscription: (contact: string) =>
      `⛔ Your account has legacy billing records that need operator review before deletion. Message ${contact} to clear them, then run /delete_me again.`,
    success: "✅ Your data has been deleted. Thanks for using the bot — goodbye 👋",
    cancelled: "Deletion cancelled. Your data is unchanged.",
    failed: "❌ Deletion failed. Please contact the operator.",
    partial:
      "⚠️ Your account and database records were removed, but some stored email files could not be deleted or checked. Please contact the operator to complete the erasure.",
  },
  exportMe: {
    preparing: "⏳ Preparing your export… one moment.",
    caption:
      "Your data export (JSON). Raw email bodies and attachment bytes are not included — request them from the operator if you need them.",
    noData: "ℹ️ Nothing to export — there are no records for your account.",
    rateLimited: (retryAfterSeconds: number) =>
      `⏳ Please wait ${retryAfterSeconds}s before requesting another export.`,
    tooLarge:
      "⚠️ Your export is too large to send through Telegram. Please contact the operator to receive it another way.",
    failed: "❌ Export failed. Please try again or contact the operator.",
  },
  botCommands: [
    { command: "start", description: "Get started" },
    { command: "newemail", description: "Create a new email alias" },
    { command: "listemail", description: "List your email aliases" },
    { command: "language", description: "Change bot language" },
    { command: "usage", description: "Show this month's usage" },
    { command: "donate", description: "Support the project" },
    { command: "privacy", description: "View privacy policy" },
    { command: "export_me", description: "Download a JSON copy of your data" },
    { command: "delete_me", description: "Delete all your data" },
    { command: "help", description: "Show help" },
  ],
  usageSummary: {
    planTitle: "<b>📦 Plan</b>",
    name: "Name",
    status: "Status",
    renewsEnds: "Renews/ends",
    limits: "<b>Limits</b>",
    aliases: "Aliases",
    allowRules: "Allow rules",
    acceptedEmailsMonth: "Accepted emails / month",
    acceptedEmailsHourPerAlias: "Accepted emails / hour, per alias",
    egressMonth: "Egress / month",
    storage: "Storage",
    maxMessageSize: "Max message size",
    retention: "Retention",
    days: "days",
    customDomains: "Custom domains",
    usageTitle: (month: string) => `<b>📊 Usage — ${month}</b>`,
    plan: "Plan",
    inboundThisMonth: "<b>Inbound mail this month</b>",
    acceptedBillable: "Accepted (counts toward the monthly limit)",
    rejected: "Rejected",
    deliveredTelegram: "Delivered to Telegram",
    telegramFailures: "Telegram delivery failures",
    pendingRetrying: "Pending / retrying",
    billableNote:
      "<i>Note: Telegram delivery failures and pending messages still count toward your monthly limit because the email was accepted for processing.</i>",
    bandwidthStorage: "<b>Bandwidth and storage</b>",
    egress: "Egress",
    account: "<b>Account</b>",
    billingTitle: "<b>💳 Billing</b>",
    accountName: "Account",
    thisMonth: (month: string) => `<b>This month — ${month}</b>`,
  },
  activationNotice: {
    bouncedFromDomain: (address: string, domain: string) =>
      `Mail to <code>${address}</code> from <code>${domain}</code> bounced: no allow rule matches it. A rule matches the address in the email's From line.`,
    bouncedNoSender: (address: string) =>
      `Mail to <code>${address}</code> bounced: no allow rule matches its sender.`,
    bouncedNoRules: (address: string) =>
      `Mail to <code>${address}</code> bounced: this alias has no allow rules yet.`,
    allowDomainButton: (domain: string) => `Allow ${domain}`,
    added: (address: string, domain: string) =>
      `Added an allow rule for <code>${address}</code>: <code>${domain}</code>. It allows every address at <code>${domain}</code>.`,
    alreadyAllowed: (address: string, domain: string) =>
      `<code>${address}</code> already has an allow rule for <code>${domain}</code>. It allows every address at <code>${domain}</code>.`,
    expired: "This button has expired.",
    ruleLimit: (address: string, domain: string, limit: number) =>
      `Could not allow <code>${domain}</code> for <code>${address}</code>: the limit of ${limit} allow rules is reached.`,
    addFailed: (address: string, domain: string) =>
      `Could not allow <code>${domain}</code> for <code>${address}</code>.`,
    resendHint: "The bounced mail was not kept. Ask the sender to send it again.",
    tryAgainToast: "Could not add the rule. Try again.",
  },
  rejectionNotice: {
    rejectedFromDomain: (address: string, domain: string) =>
      `Mail from <code>${domain}</code> to <code>${address}</code> was rejected: that sender is not allowed. The message was not kept.`,
    rejectedNoSender: (address: string) =>
      `Mail to <code>${address}</code> was rejected: its sender is not allowed. The message was not kept.`,
    turnOffButton: "Turn off these notices",
    turnedOffToast: "Notices about rejected senders are off. Turn them back on in /settings.",
  },
  quotaNotice: {
    higherLimitsContact: (contact: string) => `Need higher limits? Message ${contact}.`,
    monthlyEmailLimit: (planName: string, limit: number, higherLimits: string) =>
      `⚠️ <b>Your inbox reached the ${planName} plan's monthly limit of ${limit} emails.</b>\n` +
      `New incoming mail is being bounced back to senders until the counter resets on the 1st.\n` +
      `Use /usage to review this month.\n` +
      higherLimits,
    storageLimit: (planName: string, higherLimits: string) =>
      `⚠️ <b>Your storage on the ${planName} plan is full.</b>\n` +
      `New incoming mail is being bounced back to senders.\n` +
      `Stored mail and attachments are removed automatically when their retention period ends.\n` +
      higherLimits,
    subscriptionInactive: () =>
      `⚠️ <b>Your subscription is inactive, so incoming mail is being bounced.</b>\n` +
      `Use /billing to review your plan status.`,
    approachingMonthlyLimit: (
      planName: string,
      used: number,
      limit: number,
      higherLimits: string,
    ) =>
      `⏳ <b>You've used ${used} of the ${planName} plan's ${limit} monthly emails.</b>\n` +
      `Once the limit is reached, new mail bounces back to senders until the counter resets on the 1st.\n` +
      `Use /usage for details.\n` +
      higherLimits,
  },
} as const;
