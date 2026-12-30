export const fr = {
  localeName: "Français",
  language: {
    choose: "<b>Langue</b>\n\nChoisissez la langue des messages du bot.",
    current: (name: string) => `Langue actuelle : <b>${name}</b>`,
    saved: (name: string) => `Langue définie sur ${name}.`,
    unavailable:
      "La sélection de la langue est temporairement indisponible en attendant la migration de la base de données.",
    buttonEnglish: "English",
    buttonUkrainian: "Українська",
    buttonFrench: "Français",
    buttonItalian: "Italiano",
    closeButton: "✖ Fermer",
    invalidLanguage: "Langue invalide.",
  },
  common: {
    groupReplyHint: "Envoyez votre réponse en répondant à ce message.",
    accessDenied: "⛔ Accès refusé.",
    tooManyRequests: "⚠️ Trop de requêtes. Veuillez ralentir.",
    hostedAccountInactive:
      "⛔ Votre compte hosted n'est pas prêt pour la création d'alias pour le moment.",
    aliasCreationUnavailable:
      "❌ La création d'alias n'est pas disponible pour le moment. Réessayez plus tard.",
    noHostedAccount: "❌ Aucun compte hosted trouvé. Utilisez /start pour le créer.",
    aliasNotFound: "❌ Alias introuvable.",
    aliasNotFoundShort: "Alias introuvable.",
    chatNotFoundShort: "Chat introuvable.",
    ruleNotFoundShort: "Règle introuvable.",
    closeButton: "✖ Fermer",
    acceptableUse: (url: string) => `<a href="${url}">Règles d'utilisation</a> (en anglais)`,
    languageHint:
      "🌐 Également disponible en English, Українська, Italiano — utilisez /language pour changer.",
  },
  start: {
    openDmButton: "💬 Ouvrir le chat privé",
    privateChatRedirect: "Gérez les alias e-mail dans notre chat privé 👇",
    dmTitle: (name: string) => `${name} (DM)`,
    privacyDisclaimer:
      "ℹ️ En utilisant ce bot, vous acceptez le traitement de vos données. /privacy — politique, /delete_me — supprimer vos données.",
    firstRunWelcome:
      "Bienvenue ! Je crée des adresses e-mail pour vous. Les messages envoyés à ces adresses arrivent dans ce chat.\n\nPour m'utiliser dans un groupe, ajoutez-moi au groupe et envoyez /newemail.",
    createFirstButton: "📧 Créer ma première adresse",
  },
  chatMenu: {
    welcomePrefix: "👋 Bienvenue ! Tous les alias e-mail se gèrent ici.\n\n",
    noChats:
      "Aucun chat enregistré pour le moment.\n\nAjoutez-moi à un groupe pour gérer ses alias e-mail, ou utilisez-moi ici en DM.",
    noChatsEdit:
      "Aucun chat enregistré pour le moment.\n\nAjoutez-moi à un groupe pour gérer ses alias e-mail.",
    selectChat: "Choisissez un chat à gérer :",
    planFooter: (planName: string, used: number, limit: number) =>
      `Plan : ${planName} | ${used}/${limit} alias utilisés`,
    newEmailButton: "📧 Nouvel e-mail",
    listEmailsButton: "📋 Liste des e-mails",
    backButton: "⬅️ Retour",
    managing: (chatTitle: string) => `Gestion : <b>${chatTitle}</b>`,
  },
  freeText: {
    hint: "Je ne sais pas quoi faire de ce message. Utilisez les boutons ci-dessous ou envoyez /help pour voir toutes les commandes.",
    allChatsButton: "👥 Tous les chats",
  },
  help: {
    support: (contact: string, issuesUrl: string) =>
      `Un problème ou une idée ? Écrivez à ${contact} ou ouvrez une issue : ${issuesUrl}`,
    billingManual: `<b>Plan et usage</b>
/billing — plan et statut des quotas du compte
/plan — afficher votre plan actuel et ses limites
/usage — afficher les compteurs acceptés/livrés/échoués/rejetés du mois et les quotas`,
    text: (billingSection: string, settingsHelp: string, safetyNotes: string) => `<b>📖 Aide</b>

<b>Menu</b>
/start — ouvrir le menu de gestion
/language — choisir la langue du bot

<b>Alias</b>
/newemail — créer un nouvel alias e-mail
/newemail &lt;alias&gt; — en créer un immédiatement avec un nom donné
/listemail — lister tous vos alias
/pauseemail &lt;alias&gt; — mettre un alias en pause
/resumeemail &lt;alias&gt; — reprendre un alias en pause
/deleteemail &lt;alias&gt; — supprimer un alias
/settings &lt;alias&gt; — changer le mode de rendu, la déduplication ou le mode privé
/settings notices on|off — notifications sur les expéditeurs rejetés

${settingsHelp}

<b>Allow rules</b>
Une allow rule permet à un expéditeur d'envoyer du courrier à un alias. Une règle porte sur l'adresse de la ligne From (De) ; le transfert automatique de Gmail conserve l'expéditeur d'origine.
/allow list &lt;alias&gt;
/allow add &lt;alias&gt; &lt;email_or_domain&gt;
/allow remove &lt;alias&gt; &lt;email_or_domain&gt;
${billingSection}
<b>Confidentialité &amp; données</b>
/privacy — afficher les informations de confidentialité
/export_me — exporter vos données (RGPD)
/delete_me — supprimer votre compte et vos données

/donate — soutenir le projet
/help — afficher ce message

${safetyNotes}

💡 Après avoir créé un alias, autorisez un expéditeur. Sans allow rule, il n'accepte au plus que son premier e-mail.`,
  },
  renderGuidance: {
    plaintextGuidance:
      "Plaintext : envoie le texte sans mise en forme. La signature et le message cité à la fin d'une réponse sont retirés ; une note indique combien de lignes citées sont masquées.",
    htmlGuidance:
      "HTML : utilisez la barre d'outils de mise en forme de votre client mail. N'écrivez pas de balises HTML brutes.",
    bodyDedupOn:
      "Body dedup : activé. Les e-mails futurs avec le même corps peuvent être supprimés pour cet alias. Les doublons Message-ID restent bloqués si l'en-tête est présent.",
    bodyDedupOff:
      "Body dedup : désactivé. Les alertes répétées avec le même corps sont délivrées. Recommandé pour les alias d'alarme. Les doublons Message-ID restent bloqués si l'en-tête est présent.",
    privacyOn:
      "Privacy mode : activé. Telegram reçoit une alerte minimale et un lien d'aperçu navigateur. Le corps de l'e-mail reste hors de Telegram, et les téléchargements de pièces jointes sont générés uniquement après ouverture de l'aperçu.",
    privacyOff:
      "Privacy mode : désactivé. Telegram reçoit le corps de l'e-mail rendu et la gestion des pièces jointes autorisée par les paramètres de l'alias.",
    renderModeHelp: [
      "<b>Modes de rendu</b>",
      "plaintext — envoie le texte sans mise en forme, sans la signature ni le message cité à la fin d'une réponse",
      "html — utilisez les boutons de mise en forme de Gmail ou de votre client mail, pas de balises <code>&lt;b&gt;</code> brutes",
    ].join("\n"),
    bodyDedupHelp: [
      "<b>Body Dedup</b>",
      "Les doublons Message-ID restent bloqués si l'en-tête est présent",
      "les nouveaux alias ont la déduplication désactivée par défaut",
      "body dedup off — les alertes répétées avec le même corps sont délivrées (recommandé pour les alias d'alarme)",
      "body dedup on — les e-mails futurs avec le même corps peuvent être supprimés pour cet alias",
    ].join("\n"),
    privacyModeHelp: [
      "<b>Privacy Mode</b>",
      "privacy off — Telegram reçoit le corps de l'e-mail rendu",
      "privacy on — Telegram reçoit uniquement une alerte minimale et un lien d'aperçu navigateur",
      "ouvrir le lien dans le navigateur demande une confirmation supplémentaire avant d'afficher le corps de l'e-mail",
    ].join("\n"),
    safety: [
      "<b>Notes de sécurité</b>",
      "Utilisez ceci pour des alertes opérationnelles et du transfert pratique, pas pour des secrets ni des données réglementées/confidentielles.",
      "Le contenu du courrier peut être visible par l'opérateur du VPS, dans les sauvegardes, par les membres du chat Telegram et par toute personne ayant accès au bot ou au chat de destination.",
      "Ne dépendez pas du transfert Telegram comme unique canal life-safety ou de paging.",
    ].join("\n"),
  },
  newemail: {
    autoNameButton: "⏭ Auto-nom",
    cancelButton: "✖ Annuler",
    customDomainButton: "✏️ Domaine personnalisé…",
    manageAliasButton: "⚙️ Gérer l'alias",
    prompt: (chatTitle: string) =>
      `📧 Création d'un alias pour <b>${chatTitle}</b>\n\n` +
      "Envoyez un nom d'alias (ex. <code>alerts</code>), ou tapez Auto-nom et j'en choisirai un pour vous.",
    nameTooLong: "❌ Nom trop long. Maximum 32 caractères.",
    invalidName:
      "❌ Nom invalide. Utilisez uniquement des lettres latines, chiffres, points, tirets et soulignés.",
    retryHint: "Envoyez le nouveau nom ici.",
    sharedDomainUnavailable:
      "⛔ Votre compte hosted n'est pas prêt pour la création d'alias pour le moment.",
    uniqueNameFailed: "❌ Impossible de trouver un nom d'alias unique. Essayez-en un autre.",
    chatUnavailable:
      "❌ Cette discussion est momentanément indisponible — elle vient peut-être d'être convertie en supergroupe. Réessayez dans un instant.",
    nameTaken: "❌ Ce nom est déjà pris. Essayez-en un autre.",
    nameCooldown:
      "❌ Ce nom a été supprimé récemment par un autre utilisateur et est temporairement indisponible. Réessayez plus tard ou choisissez-en un autre.",
    created: (fullAddress: string, chatNote: string, minutes: number) =>
      `✅ Alias e-mail créé !\n\n📧 <code>${fullAddress}</code>${chatNote}\n\n⏳ Pendant ${minutes} minutes, l'adresse accepte un e-mail de n'importe quel expéditeur vérifié. Envoyez-en un, ou lancez l'inscription pour laquelle vous avez besoin de l'adresse : sous l'e-mail, vous pourrez autoriser son expéditeur d'un seul geste.\n\nTout autre e-mail est rejeté tant que vous n'autorisez pas son expéditeur.`,
    deliveringTo: (chatTitle: string) => `\nLivraison vers : <b>${chatTitle}</b>`,
    aliasLimitReached: (used: number | undefined, limit: number, more: string) =>
      `📦 Limite du plan atteinte : ${used ?? limit}/${limit} alias utilisés. ${more}`,
    weeklyLimitReached: (limit: number, date: string, rules: string) =>
      `📦 Le plan gratuit permet ${limit} nouveaux alias en 7 jours, et vous les avez tous utilisés. Les alias supprimés comptent aussi. Vous pourrez créer le suivant le ${date}.\n\n${rules}`,
    cancelledToast: "Annulé.",
    invalidAllowFormat:
      "❌ Format invalide. Utilisez un domaine (ex. <code>github.com</code>) ou un e-mail (ex. <code>user@example.com</code>).",
  },
  aliasDemo: {
    copy: "📋 Copier l’adresse",
    show: "📨 Voir un exemple",
    subject: "Exemple · Votre premier e-mail",
    body: "Voici à quoi ressemble un e-mail transféré sur Telegram. Cet exemple ne vérifie pas la livraison et ne compte pas comme premier e-mail.",
    privacy:
      "🔒 Exemple · Le mode privé est activé. À chaque e-mail, vous recevrez une courte notification avec un lien à usage unique. Cet exemple ne vérifie pas la livraison.",
    unavailable: "Cet exemple n’est plus disponible.",
    failed: "Impossible de confirmer l’envoi de l’exemple. Réessayez dans un instant.",
  },
  firstMail: {
    acceptButton: "📨 Accepter le premier e-mail",
    nameSenderButton: "✍️ Saisir un expéditeur",
    waitAgainButton: (minutes: number) => `🔄 Attendre encore ${minutes} minutes`,
    notActive: "Cet alias est en pause ou supprimé.",
    waitingToast: (minutes: number) => `J'attends ${minutes} minutes.`,
    waiting: (address: string, minutes: number, where: string) =>
      `⏳ Pendant ${minutes} minutes, le premier e-mail envoyé à <code>${address}</code> passe, quel que soit l'expéditeur. Un e-mail qui échoue à la vérification de l'expéditeur (DKIM/DMARC) reste rejeté.\n\nEnvoyez-en un vous-même, ou lancez l'inscription pour laquelle vous avez besoin de l'adresse. L'e-mail arrivera dans ${where}, avec un bouton pour autoriser son expéditeur.`,
    offer: (address: string, sender: string) =>
      `C'est le premier e-mail reçu à <code>${address}</code>. Autoriser <b>${sender}</b> ? Sinon, son prochain e-mail sera rejeté.`,
  },
  senderIntent: {
    question: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nQui écrira à cette adresse ? Dès que vous ajoutez un expéditeur, seuls ceux que vous autorisez peuvent y écrire.`,
    ownButton: "✉️ Ma propre adresse",
    gmailButton: "↪️ Transfert Gmail",
    appButton: "🌐 Un service ou une appli",
    backButton: "‹ Retour",
    addSenderButton: "➕ Ajouter un expéditeur",
    ownPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nEnvoyez l'adresse depuis laquelle vous écrirez, par exemple <code>name@proton.me</code>.`,
    gmailPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nEnvoyez votre adresse Gmail. Je l'autoriserai, ainsi que google.com, d'où Gmail envoie le code de confirmation du transfert.`,
    appPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nEnvoyez le domaine d'où vient le courrier, par exemple <code>github.com</code>, ou une adresse exacte. Une règle porte sur l'adresse de la ligne From (De) de l'e-mail.`,
    aliasChat: "le chat de cet alias",
    thisChat: "ce chat",
    invalidEmail: "❌ Envoyez une seule adresse e-mail, par exemple <code>name@example.com</code>.",
    ownSaved: (address: string, sender: string, where: string) =>
      `✅ Le courrier de <b>${sender}</b> peut maintenant atteindre <code>${address}</code>.\n\nEnvoyez un test depuis ${sender} à cette adresse. Il arrivera dans ${where}.`,
    gmailSaved: (address: string, sender: string, where: string) =>
      `✅ Autorisés : <b>${sender}</b> et google.com.\n\n1. Dans Gmail, ouvrez Paramètres → Transfert et POP/IMAP et ajoutez <code>${address}</code>. Le code de confirmation arrivera dans ${where}.\n2. Un e-mail transféré garde son expéditeur d'origine. Autorisez chaque expéditeur que vous transférez, par exemple github.com, avec ➕ Ajouter un expéditeur.\n\nPour vérifier maintenant, envoyez un e-mail depuis ${sender} à <code>${address}</code>.`,
    appSaved: (address: string, sender: string, where: string) =>
      `✅ Le courrier de <b>${sender}</b> peut maintenant atteindre <code>${address}</code>. Il arrivera dans ${where}.`,
  },
  activationNudge: {
    noRules: (address: string) =>
      `Aucun e-mail n'est encore arrivé à <code>${address}</code>. Cette adresse rejette tout le courrier tant que vous n'autorisez pas d'expéditeur. Le plus rapide : acceptez le premier e-mail, puis autorisez son expéditeur d'un seul geste.`,
    withRules: (address: string, where: string) =>
      `Aucun e-mail n'est encore arrivé à <code>${address}</code>. Pour vérifier que tout fonctionne, envoyez un test depuis une adresse autorisée. Il arrivera dans ${where}.`,
  },
  deadRouteNotice: {
    topicDeleted: (address: string, chat: string) =>
      `<code>${address}</code> est en pause. Le sujet où il livrait (${chat}) n'existe plus.\n\nL'e-mail qui vient d'arriver n'a pas pu être livré, pas plus que ceux qui attendaient une nouvelle tentative. Les nouveaux e-mails sont rejetés et leurs expéditeurs en sont avertis.\n\nPour recevoir à nouveau du courrier, touchez ⚙️ Gérer l'alias et choisissez « 📤 Livrer dans « Général » » ou « 📦 Déplacer vers une autre discussion ». Pour un autre sujet, envoyez-y /listemail et ouvrez l'alias depuis ce sujet. Touchez ensuite « ▶️ Reprendre ».`,
    chatUnreachable: (address: string, chat: string) =>
      `<code>${address}</code> est en pause. Je n'ai plus accès à la discussion où il livrait (${chat}) : j'en ai été retiré ou elle a été supprimée.\n\nL'e-mail qui vient d'arriver n'a pas pu être livré, pas plus que ceux qui attendaient une nouvelle tentative. Les nouveaux e-mails sont rejetés et leurs expéditeurs en sont avertis.\n\nPour recevoir à nouveau du courrier, touchez ⚙️ Gérer l'alias et choisissez « 📦 Déplacer vers une autre discussion », ou ajoutez-moi de nouveau à l'ancienne. Touchez ensuite « ▶️ Reprendre » dans le menu de l'alias. Vous le trouverez aussi avec /listemail.`,
  },
  listemail: {
    noAliasesForChat: "📭 Aucun alias pour ce chat.\n\nCréez-en un avec /newemail <name>",
    noAliases: "📭 Aucun alias pour le moment.\n\nUtilisez /start pour en créer un.",
    aliasesForChat: (count: number) => `📬 Alias de ce chat (${count}) :`,
    allAliases: (count: number) => `📬 Tous vos alias (${count}) :`,
    manageHint: "<i>Tapez un alias ci-dessous pour le gérer.</i>",
    orphanHeader: "<b>⚠️ Discussion inaccessible</b>",
    orphanHint:
      "<i>Le bot n'est plus dans la discussion où ce courrier est livré. Vous pouvez déplacer ces alias ailleurs ou les supprimer pour libérer le nom.</i>",
    orphanButton: (localPart: string) => `⚠️ ${localPart}`,
    orphanMenuHeader: (address: string) =>
      `⚠️ <code>${address}</code>\n\nSa discussion n'est plus accessible, le courrier ne peut donc pas être livré. Déplacez-le vers une autre discussion, ou supprimez-le pour libérer le nom.`,
    orphanUnavailable: "Cet alias est de nouveau accessible — ouvrez-le depuis la liste.",
  },
  aliasMenu: {
    createFirstButton: "📧 Créer le premier e-mail",
    emptyHeader: (chatTitle: string) => `📭 <b>${chatTitle}</b>\n\nAucun alias pour le moment.`,
    listHeader: (chatTitle: string, count: number) =>
      `📬 <b>${chatTitle}</b> — ${count} alias\n\nTapez un alias pour le gérer.`,
    statusActive: "actif",
    statusPaused: "en pause",
    statusNoSender: "aucun expéditeur autorisé pour l’instant",
    statusDeleted: "supprimé",
    allowRulesHeader: "<b>Allow rules :</b>",
    allowRulesEmpty: "⚠️ Aucune — tout le courrier est rejeté",
    allowRulesWaiting: "⏳ Aucune pour l'instant — en attente du premier e-mail",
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
        `Statut : ${params.statusIcon} ${params.statusText}\n` +
        `Rendu : <code>${params.renderMode}</code>\n` +
        `Privacy mode : <code>${params.privacyOn ? "on" : "off"}</code>\n` +
        `Body dedup : <code>${params.bodyDedupOn ? "on" : "off"}</code>\n\n` +
        `<b>Allow rules :</b>\n${params.rulesText}`
      );
    },
    pauseButton: "⏸ Mettre en pause",
    resumeButton: "▶️ Reprendre",
    deleteButton: "🗑 Supprimer",
    allowRulesButton: "📋 Allow rules",
    settingsButton: "⚙️ Paramètres",
    editLabelButton: "✏️ Modifier l'étiquette",
    clearLabelButton: "🧹 Retirer l'étiquette",
    setLabelButton: "🏷️ Ajouter une étiquette",
    backButton: "⬅️ Retour",
    deleteConfirmHeader: (address: string) =>
      `⚠️ Supprimer cet alias e-mail ?\n\n📧 <code>${address}</code>\n\nLes e-mails futurs vers cette adresse seront rejetés.`,
    moveButton: "📦 Déplacer vers une autre discussion",
    moveToOwnDm: "👤 Ma discussion privée avec le bot",
    moveOwnDmTitle: "votre discussion privée",
    movePickerHeader: (address: string) =>
      `📦 Déplacer <code>${address}</code>\n\nChoisissez où le courrier doit arriver désormais. L'adresse elle-même ne change pas.`,
    moveNoTargets: (address: string) =>
      `📦 Déplacer <code>${address}</code>\n\nAucune autre discussion disponible. Ajoutez le bot à un groupe ou canal que vous administrez, puis réessayez.`,
    movePickerSentToDm: (address: string) =>
      `📦 Déplacer <code>${address}</code>\n\nJe vous ai envoyé la liste des chats en privé, pour que ce groupe ne la voie pas.`,
    movePickerDmBlocked: (address: string, bot: string | null) =>
      `📦 Déplacer <code>${address}</code>\n\nLa liste de vos chats n'est affichée qu'en privé. Ouvrez ${bot ?? "un chat privé avec moi"}, appuyez sur Démarrer, puis touchez de nouveau Déplacer ici.`,
    moveConfirmHeader: (address: string, target: string) =>
      `📦 Déplacer <code>${address}</code> vers <b>${target}</b> ?\n\nLe courrier suivant y arrivera. Un forum commence dans « Général » ; vous pourrez l'envoyer vers un sujet précis ensuite.`,
    topicHowTo: `💡 <b>Forum avec sujets ?</b> Le courrier arrive dans « Général ». Pour livrer vers un sujet précis : ouvrez ce sujet, envoyez-y <code>/listemail</code>, touchez l'alias, puis touchez « 📌 Livrer dans ce sujet ».`,
    moveConfirmYes: "📦 Oui, déplacer",
    moveConfirmCancel: "⬅️ Annuler",
    moveDone: (address: string, target: string) =>
      `✅ <code>${address}</code> est maintenant livré vers <b>${target}</b>.`,
    moveDeniedToast: "⛔ Vous ne pouvez plus gérer cet alias.",
    moveDenied: (reason: string) => {
      const detail: Record<string, string> = {
        actor_not_admin: "Vous n'êtes pas administrateur de cette discussion.",
        not_admin: "Le bot doit être administrateur de ce canal.",
        cannot_post: "Le bot ne peut pas publier de messages dans ce canal.",
        not_member: "Le bot n'est pas membre de cette discussion.",
        cannot_send: "Le bot n'est pas autorisé à y envoyer des messages.",
        foreign_dm: "Le courrier ne peut être déplacé que vers votre propre discussion privée.",
        dm_not_here:
          "Ouvrez d'abord cet alias depuis notre discussion privée, puis déplacez-le — ainsi je sais que je peux vous joindre.",
        probe_failed: "Impossible de vérifier cette discussion pour le moment. Réessayez bientôt.",
        chat_migrated:
          "Cette discussion vient d'être convertie en supergroupe, son adresse a donc changé. Rouvrez le menu de déplacement pour la sélectionner à nouveau.",
      };
      return `⛔ Déplacement annulé.\n\n${detail[reason] ?? "Cette discussion ne peut pas recevoir de courrier."}`;
    },
    topicButton: "📌 Livrer dans ce sujet",
    topicGeneralButton: "📤 Livrer dans « Général »",
    topicSet: "✅ Le courrier de cet alias arrive maintenant dans ce sujet.",
    topicCleared: "✅ Le courrier de cet alias arrive maintenant dans « Général ».",
    deleteConfirmYes: "🗑 Oui, supprimer",
    deleteConfirmCancel: "⬅️ Conserver l'alias",
  },
  allowRulesMenu: {
    addRuleButton: "➕ Ajouter une règle",
    backButton: "⬅️ Retour",
    headerEmpty: (address: string, waiting: boolean) =>
      `📋 <b>${address}</b> — Allow Rules\n\n${waiting ? "⏳ Aucune règle pour l'instant — en attente du premier e-mail." : "⚠️ Aucune règle — tout le courrier est rejeté."}\n\nAjoutez le domaine ou l'e-mail de la ligne From (De) du courrier attendu. Transfert depuis Gmail ? Autorisez d'abord google.com pour le code de confirmation.`,
    headerWithRules: (address: string, count: number) =>
      `📋 <b>${address}</b> — ${count} ${count <= 1 ? "allow rule" : "allow rules"}\n\nTapez ❌ pour supprimer une règle.`,
  },
  aliasResolver: {
    ambiguous: (input: string) =>
      `❌ L'alias <code>${input}</code> correspond à plusieurs inbox. Utilisez l'adresse complète (name@domain.tld) pour lever l'ambiguïté.`,
    forbidden: "⛔ Accès refusé.",
    notFoundDm: (input: string) =>
      `❌ Alias <code>${input}</code> introuvable. Voir /listemail pour vos alias.`,
    notFoundGroup: (input: string) =>
      `❌ Alias <code>${input}</code> introuvable dans ce chat. Voir /listemail.`,
  },
  aliasActions: {
    deleteUsage: "Usage : /deleteemail <alias-name>",
    deleted: (address: string) =>
      `🗑 Alias <code>${address}</code> supprimé. Les e-mails futurs seront rejetés.`,
    pauseUsage: "Usage : /pauseemail <alias-name>",
    alreadyPaused: (address: string) => `⏸ L'alias <code>${address}</code> est déjà en pause.`,
    paused: (address: string) =>
      `⏸ Alias <code>${address}</code> mis en pause. Les e-mails seront rejetés jusqu'à reprise.`,
    resumeUsage: "Usage : /resumeemail <alias-name>",
    alreadyActive: (address: string) => `✅ L'alias <code>${address}</code> est déjà actif.`,
    resumed: (address: string) =>
      `▶️ Alias <code>${address}</code> repris. Les e-mails seront à nouveau délivrés.`,
    resumedNoRules: (address: string) =>
      `▶️ Alias <code>${address}</code> repris. Cette adresse rejette tout le courrier tant que vous n'autorisez pas d'expéditeur. Le plus rapide : acceptez le premier e-mail, puis autorisez son expéditeur d'un seul geste.`,
    pausedToast: "En pause.",
    resumedToast: "Repris.",
    deletedToast: "Supprimé.",
    keptToast: "Conservé.",
    routingChanged:
      "⚠️ Cet alias a changé pendant que vous décidiez — il a peut-être été déplacé vers une autre discussion. Aucune action n'a été effectuée. Rouvrez-le pour voir son état actuel.",
    cancelledToast: "Annulé.",
  },
  settingsCommand: {
    usage: [
      "Usage : /settings <alias-name> [plaintext|html]",
      "Usage : /settings <alias-name> dedup <on|off>",
      "Usage : /settings <alias-name> privacy <on|off>",
      "Usage : /settings notices <on|off>",
    ].join("\n"),
    renderModeSet: (address: string, mode: string, guidance: string) =>
      `✅ Mode de rendu pour <code>${address}</code> défini sur <b>${mode}</b>.\n${guidance}`,
    bodyDedupSet: (address: string, on: boolean, guidance: string) =>
      `✅ Body dedup pour <code>${address}</code> défini sur <b>${on ? "on" : "off"}</b>.\n${guidance}`,
    privacySet: (address: string, on: boolean, guidance: string) =>
      `✅ Privacy mode pour <code>${address}</code> défini sur <b>${on ? "on" : "off"}</b>.\n${guidance}`,
    header: (address: string) => `⚙️ Paramètres pour <code>${address}</code>`,
    renderModeLine: (mode: string) => `Mode de rendu : <b>${mode}</b>`,
    privacyLine: (on: boolean) => `Privacy mode : <b>${on ? "on" : "off"}</b>`,
    bodyDedupLine: (on: boolean) => `Body dedup : <b>${on ? "on" : "off"}</b>`,
    privacyButton: "Privacy",
    bodyDedupButton: "Dedup",
    backButton: "⬅️ Retour",
    invalidModeToast: "Mode invalide",
    modeSetToast: (mode: string) => `✅ Mode défini : ${mode}`,
    bodyDedupToast: (on: boolean) => `Body dedup ${on ? "activé" : "désactivé"}`,
    privacyToast: (on: boolean) => `Privacy mode ${on ? "activé" : "désactivé"}`,
    accountHeader: "<b>Compte</b>",
    rejectionNoticesLine: (on: boolean) =>
      `Notifications sur les expéditeurs rejetés : <b>${on ? "on" : "off"}</b>`,
    rejectionNoticesGuidance:
      "Quand un alias qui reçoit déjà du courrier rejette un expéditeur, le bot vous prévient dans ce chat, au plus 3 fois par jour.",
    rejectionNoticesButton: "Notifications sur les expéditeurs rejetés",
    rejectionNoticesSet: (on: boolean) =>
      `✅ Notifications sur les expéditeurs rejetés définies sur <b>${on ? "on" : "off"}</b>.`,
    rejectionNoticesToast: (on: boolean) =>
      `Notifications sur les expéditeurs rejetés ${on ? "activées" : "désactivées"}`,
  },
  allowCommand: {
    usage: `Usage :
  /allow add <alias_or_address> <email_or_domain>
  /allow remove <alias_or_address> <email_or_domain>
  /allow list <alias_or_address>

Exemples :
  /allow add alerts-ab12cd@example.com github.com
  /allow add alerts-ab12cd user@example.com
  /allow list alerts-ab12cd`,
    aliasNotFound: (alias: string) => `❌ Alias <code>${alias}</code> introuvable.`,
    listEmpty: (alias: string, waiting: boolean) =>
      `📋 Aucune allow rule pour <code>${alias}</code>.\n\n${waiting ? "L'alias attend son premier e-mail." : "Tout le courrier est actuellement rejeté."}`,
    listHeader: (alias: string, lines: string) =>
      `📋 Allow rules pour <code>${alias}</code> :\n\n${lines}`,
    removed: (alias: string, value: string) =>
      `✅ Allow rule retirée pour <code>${alias}</code> : ${value}`,
    removeNotFound: (alias: string, value: string) =>
      `ℹ️ Aucune allow rule ${value} pour <code>${alias}</code>.`,
    resendHint:
      "Un e-mail pour cet alias a été rejeté récemment et n'a pas été conservé. S'il venait de cet expéditeur, demandez-lui de le renvoyer.",
    retryHint: "Envoyez la nouvelle valeur ici.",
    invalidFormat:
      "❌ Format invalide. Utilisez un domaine (ex. <code>github.com</code>) ou un e-mail (ex. <code>user@example.com</code>).",
    alreadyExists: (address: string, icon: string, value: string) =>
      `ℹ️ L'allow rule existe déjà pour <code>${address}</code> : ${icon} ${value}`,
    added: (address: string, icon: string, value: string) =>
      `✅ Allow rule ajoutée pour <code>${address}</code> : ${icon} ${value}`,
    subscriptionInactive: (address: string) =>
      `⛔ <code>${address}</code> n'est pas attaché à un compte hosted actif.`,
    limitReached: (address: string, used: number | undefined, limit: number, more: string) =>
      `📦 Limite du plan atteinte pour <code>${address}</code> : ${used ?? limit}/${limit} allow rules utilisées. ${more}`,
    createUnavailable:
      "❌ La création d'allow rules n'est pas disponible pour le moment. Réessayez plus tard.",
    addRulePrompt: (fullAddress: string) =>
      `📋 Ajouter une allow rule pour <code>${fullAddress}</code>\n\nUne règle porte sur l'adresse de la ligne From (De) de l'e-mail. Une règle de domaine couvre uniquement ce domaine exact : <code>github.com</code> ne couvre pas <code>mail.github.com</code>. Tapez un choix rapide, ou envoyez un domaine (ex. <code>github.com</code>) ou e-mail (ex. <code>user@example.com</code>).`,
    addingToast: "Ajout en cours…",
    removedToast: "Règle retirée.",
  },
  label: {
    usage: "Usage : /label <alias-name> <text>\n• Pour effacer : /label <alias-name> --clear",
    cleared: (address: string) => `🧹 Étiquette retirée pour <code>${address}</code>.`,
    tooLong: "❌ Étiquette trop longue. Maximum 64 caractères.",
    setSuccess: (label: string, address: string) =>
      `🏷️ Étiquette définie : <b>${label}</b> · <code>${address}</code>`,
    prompt: (address: string, currentLabel: string | null) => {
      const current = currentLabel ? `\n\nÉtiquette actuelle : <b>${currentLabel}</b>` : "";
      return `🏷️ Définir une étiquette pour <code>${address}</code>${current}\n\nEnvoyez la nouvelle étiquette (max. 64 caractères), ou tapez Annuler.`;
    },
    cancelButton: "✖ Annuler",
    clearedToast: "Étiquette retirée.",
    cancelledToast: "Annulé.",
    emptyInput: "❌ L'étiquette ne peut pas être vide. Réessayez ou tapez Annuler.",
  },
  billingCommands: {
    planSelfHosted:
      "ℹ️ La facturation n'est pas activée en mode self-hosted. /plan n'est disponible que sur le service hosted.",
    usageSelfHosted:
      "ℹ️ La facturation n'est pas activée en mode self-hosted. /usage n'est disponible que sur le service hosted.",
    billingSelfHosted:
      "ℹ️ La facturation n'est pas activée en mode self-hosted. /billing n'est disponible que sur le service hosted.",
    usageUnavailable:
      "❌ Les données d'usage sont temporairement indisponibles. Réessayez sous peu.",
    billingUnavailable:
      "❌ Les données de facturation sont temporairement indisponibles. Réessayez sous peu.",
    manualBilling: (contact: string) =>
      `ℹ️ Les paiements self-serve sont indisponibles pour votre compte.\n\n` +
      `Votre plan est géré personnellement par l'opérateur — contactez ${contact} pour mettre à niveau, renouveler, annuler ou pour toute question de facturation.`,
    manualBillingDonation: (contact: string) =>
      `ℹ️ Cette instance fonctionne sur un modèle de dons — aucun abonnement n'y est vendu.\n\n` +
      `Besoin de limites plus élevées ? Écrivez à ${contact} pour discuter de votre cas.\n` +
      `Si le bot vous est utile, vous pouvez soutenir le projet avec /donate — les dons sont des cadeaux, pas un paiement pour un service.`,
  },
  donate: {
    title: "☕ Soutenir le projet",
    body: "Ce bot est gratuit et maintenu comme un projet personnel.\nS'il vous est utile, un petit don aide à garder les lumières allumées.\n\nLes dons sont des cadeaux, pas un paiement pour un service — aucun avantage n'est lié à un don.",
    button: "💛 Faire un don",
    unavailable: "ℹ️ Les dons ne sont pas configurés sur cette instance.",
  },
  privacy: {
    text: (supportContact: string | null, policyUrl: string | null) =>
      `<b>🔒 Confidentialité</b>

Ce bot ne stocke que les données nécessaires pour livrer vos e-mails sur Telegram :

• <b>Compte Telegram :</b> votre id, nom d'utilisateur et code de langue
• <b>Chats :</b> ids et titres des chats où le bot est installé
• <b>Alias :</b> adresses e-mail créées et leurs réglages
• <b>Journaux de livraison :</b> métadonnées des e-mails (expéditeur, sujet, horodatages, taille) pour quotas et rétention
• <b>Facturation :</b> plan, statut d'abonnement, références de paiement (le cas échéant)
• <b>Avis de rejet :</b> quand un e-mail est renvoyé faute d'allow rule correspondante, le domaine de l'expéditeur est conservé jusqu'à 7 jours pour proposer une autorisation en un geste
• <b>Rappel :</b> quand le rappel unique indiquant qu'aucun e-mail n'est encore arrivé à votre premier alias a été envoyé

Les corps d'e-mails et pièces jointes sont conservés selon la durée de votre plan, puis purgés.

<b>Vos droits</b>
• <b>Accès / export :</b> exécutez /export_me pour télécharger une copie JSON de vos données
• <b>Effacement :</b> exécutez /delete_me
• <b>Retrait du consentement :</b> cessez d'utiliser le bot et exécutez /delete_me

${policyUrl ? `Politique complète : ${policyUrl}\n` : ""}${supportContact ? `Contact : ${supportContact}` : ""}`.trim(),
  },
  deleteMe: {
    prompt: (aliasCount: number, deliveryCount: number, billingCount: number) =>
      `<b>⚠️ Supprimer toutes vos données ?</b>

Ceci supprimera définitivement :
• ${aliasCount} alias e-mail et règles d'autorisation associées
• ${deliveryCount} ${deliveryCount <= 1 ? "entrée" : "entrées"} de journal (incl. corps et pièces jointes stockés)
• ${billingCount} ${billingCount <= 1 ? "enregistrement" : "enregistrements"} de facturation
• Vos compteurs d'usage, domaines personnalisés et compte

Cette action est <b>irréversible</b>. Confirmez pour continuer.`,
    confirmButton: "🗑 Oui, tout supprimer",
    cancelButton: "✖ Annuler",
    activeSubscription: (contact: string) =>
      `⛔ Votre compte contient d'anciens enregistrements de facturation qui doivent être vérifiés par l'opérateur avant suppression. Écrivez à ${contact} pour les effacer, puis relancez /delete_me.`,
    success: "✅ Vos données ont été supprimées. Merci d'avoir utilisé le bot — au revoir 👋",
    cancelled: "Suppression annulée. Vos données sont inchangées.",
    failed: "❌ Échec de la suppression. Veuillez contacter l'opérateur.",
    partial:
      "⚠️ Votre compte et vos enregistrements en base ont été supprimés, mais certains fichiers d'e-mail stockés n'ont pas pu être supprimés ou vérifiés. Veuillez contacter l'opérateur pour terminer l'effacement.",
  },
  exportMe: {
    preparing: "⏳ Préparation de votre export… un instant.",
    caption:
      "Export de vos données (JSON). Les corps d'e-mails et le contenu des pièces jointes ne sont pas inclus — demandez-les à l'opérateur si besoin.",
    noData: "ℹ️ Rien à exporter — aucun enregistrement n'existe pour votre compte.",
    rateLimited: (retryAfterSeconds: number) =>
      `⏳ Veuillez patienter ${retryAfterSeconds} s avant de demander un nouvel export.`,
    tooLarge:
      "⚠️ Votre export est trop volumineux pour être envoyé via Telegram. Veuillez contacter l'opérateur pour le recevoir autrement.",
    failed: "❌ Échec de l'export. Veuillez réessayer ou contacter l'opérateur.",
  },
  botCommands: [
    { command: "start", description: "Démarrer" },
    { command: "newemail", description: "Créer un nouvel alias e-mail" },
    { command: "listemail", description: "Lister vos alias e-mail" },
    { command: "language", description: "Changer la langue du bot" },
    { command: "usage", description: "Usage de ce mois-ci" },
    { command: "donate", description: "Soutenir le projet" },
    { command: "privacy", description: "Politique de confidentialité" },
    { command: "export_me", description: "Télécharger une copie JSON de vos données" },
    { command: "delete_me", description: "Supprimer toutes vos données" },
    { command: "help", description: "Afficher l'aide" },
  ],
  usageSummary: {
    planTitle: "<b>📦 Plan</b>",
    name: "Nom",
    status: "Statut",
    renewsEnds: "Renouvellement/fin",
    limits: "<b>Limites</b>",
    aliases: "Alias",
    allowRules: "Allow rules",
    acceptedEmailsMonth: "E-mails acceptés / mois",
    acceptedEmailsHourPerAlias: "E-mails acceptés / heure, par alias",
    egressMonth: "Egress / mois",
    storage: "Stockage",
    maxMessageSize: "Taille max. d'un message",
    retention: "Rétention",
    days: "jours",
    customDomains: "Domaines personnalisés",
    usageTitle: (month: string) => `<b>📊 Usage — ${month}</b>`,
    plan: "Plan",
    inboundThisMonth: "<b>Courrier entrant ce mois-ci</b>",
    acceptedBillable: "Accepté (compte dans la limite mensuelle)",
    rejected: "Rejeté",
    deliveredTelegram: "Livré à Telegram",
    telegramFailures: "Échecs de livraison Telegram",
    pendingRetrying: "En attente / retrying",
    billableNote:
      "<i>Note : les échecs de livraison Telegram et les messages en attente comptent quand même dans votre limite mensuelle car l'e-mail a été accepté en traitement.</i>",
    bandwidthStorage: "<b>Bande passante et stockage</b>",
    egress: "Egress",
    account: "<b>Compte</b>",
    billingTitle: "<b>💳 Facturation</b>",
    accountName: "Compte",
    thisMonth: (month: string) => `<b>Ce mois-ci — ${month}</b>`,
  },
  activationNotice: {
    bouncedFromDomain: (address: string, domain: string) =>
      `Un e-mail pour <code>${address}</code> venant de <code>${domain}</code> a été renvoyé : aucune allow rule ne lui correspond. Une règle porte sur l'adresse de la ligne From (De) de l'e-mail.`,
    bouncedNoSender: (address: string) =>
      `Un e-mail pour <code>${address}</code> a été renvoyé : aucune allow rule ne correspond à son expéditeur.`,
    bouncedNoRules: (address: string) =>
      `Un e-mail pour <code>${address}</code> a été renvoyé : cet alias n'a encore aucune allow rule.`,
    allowDomainButton: (domain: string) => `Autoriser ${domain}`,
    added: (address: string, domain: string) =>
      `Allow rule ajoutée pour <code>${address}</code> : <code>${domain}</code>. Elle autorise toutes les adresses de <code>${domain}</code>.`,
    alreadyAllowed: (address: string, domain: string) =>
      `<code>${address}</code> a déjà une allow rule pour <code>${domain}</code>. Elle autorise toutes les adresses de <code>${domain}</code>.`,
    expired: "Ce bouton a expiré.",
    ruleLimit: (address: string, domain: string, limit: number) =>
      `Impossible d'autoriser <code>${domain}</code> pour <code>${address}</code> : la limite de ${limit} allow rules est atteinte.`,
    addFailed: (address: string, domain: string) =>
      `Impossible d'autoriser <code>${domain}</code> pour <code>${address}</code>.`,
    resendHint: "L'e-mail rejeté n'a pas été conservé. Demandez à l'expéditeur de le renvoyer.",
    tryAgainToast: "Impossible d'ajouter la règle. Réessayez.",
  },
  rejectionNotice: {
    rejectedFromDomain: (address: string, domain: string) =>
      `Un e-mail de <code>${domain}</code> pour <code>${address}</code> a été rejeté : cet expéditeur n'est pas autorisé. Le message n'a pas été conservé.`,
    rejectedNoSender: (address: string) =>
      `Un e-mail pour <code>${address}</code> a été rejeté : son expéditeur n'est pas autorisé. Le message n'a pas été conservé.`,
    turnOffButton: "Désactiver ces notifications",
    turnedOffToast:
      "Les notifications sur les expéditeurs rejetés sont désactivées. Réactivez-les dans /settings.",
  },
  quotaNotice: {
    higherLimitsContact: (contact: string) =>
      `Besoin de limites plus élevées ? Écrivez à ${contact}.`,
    monthlyEmailLimit: (planName: string, limit: number, higherLimits: string) =>
      `⚠️ <b>Votre boîte a atteint la limite mensuelle du plan ${planName} : ${limit} e-mails.</b>\n` +
      `Les nouveaux e-mails entrants sont renvoyés aux expéditeurs jusqu'à la remise à zéro le 1er du mois.\n` +
      `Utilisez /usage pour consulter ce mois-ci.\n` +
      higherLimits,
    storageLimit: (planName: string, higherLimits: string) =>
      `⚠️ <b>Votre stockage sur le plan ${planName} est plein.</b>\n` +
      `Les nouveaux e-mails entrants sont renvoyés aux expéditeurs.\n` +
      `Les e-mails et pièces jointes stockés sont supprimés automatiquement à la fin de leur durée de conservation.\n` +
      higherLimits,
    subscriptionInactive: () =>
      `⚠️ <b>Votre abonnement est inactif, les e-mails entrants sont donc renvoyés.</b>\n` +
      `Utilisez /billing pour vérifier l'état de votre plan.`,
    approachingMonthlyLimit: (
      planName: string,
      used: number,
      limit: number,
      higherLimits: string,
    ) =>
      `⏳ <b>Vous avez utilisé ${used} des ${limit} e-mails mensuels du plan ${planName}.</b>\n` +
      `Une fois la limite atteinte, les nouveaux e-mails seront renvoyés aux expéditeurs jusqu'à la remise à zéro le 1er du mois.\n` +
      `Utilisez /usage pour les détails.\n` +
      higherLimits,
  },
} as const;
