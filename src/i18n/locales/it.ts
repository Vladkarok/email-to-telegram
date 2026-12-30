export const it = {
  localeName: "Italiano",
  language: {
    choose: "<b>Lingua</b>\n\nScegli la lingua dei messaggi del bot.",
    current: (name: string) => `Lingua attuale: <b>${name}</b>`,
    saved: (name: string) => `Lingua impostata su ${name}.`,
    unavailable:
      "La selezione della lingua è temporaneamente non disponibile in attesa della migrazione del database.",
    buttonEnglish: "English",
    buttonUkrainian: "Українська",
    buttonFrench: "Français",
    buttonItalian: "Italiano",
    closeButton: "✖ Chiudi",
    invalidLanguage: "Lingua non valida.",
  },
  common: {
    groupReplyHint: "Invia la risposta rispondendo a questo messaggio.",
    accessDenied: "⛔ Accesso negato.",
    tooManyRequests: "⚠️ Troppe richieste. Per favore, rallenta.",
    hostedAccountInactive:
      "⛔ Il tuo account hosted non è pronto per la creazione di alias al momento.",
    aliasCreationUnavailable:
      "❌ La creazione di alias non è disponibile al momento. Riprova più tardi.",
    noHostedAccount: "❌ Nessun account hosted trovato. Usa /start per crearne uno.",
    aliasNotFound: "❌ Alias non trovato.",
    aliasNotFoundShort: "Alias non trovato.",
    chatNotFoundShort: "Chat non trovata.",
    ruleNotFoundShort: "Regola non trovata.",
    closeButton: "✖ Chiudi",
    acceptableUse: (url: string) => `<a href="${url}">Regole d'uso</a> (in inglese)`,
    languageHint:
      "🌐 Disponibile anche in English, Українська, Français — usa /language per cambiare.",
  },
  start: {
    openDmButton: "💬 Apri chat privata",
    privateChatRedirect: "Gestisci gli alias email nella nostra chat privata 👇",
    dmTitle: (name: string) => `${name} (DM)`,
    privacyDisclaimer:
      "ℹ️ Usando questo bot accetti il trattamento dei dati. /privacy — informativa, /delete_me — elimina tutti i tuoi dati.",
    firstRunWelcome:
      "Benvenuto! Creo indirizzi email per te. La posta inviata a questi indirizzi arriva in questa chat.\n\nPer usarmi in un gruppo, aggiungimi al gruppo e invia /newemail.",
    createFirstButton: "📧 Crea il mio primo indirizzo",
  },
  chatMenu: {
    welcomePrefix: "👋 Benvenuto! Tutti gli alias email si gestiscono qui.\n\n",
    noChats:
      "Nessuna chat registrata al momento.\n\nAggiungimi a un gruppo per gestire gli alias email, o usami qui in DM.",
    noChatsEdit:
      "Nessuna chat registrata al momento.\n\nAggiungimi a un gruppo per gestire gli alias email.",
    selectChat: "Scegli una chat da gestire:",
    planFooter: (planName: string, used: number, limit: number) =>
      `Piano: ${planName} | ${used}/${limit} alias usati`,
    newEmailButton: "📧 Nuova email",
    listEmailsButton: "📋 Elenco email",
    backButton: "⬅️ Indietro",
    managing: (chatTitle: string) => `Gestione: <b>${chatTitle}</b>`,
  },
  freeText: {
    hint: "Non so cosa fare con questo messaggio. Usa i pulsanti qui sotto o invia /help per vedere tutti i comandi.",
    allChatsButton: "👥 Tutte le chat",
  },
  help: {
    support: (contact: string, issuesUrl: string) =>
      `Problemi o idee? Scrivi a ${contact} oppure apri una issue: ${issuesUrl}`,
    billingManual: `<b>Piano e utilizzo</b>
/billing — piano e stato delle quote dell'account
/plan — mostra il piano attuale e i limiti
/usage — mostra i contatori accettati/consegnati/falliti/rifiutati del mese e le quote`,
    text: (billingSection: string, settingsHelp: string, safetyNotes: string) => `<b>📖 Aiuto</b>

<b>Menu</b>
/start — apri il menu di gestione
/language — scegli la lingua del bot

<b>Alias</b>
/newemail — crea un nuovo alias email
/newemail &lt;alias&gt; — creane uno subito con un nome specifico
/listemail — elenca tutti i tuoi alias
/pauseemail &lt;alias&gt; — metti in pausa un alias
/resumeemail &lt;alias&gt; — riprendi un alias in pausa
/deleteemail &lt;alias&gt; — elimina un alias
/settings &lt;alias&gt; — cambia render mode, body dedup o privacy mode
/settings notices on|off — avvisi sui mittenti respinti

${settingsHelp}

<b>Allow rules</b>
Un'allow rule permette a un mittente di consegnare posta a un alias. Una regola confronta l'indirizzo nella riga From (Da); l'inoltro automatico di Gmail mantiene il mittente originale.
/allow list &lt;alias&gt;
/allow add &lt;alias&gt; &lt;email_or_domain&gt;
/allow remove &lt;alias&gt; &lt;email_or_domain&gt;
${billingSection}
<b>Privacy &amp; dati</b>
/privacy — visualizza l'informativa sulla privacy
/export_me — esporta i tuoi dati (GDPR)
/delete_me — elimina il tuo account e i dati

/donate — supporta il progetto
/help — mostra questo messaggio

${safetyNotes}

💡 Dopo aver creato un alias, autorizza un mittente. Senza allow rule accetta al massimo la sua prima email.`,
  },
  renderGuidance: {
    plaintextGuidance:
      "Plaintext: invia il testo senza formattazione. La firma e il messaggio citato alla fine di una risposta vengono omessi; una nota indica quante righe citate sono nascoste.",
    htmlGuidance:
      "HTML: usa la barra di formattazione del tuo client di posta. Non scrivere tag HTML grezzi.",
    bodyDedupOn:
      "Body dedup: attivo. Le email future con lo stesso corpo possono essere soppresse per questo alias. I duplicati Message-ID restano bloccati se l'header è presente.",
    bodyDedupOff:
      "Body dedup: disattivo. Le notifiche ripetute con lo stesso corpo vengono comunque consegnate. Consigliato per alias di allarme. I duplicati Message-ID restano bloccati se l'header è presente.",
    privacyOn:
      "Privacy mode: attivo. Telegram riceve un avviso minimo e un link di anteprima nel browser. Il corpo dell'email resta fuori da Telegram, e i download degli allegati vengono generati solo dopo l'apertura dell'anteprima nel browser.",
    privacyOff:
      "Privacy mode: disattivo. Telegram riceve il corpo dell'email renderizzato e la gestione degli allegati consentita dalle impostazioni dell'alias.",
    renderModeHelp: [
      "<b>Render Mode</b>",
      "plaintext — invia il testo senza formattazione, senza la firma e il messaggio citato alla fine di una risposta",
      "html — usa i pulsanti di formattazione di Gmail o del client di posta, non tag <code>&lt;b&gt;</code> grezzi",
    ].join("\n"),
    bodyDedupHelp: [
      "<b>Body Dedup</b>",
      "I duplicati Message-ID restano bloccati se l'header è presente",
      "i nuovi alias hanno body dedup disattivo di default",
      "body dedup off — le notifiche ripetute con lo stesso corpo vengono comunque consegnate (consigliato per alias di allarme)",
      "body dedup on — le email future con lo stesso corpo possono essere soppresse per questo alias",
    ].join("\n"),
    privacyModeHelp: [
      "<b>Privacy Mode</b>",
      "privacy off — Telegram riceve il corpo dell'email renderizzato",
      "privacy on — Telegram riceve solo un avviso minimo e un link di anteprima nel browser",
      "aprire il link nel browser chiede un'ulteriore conferma prima di rivelare il corpo dell'email",
    ].join("\n"),
    safety: [
      "<b>Note di sicurezza</b>",
      "Usa questo strumento per avvisi operativi e inoltro pratico, non per segreti o dati regolamentati/riservati.",
      "Il contenuto della posta può essere visibile all'operatore del VPS, nei backup, ai membri della chat Telegram e a chiunque abbia accesso al bot o alla chat di destinazione.",
      "Non affidarti all'inoltro Telegram come unico canale life-safety o di paging.",
    ].join("\n"),
  },
  newemail: {
    autoNameButton: "⏭ Nome automatico",
    cancelButton: "✖ Annulla",
    customDomainButton: "✏️ Dominio personalizzato…",
    manageAliasButton: "⚙️ Gestisci alias",
    prompt: (chatTitle: string) =>
      `📧 Creazione alias per <b>${chatTitle}</b>\n\n` +
      "Invia un nome per l'alias (es. <code>alerts</code>), oppure tocca Nome automatico e ne sceglierò uno io.",
    nameTooLong: "❌ Nome troppo lungo. Massimo 32 caratteri.",
    invalidName:
      "❌ Nome non valido. Usa solo lettere latine, cifre, punti, trattini e underscore.",
    retryHint: "Invia qui il nuovo nome.",
    sharedDomainUnavailable:
      "⛔ Il tuo account hosted non è pronto per la creazione di alias al momento.",
    uniqueNameFailed: "❌ Impossibile generare un nome alias univoco. Provane uno diverso.",
    chatUnavailable:
      "❌ Questa chat non è al momento disponibile — potrebbe essere appena stata convertita in supergruppo. Riprova tra un istante.",
    nameTaken: "❌ Questo nome è già in uso. Provane uno diverso.",
    nameCooldown:
      "❌ Questo nome è stato eliminato di recente da un altro utente ed è temporaneamente non disponibile. Riprova più tardi o scegline un altro.",
    created: (fullAddress: string, chatNote: string, minutes: number) =>
      `✅ Alias email creato!\n\n📧 <code>${fullAddress}</code>${chatNote}\n\n⏳ Per ${minutes} minuti accetta una sola email da qualsiasi mittente verificato. Inviane una, oppure avvia l'iscrizione per cui ti serve l'indirizzo: sotto l'email potrai autorizzare il mittente con un tocco.\n\nOgni altra email viene rifiutata finché non ne autorizzi il mittente.`,
    deliveringTo: (chatTitle: string) => `\nConsegna a: <b>${chatTitle}</b>`,
    aliasLimitReached: (used: number | undefined, limit: number, more: string) =>
      `📦 Limite del piano raggiunto: ${used ?? limit}/${limit} alias usati. ${more}`,
    weeklyLimitReached: (limit: number, date: string, rules: string) =>
      `📦 Il piano gratuito consente ${limit} nuovi alias in 7 giorni e li hai usati tutti. Contano anche quelli eliminati. Potrai creare il prossimo il ${date}.\n\n${rules}`,
    cancelledToast: "Annullato.",
    invalidAllowFormat:
      "❌ Formato non valido. Usa un dominio (es. <code>github.com</code>) o un'email (es. <code>user@example.com</code>).",
  },
  aliasDemo: {
    copy: "📋 Copia indirizzo",
    show: "📨 Vedi esempio",
    subject: "Esempio · La tua prima email",
    body: "Ecco come appare un’email inoltrata su Telegram. Questo esempio non verifica la consegna e non conta come prima email.",
    privacy:
      "🔒 Esempio · La modalità privacy è attiva. Per ogni email riceverai una breve notifica con un link monouso. Questo esempio non verifica la consegna.",
    unavailable: "Questo esempio non è più disponibile.",
    failed: "Non ho potuto confermare l’invio dell’esempio. Riprova tra poco.",
  },
  firstMail: {
    acceptButton: "📨 Accetta la prima email",
    nameSenderButton: "✍️ Inserisci un mittente",
    waitAgainButton: (minutes: number) => `🔄 Aspetta altri ${minutes} minuti`,
    notActive: "Questo alias è in pausa o eliminato.",
    waitingToast: (minutes: number) => `Aspetto ${minutes} minuti.`,
    waiting: (address: string, minutes: number, where: string) =>
      `⏳ Per ${minutes} minuti la prima email inviata a <code>${address}</code> passa, chiunque la mandi. Un'email che non supera la verifica del mittente (DKIM/DMARC) viene comunque rifiutata.\n\nInviane una tu, oppure avvia l'iscrizione per cui ti serve l'indirizzo. L'email arriverà in ${where}, con un pulsante per autorizzare il mittente.`,
    offer: (address: string, sender: string) =>
      `È la prima email arrivata a <code>${address}</code>. Autorizzare <b>${sender}</b>? Finché non lo fai, la sua prossima email verrà rifiutata.`,
  },
  senderIntent: {
    question: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nChi scriverà a questo indirizzo? Quando aggiungi un mittente, possono scriverci solo quelli che autorizzi.`,
    ownButton: "✉️ Il mio indirizzo",
    gmailButton: "↪️ Inoltro da Gmail",
    appButton: "🌐 Un servizio o un'app",
    backButton: "‹ Indietro",
    addSenderButton: "➕ Aggiungi un mittente",
    ownPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nInvia l'indirizzo da cui scriverai, per esempio <code>name@proton.me</code>.`,
    gmailPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nInvia il tuo indirizzo Gmail. Autorizzerò quello e google.com, da cui Gmail invia il codice di conferma dell'inoltro.`,
    appPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nInvia il dominio da cui arriva la posta, per esempio <code>github.com</code>, oppure un indirizzo esatto. Una regola confronta l'indirizzo nella riga From (Da) dell'email.`,
    aliasChat: "chat dell'alias",
    thisChat: "questa chat",
    invalidEmail: "❌ Invia un solo indirizzo email, per esempio <code>name@example.com</code>.",
    ownSaved: (address: string, sender: string, where: string) =>
      `✅ La posta da <b>${sender}</b> ora può raggiungere <code>${address}</code>.\n\nInvia una prova da ${sender} a questo indirizzo. Arriverà in ${where}.`,
    gmailSaved: (address: string, sender: string, where: string) =>
      `✅ Autorizzati: <b>${sender}</b> e google.com.\n\n1. In Gmail apri Impostazioni → Inoltro e POP/IMAP e aggiungi <code>${address}</code>. Il codice di conferma arriverà in ${where}.\n2. L'email inoltrata mantiene il mittente originale. Autorizza ogni mittente che inoltri, per esempio github.com, con ➕ Aggiungi un mittente.\n\nPer una prova subito, invia un'email da ${sender} a <code>${address}</code>.`,
    appSaved: (address: string, sender: string, where: string) =>
      `✅ La posta da <b>${sender}</b> ora può raggiungere <code>${address}</code>. Arriverà in ${where}.`,
  },
  activationNudge: {
    noRules: (address: string) =>
      `Nessuna email è ancora arrivata a <code>${address}</code>. Questo indirizzo rifiuta tutta la posta finché non autorizzi un mittente. Il modo più rapido: accetta la prima email, poi autorizza il mittente con un tocco.`,
    withRules: (address: string, where: string) =>
      `Nessuna email è ancora arrivata a <code>${address}</code>. Per verificare che funzioni, invia una prova da un indirizzo autorizzato. Arriverà in ${where}.`,
  },
  deadRouteNotice: {
    topicDeleted: (address: string, chat: string) =>
      `<code>${address}</code> è in pausa. L'argomento in cui consegnava (${chat}) non esiste più.\n\nL'email appena arrivata non è stata consegnata, e non lo saranno nemmeno quelle in attesa di un nuovo tentativo. Le nuove email vengono rifiutate e i mittenti ne vengono avvisati.\n\nPer ricevere di nuovo la posta, tocca ⚙️ Gestisci alias e scegli «📤 Consegna in «Generale»» oppure «📦 Sposta in un'altra chat». Per un altro argomento, invia lì /listemail e apri l'alias da quell'argomento. Poi tocca «▶️ Riprendi».`,
    chatUnreachable: (address: string, chat: string) =>
      `<code>${address}</code> è in pausa. Non riesco più a raggiungere la chat in cui consegnava (${chat}): sono stato rimosso oppure è stata eliminata.\n\nL'email appena arrivata non è stata consegnata, e non lo saranno nemmeno quelle in attesa di un nuovo tentativo. Le nuove email vengono rifiutate e i mittenti ne vengono avvisati.\n\nPer ricevere di nuovo la posta, tocca ⚙️ Gestisci alias e scegli «📦 Sposta in un'altra chat», oppure aggiungimi di nuovo a quella vecchia. Poi tocca «▶️ Riprendi» nel menu dell'alias. Lo trovi anche con /listemail.`,
  },
  listemail: {
    noAliasesForChat: "📭 Nessun alias per questa chat.\n\nCreane uno con /newemail <name>",
    noAliases: "📭 Nessun alias al momento.\n\nUsa /start per crearne uno.",
    aliasesForChat: (count: number) => `📬 Alias di questa chat (${count}):`,
    allAliases: (count: number) => `📬 Tutti i tuoi alias (${count}):`,
    manageHint: "<i>Tocca un alias qui sotto per gestirlo.</i>",
    orphanHeader: "<b>⚠️ Chat non raggiungibile</b>",
    orphanHint:
      "<i>Il bot non è più nella chat a cui viene consegnata questa posta. Puoi spostare questi alias altrove oppure eliminarli per liberare il nome.</i>",
    orphanButton: (localPart: string) => `⚠️ ${localPart}`,
    orphanMenuHeader: (address: string) =>
      `⚠️ <code>${address}</code>\n\nLa sua chat non è più raggiungibile, quindi la posta non può essere consegnata. Spostalo in un'altra chat oppure eliminalo per liberare il nome.`,
    orphanUnavailable: "Questo alias è di nuovo raggiungibile — aprilo dall'elenco.",
  },
  aliasMenu: {
    createFirstButton: "📧 Crea la prima email",
    emptyHeader: (chatTitle: string) => `📭 <b>${chatTitle}</b>\n\nNessun alias al momento.`,
    listHeader: (chatTitle: string, count: number) =>
      `📬 <b>${chatTitle}</b> — ${count} alias\n\nTocca un alias per gestirlo.`,
    statusActive: "attivo",
    statusPaused: "in pausa",
    statusNoSender: "nessun mittente ancora consentito",
    statusDeleted: "eliminato",
    allowRulesHeader: "<b>Allow rules:</b>",
    allowRulesEmpty: "⚠️ Nessuna — tutta la posta è rifiutata",
    allowRulesWaiting: "⏳ Ancora nessuna — in attesa della prima email",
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
        `Stato: ${params.statusIcon} ${params.statusText}\n` +
        `Render: <code>${params.renderMode}</code>\n` +
        `Privacy mode: <code>${params.privacyOn ? "on" : "off"}</code>\n` +
        `Body dedup: <code>${params.bodyDedupOn ? "on" : "off"}</code>\n\n` +
        `<b>Allow rules:</b>\n${params.rulesText}`
      );
    },
    pauseButton: "⏸ Metti in pausa",
    resumeButton: "▶️ Riprendi",
    deleteButton: "🗑 Elimina",
    allowRulesButton: "📋 Allow rules",
    settingsButton: "⚙️ Impostazioni",
    editLabelButton: "✏️ Modifica etichetta",
    clearLabelButton: "🧹 Rimuovi etichetta",
    setLabelButton: "🏷️ Aggiungi etichetta",
    backButton: "⬅️ Indietro",
    deleteConfirmHeader: (address: string) =>
      `⚠️ Eliminare questo alias email?\n\n📧 <code>${address}</code>\n\nLe email future inviate a questo indirizzo saranno rifiutate.`,
    moveButton: "📦 Sposta in un'altra chat",
    moveToOwnDm: "👤 La mia chat privata con il bot",
    moveOwnDmTitle: "la tua chat privata",
    movePickerHeader: (address: string) =>
      `📦 Sposta <code>${address}</code>\n\nScegli dove deve arrivare la posta d'ora in poi. L'indirizzo non cambia.`,
    moveNoTargets: (address: string) =>
      `📦 Sposta <code>${address}</code>\n\nNessuna altra chat disponibile. Aggiungi il bot a un gruppo o canale che amministri e riprova.`,
    movePickerSentToDm: (address: string) =>
      `📦 Sposta <code>${address}</code>\n\nTi ho inviato l'elenco delle chat in privato, così questo gruppo non lo vede.`,
    movePickerDmBlocked: (address: string, bot: string | null) =>
      `📦 Sposta <code>${address}</code>\n\nL'elenco delle tue chat è mostrato solo in privato. Apri ${bot ?? "una chat privata con me"}, premi Avvia, poi tocca di nuovo Sposta qui.`,
    moveConfirmHeader: (address: string, target: string) =>
      `📦 Spostare <code>${address}</code> in <b>${target}</b>?\n\nLa posta successiva arriverà lì. Un forum inizia da «Generale»; potrai inviarla a un argomento specifico dopo.`,
    topicHowTo: `💡 <b>Forum con argomenti?</b> La posta arriva in «Generale». Per consegnare in un argomento specifico: apri quell'argomento, invia lì <code>/listemail</code>, tocca l'alias, poi tocca «📌 Consegna in questo argomento».`,
    moveConfirmYes: "📦 Sì, sposta",
    moveConfirmCancel: "⬅️ Annulla",
    moveDone: (address: string, target: string) =>
      `✅ <code>${address}</code> ora viene consegnato in <b>${target}</b>.`,
    moveDeniedToast: "⛔ Non puoi più gestire questo alias.",
    moveDenied: (reason: string) => {
      const detail: Record<string, string> = {
        actor_not_admin: "Non sei amministratore di quella chat.",
        not_admin: "Il bot deve essere amministratore di quel canale.",
        cannot_post: "Il bot non può pubblicare messaggi in quel canale.",
        not_member: "Il bot non è membro di quella chat.",
        cannot_send: "Al bot non è consentito inviare messaggi lì.",
        foreign_dm: "La posta può essere spostata solo nella tua chat privata.",
        dm_not_here:
          "Apri prima questo alias dalla nostra chat privata, poi spostalo lì — così so di poterti raggiungere.",
        probe_failed: "Non è stato possibile verificare quella chat ora. Riprova a breve.",
        chat_migrated:
          "Quella chat è appena stata convertita in supergruppo, quindi il suo indirizzo è cambiato. Riapri il menu di spostamento per selezionarla di nuovo.",
      };
      return `⛔ Spostamento annullato.\n\n${detail[reason] ?? "Quella chat non può ricevere posta."}`;
    },
    topicButton: "📌 Consegna in questo argomento",
    topicGeneralButton: "📤 Consegna in «Generale»",
    topicSet: "✅ La posta di questo alias ora arriva in questo argomento.",
    topicCleared: "✅ La posta di questo alias ora arriva in «Generale».",
    deleteConfirmYes: "🗑 Sì, elimina",
    deleteConfirmCancel: "⬅️ Mantieni alias",
  },
  allowRulesMenu: {
    addRuleButton: "➕ Aggiungi regola",
    backButton: "⬅️ Indietro",
    headerEmpty: (address: string, waiting: boolean) =>
      `📋 <b>${address}</b> — Allow Rules\n\n${waiting ? "⏳ Ancora nessuna regola — in attesa della prima email." : "⚠️ Nessuna regola — tutta la posta è rifiutata."}\n\nAggiungi il dominio o l'email della riga From (Da) della posta che aspetti. Inoltri da Gmail? Autorizza prima google.com per il codice di conferma.`,
    headerWithRules: (address: string, count: number) =>
      `📋 <b>${address}</b> — ${count} allow rule\n\nTocca ❌ per rimuovere una regola.`,
  },
  aliasResolver: {
    ambiguous: (input: string) =>
      `❌ L'alias <code>${input}</code> corrisponde a più di un inbox. Usa l'indirizzo completo (name@domain.tld) per chiarire.`,
    forbidden: "⛔ Accesso negato.",
    notFoundDm: (input: string) =>
      `❌ Alias <code>${input}</code> non trovato. Vedi /listemail per i tuoi alias.`,
    notFoundGroup: (input: string) =>
      `❌ Alias <code>${input}</code> non trovato in questa chat. Vedi /listemail.`,
  },
  aliasActions: {
    deleteUsage: "Uso: /deleteemail <alias-name>",
    deleted: (address: string) =>
      `🗑 Alias <code>${address}</code> eliminato. Le email future saranno rifiutate.`,
    pauseUsage: "Uso: /pauseemail <alias-name>",
    alreadyPaused: (address: string) => `⏸ L'alias <code>${address}</code> è già in pausa.`,
    paused: (address: string) =>
      `⏸ Alias <code>${address}</code> messo in pausa. Le email saranno rifiutate fino alla ripresa.`,
    resumeUsage: "Uso: /resumeemail <alias-name>",
    alreadyActive: (address: string) => `✅ L'alias <code>${address}</code> è già attivo.`,
    resumed: (address: string) =>
      `▶️ Alias <code>${address}</code> ripreso. Le email verranno nuovamente consegnate.`,
    resumedNoRules: (address: string) =>
      `▶️ Alias <code>${address}</code> ripreso. Questo indirizzo rifiuta tutta la posta finché non autorizzi un mittente. Il modo più rapido: accetta la prima email, poi autorizza il mittente con un tocco.`,
    pausedToast: "In pausa.",
    resumedToast: "Ripreso.",
    deletedToast: "Eliminato.",
    keptToast: "Mantenuto.",
    routingChanged:
      "⚠️ Questo alias è cambiato mentre decidevi — potrebbe essere stato spostato in un'altra chat. Non è stata eseguita alcuna azione. Riaprilo per vederne lo stato attuale.",
    cancelledToast: "Annullato.",
  },
  settingsCommand: {
    usage: [
      "Uso: /settings <alias-name> [plaintext|html]",
      "Uso: /settings <alias-name> dedup <on|off>",
      "Uso: /settings <alias-name> privacy <on|off>",
      "Uso: /settings notices <on|off>",
    ].join("\n"),
    renderModeSet: (address: string, mode: string, guidance: string) =>
      `✅ Render mode per <code>${address}</code> impostato su <b>${mode}</b>.\n${guidance}`,
    bodyDedupSet: (address: string, on: boolean, guidance: string) =>
      `✅ Body dedup per <code>${address}</code> impostato su <b>${on ? "on" : "off"}</b>.\n${guidance}`,
    privacySet: (address: string, on: boolean, guidance: string) =>
      `✅ Privacy mode per <code>${address}</code> impostato su <b>${on ? "on" : "off"}</b>.\n${guidance}`,
    header: (address: string) => `⚙️ Impostazioni per <code>${address}</code>`,
    renderModeLine: (mode: string) => `Render mode: <b>${mode}</b>`,
    privacyLine: (on: boolean) => `Privacy mode: <b>${on ? "on" : "off"}</b>`,
    bodyDedupLine: (on: boolean) => `Body dedup: <b>${on ? "on" : "off"}</b>`,
    privacyButton: "Privacy",
    bodyDedupButton: "Dedup",
    backButton: "⬅️ Indietro",
    invalidModeToast: "Modalità non valida",
    modeSetToast: (mode: string) => `✅ Modalità impostata: ${mode}`,
    bodyDedupToast: (on: boolean) => `Body dedup ${on ? "attivato" : "disattivato"}`,
    privacyToast: (on: boolean) => `Privacy mode ${on ? "attivato" : "disattivato"}`,
    accountHeader: "<b>Account</b>",
    rejectionNoticesLine: (on: boolean) =>
      `Avvisi sui mittenti respinti: <b>${on ? "on" : "off"}</b>`,
    rejectionNoticesGuidance:
      "Quando un alias che riceve già posta respinge un mittente, il bot ti avvisa in questa chat, al massimo 3 volte al giorno.",
    rejectionNoticesButton: "Avvisi sui mittenti respinti",
    rejectionNoticesSet: (on: boolean) =>
      `✅ Avvisi sui mittenti respinti impostati su <b>${on ? "on" : "off"}</b>.`,
    rejectionNoticesToast: (on: boolean) =>
      `Avvisi sui mittenti respinti ${on ? "attivati" : "disattivati"}`,
  },
  allowCommand: {
    usage: `Uso:
  /allow add <alias_or_address> <email_or_domain>
  /allow remove <alias_or_address> <email_or_domain>
  /allow list <alias_or_address>

Esempi:
  /allow add alerts-ab12cd@example.com github.com
  /allow add alerts-ab12cd user@example.com
  /allow list alerts-ab12cd`,
    aliasNotFound: (alias: string) => `❌ Alias <code>${alias}</code> non trovato.`,
    listEmpty: (alias: string, waiting: boolean) =>
      `📋 Nessuna allow rule per <code>${alias}</code>.\n\n${waiting ? "L'alias aspetta la sua prima email." : "Tutta la posta è attualmente rifiutata."}`,
    listHeader: (alias: string, lines: string) =>
      `📋 Allow rules per <code>${alias}</code>:\n\n${lines}`,
    removed: (alias: string, value: string) =>
      `✅ Allow rule rimossa per <code>${alias}</code>: ${value}`,
    removeNotFound: (alias: string, value: string) =>
      `ℹ️ Nessuna allow rule ${value} per <code>${alias}</code>.`,
    resendHint:
      "Di recente un'email per questo alias è stata respinta e non è stata conservata. Se proveniva da questo mittente, chiedigli di inviarla di nuovo.",
    retryHint: "Invia qui il nuovo valore.",
    invalidFormat:
      "❌ Formato non valido. Usa un dominio (es. <code>github.com</code>) o un'email (es. <code>user@example.com</code>).",
    alreadyExists: (address: string, icon: string, value: string) =>
      `ℹ️ L'allow rule esiste già per <code>${address}</code>: ${icon} ${value}`,
    added: (address: string, icon: string, value: string) =>
      `✅ Allow rule aggiunta per <code>${address}</code>: ${icon} ${value}`,
    subscriptionInactive: (address: string) =>
      `⛔ <code>${address}</code> non è collegato a un account hosted attivo.`,
    limitReached: (address: string, used: number | undefined, limit: number, more: string) =>
      `📦 Limite del piano raggiunto per <code>${address}</code>: ${used ?? limit}/${limit} allow rule usate. ${more}`,
    createUnavailable:
      "❌ La creazione di allow rule non è disponibile al momento. Riprova più tardi.",
    addRulePrompt: (fullAddress: string) =>
      `📋 Aggiungi allow rule per <code>${fullAddress}</code>\n\nUna regola confronta l'indirizzo nella riga From (Da) dell'email. Una regola di dominio copre solo quel dominio esatto: <code>github.com</code> non copre <code>mail.github.com</code>. Tocca una scelta rapida, oppure invia un dominio (es. <code>github.com</code>) o un'email (es. <code>user@example.com</code>).`,
    addingToast: "Aggiungo…",
    removedToast: "Regola rimossa.",
  },
  label: {
    usage: "Uso: /label <alias-name> <text>\n• Per rimuovere: /label <alias-name> --clear",
    cleared: (address: string) => `🧹 Etichetta rimossa per <code>${address}</code>.`,
    tooLong: "❌ Etichetta troppo lunga. Massimo 64 caratteri.",
    setSuccess: (label: string, address: string) =>
      `🏷️ Etichetta impostata: <b>${label}</b> · <code>${address}</code>`,
    prompt: (address: string, currentLabel: string | null) => {
      const current = currentLabel ? `\n\nEtichetta attuale: <b>${currentLabel}</b>` : "";
      return `🏷️ Imposta un'etichetta per <code>${address}</code>${current}\n\nInvia la nuova etichetta (max. 64 caratteri), oppure tocca Annulla.`;
    },
    cancelButton: "✖ Annulla",
    clearedToast: "Etichetta rimossa.",
    cancelledToast: "Annullato.",
    emptyInput: "❌ L'etichetta non può essere vuota. Riprova o tocca Annulla.",
  },
  billingCommands: {
    planSelfHosted:
      "ℹ️ La fatturazione non è abilitata in modalità self-hosted. /plan è disponibile solo sul servizio hosted.",
    usageSelfHosted:
      "ℹ️ La fatturazione non è abilitata in modalità self-hosted. /usage è disponibile solo sul servizio hosted.",
    billingSelfHosted:
      "ℹ️ La fatturazione non è abilitata in modalità self-hosted. /billing è disponibile solo sul servizio hosted.",
    usageUnavailable:
      "❌ I dati di utilizzo sono temporaneamente non disponibili. Riprova a breve.",
    billingUnavailable:
      "❌ I dati di fatturazione sono temporaneamente non disponibili. Riprova a breve.",
    manualBilling: (contact: string) =>
      `ℹ️ I pagamenti self-serve non sono disponibili per il tuo account.\n\n` +
      `Il tuo piano è gestito personalmente dall'operatore — contatta ${contact} per fare upgrade, rinnovare, annullare o per domande sulla fatturazione.`,
    manualBillingDonation: (contact: string) =>
      `ℹ️ Questa istanza funziona su un modello di donazioni — qui non si vendono abbonamenti.\n\n` +
      `Ti servono limiti più alti? Scrivi a ${contact} per discutere il tuo caso.\n` +
      `Se il bot ti è utile, puoi sostenere il progetto con /donate — le donazioni sono un regalo, non un pagamento per il servizio.`,
  },
  donate: {
    title: "☕ Supporta il progetto",
    body: "Questo bot è gratuito ed è mantenuto come progetto personale.\nSe ti è utile, una piccola donazione aiuta a tenerlo in vita.\n\nLe donazioni sono regali, non un pagamento per il servizio — non sono legati vantaggi alla donazione.",
    button: "💛 Dona",
    unavailable: "ℹ️ Le donazioni non sono configurate su questa istanza.",
  },
  privacy: {
    text: (supportContact: string | null, policyUrl: string | null) =>
      `<b>🔒 Privacy</b>

Questo bot memorizza solo i dati necessari per consegnare email alle tue chat Telegram:

• <b>Account Telegram:</b> id, username, codice lingua
• <b>Chat:</b> id e titoli delle chat in cui è installato il bot
• <b>Alias:</b> indirizzi email creati e relative impostazioni
• <b>Log di consegna:</b> metadati delle email (mittente, oggetto, timestamp, byte) per quote e retention
• <b>Fatturazione:</b> piano, stato dell'abbonamento, riferimenti di pagamento (se applicabile)
• <b>Avvisi di rifiuto:</b> quando un'email viene respinta perché nessuna allow rule corrisponde, il dominio del mittente viene conservato fino a 7 giorni per offrire l'autorizzazione con un tocco
• <b>Promemoria:</b> quando è stato inviato l'unico promemoria che nessuna email è ancora arrivata al tuo primo alias

I corpi delle email e gli allegati vengono conservati solo per la durata prevista dal tuo piano, poi eliminati.

<b>I tuoi diritti</b>
• <b>Accesso / esportazione:</b> esegui /export_me per scaricare una copia JSON dei tuoi dati
• <b>Cancellazione:</b> esegui /delete_me
• <b>Revoca del consenso:</b> smetti di usare il bot ed esegui /delete_me

${policyUrl ? `Informativa completa: ${policyUrl}\n` : ""}${supportContact ? `Contatto: ${supportContact}` : ""}`.trim(),
  },
  deleteMe: {
    prompt: (aliasCount: number, deliveryCount: number, billingCount: number) =>
      `<b>⚠️ Eliminare tutti i tuoi dati?</b>

Verranno rimossi permanentemente:
• ${aliasCount} alias email e le relative regole allow
• ${deliveryCount} ${deliveryCount === 1 ? "voce" : "voci"} di log (incl. corpi e allegati memorizzati)
• ${billingCount} record di fatturazione
• Contatori d'uso, domini personalizzati e account

L'azione <b>non è reversibile</b>. Conferma per procedere.`,
    confirmButton: "🗑 Sì, elimina tutto",
    cancelButton: "✖ Annulla",
    activeSubscription: (contact: string) =>
      `⛔ Il tuo account ha vecchi record di fatturazione che richiedono una verifica dell'operatore prima dell'eliminazione. Scrivi a ${contact} per rimuoverli, poi riesegui /delete_me.`,
    success: "✅ I tuoi dati sono stati eliminati. Grazie per aver usato il bot — arrivederci 👋",
    cancelled: "Eliminazione annullata. I dati non sono stati modificati.",
    failed: "❌ Eliminazione non riuscita. Contatta l'operatore.",
    partial:
      "⚠️ L'account e i record nel database sono stati rimossi, ma alcuni file email memorizzati non sono stati eliminati o non è stato possibile verificarli. Contatta l'operatore per completare l'eliminazione.",
  },
  exportMe: {
    preparing: "⏳ Sto preparando la tua esportazione… un momento.",
    caption:
      "Esportazione dei tuoi dati (JSON). I corpi delle email e il contenuto degli allegati non sono inclusi — richiedili all'operatore se ti servono.",
    noData: "ℹ️ Niente da esportare — non ci sono record per il tuo account.",
    rateLimited: (retryAfterSeconds: number) =>
      `⏳ Attendi ${retryAfterSeconds} s prima di richiedere una nuova esportazione.`,
    tooLarge:
      "⚠️ La tua esportazione è troppo grande per essere inviata via Telegram. Contatta l'operatore per riceverla in altro modo.",
    failed: "❌ Esportazione non riuscita. Riprova o contatta l'operatore.",
  },
  botCommands: [
    { command: "start", description: "Inizia" },
    { command: "newemail", description: "Crea un nuovo alias email" },
    { command: "listemail", description: "Elenca i tuoi alias email" },
    { command: "language", description: "Cambia lingua del bot" },
    { command: "usage", description: "Utilizzo di questo mese" },
    { command: "donate", description: "Supporta il progetto" },
    { command: "privacy", description: "Informativa sulla privacy" },
    { command: "export_me", description: "Scarica una copia JSON dei tuoi dati" },
    { command: "delete_me", description: "Elimina tutti i tuoi dati" },
    { command: "help", description: "Mostra aiuto" },
  ],
  usageSummary: {
    planTitle: "<b>📦 Piano</b>",
    name: "Nome",
    status: "Stato",
    renewsEnds: "Rinnovo/scadenza",
    limits: "<b>Limiti</b>",
    aliases: "Alias",
    allowRules: "Allow rules",
    acceptedEmailsMonth: "Email accettate / mese",
    acceptedEmailsHourPerAlias: "Email accettate / ora, per alias",
    egressMonth: "Egress / mese",
    storage: "Storage",
    maxMessageSize: "Dimensione max. messaggio",
    retention: "Retention",
    days: "giorni",
    customDomains: "Domini personalizzati",
    usageTitle: (month: string) => `<b>📊 Utilizzo — ${month}</b>`,
    plan: "Piano",
    inboundThisMonth: "<b>Posta in entrata questo mese</b>",
    acceptedBillable: "Accettate (contano nel limite mensile)",
    rejected: "Rifiutate",
    deliveredTelegram: "Consegnate a Telegram",
    telegramFailures: "Errori di consegna Telegram",
    pendingRetrying: "In attesa / retrying",
    billableNote:
      "<i>Nota: errori di consegna Telegram e messaggi in attesa contano comunque nel limite mensile perché l'email è stata accettata in elaborazione.</i>",
    bandwidthStorage: "<b>Banda e storage</b>",
    egress: "Egress",
    account: "<b>Account</b>",
    billingTitle: "<b>💳 Fatturazione</b>",
    accountName: "Account",
    thisMonth: (month: string) => `<b>Questo mese — ${month}</b>`,
  },
  activationNotice: {
    bouncedFromDomain: (address: string, domain: string) =>
      `Un'email per <code>${address}</code> da <code>${domain}</code> è stata respinta: nessuna allow rule corrisponde. Una regola confronta l'indirizzo nella riga From (Da) dell'email.`,
    bouncedNoSender: (address: string) =>
      `Un'email per <code>${address}</code> è stata respinta: nessuna allow rule corrisponde al suo mittente.`,
    bouncedNoRules: (address: string) =>
      `Un'email per <code>${address}</code> è stata respinta: questo alias non ha ancora allow rules.`,
    allowDomainButton: (domain: string) => `Autorizza ${domain}`,
    added: (address: string, domain: string) =>
      `Allow rule aggiunta per <code>${address}</code>: <code>${domain}</code>. Autorizza tutti gli indirizzi di <code>${domain}</code>.`,
    alreadyAllowed: (address: string, domain: string) =>
      `<code>${address}</code> ha già una allow rule per <code>${domain}</code>. Autorizza tutti gli indirizzi di <code>${domain}</code>.`,
    expired: "Questo pulsante è scaduto.",
    ruleLimit: (address: string, domain: string, limit: number) =>
      `Impossibile autorizzare <code>${domain}</code> per <code>${address}</code>: è stato raggiunto il limite di ${limit} allow rules.`,
    addFailed: (address: string, domain: string) =>
      `Impossibile autorizzare <code>${domain}</code> per <code>${address}</code>.`,
    resendHint: "L'email respinta non è stata conservata. Chiedi al mittente di inviarla di nuovo.",
    tryAgainToast: "Impossibile aggiungere la regola. Riprova.",
  },
  rejectionNotice: {
    rejectedFromDomain: (address: string, domain: string) =>
      `Un'email da <code>${domain}</code> per <code>${address}</code> è stata respinta: questo mittente non è autorizzato. Il messaggio non è stato conservato.`,
    rejectedNoSender: (address: string) =>
      `Un'email per <code>${address}</code> è stata respinta: il suo mittente non è autorizzato. Il messaggio non è stato conservato.`,
    turnOffButton: "Disattiva questi avvisi",
    turnedOffToast: "Gli avvisi sui mittenti respinti sono disattivati. Riattivali in /settings.",
  },
  quotaNotice: {
    higherLimitsContact: (contact: string) => `Ti servono limiti più alti? Scrivi a ${contact}.`,
    monthlyEmailLimit: (planName: string, limit: number, higherLimits: string) =>
      `⚠️ <b>La tua casella ha raggiunto il limite mensile del piano ${planName}: ${limit} email.</b>\n` +
      `Le nuove email in arrivo vengono respinte ai mittenti finché il contatore non si azzera il giorno 1.\n` +
      `Usa /usage per rivedere questo mese.\n` +
      higherLimits,
    storageLimit: (planName: string, higherLimits: string) =>
      `⚠️ <b>Il tuo spazio di archiviazione sul piano ${planName} è pieno.</b>\n` +
      `Le nuove email in arrivo vengono respinte ai mittenti.\n` +
      `Le email e gli allegati salvati vengono eliminati automaticamente alla fine del periodo di conservazione.\n` +
      higherLimits,
    subscriptionInactive: () =>
      `⚠️ <b>Il tuo abbonamento non è attivo, quindi le email in arrivo vengono respinte.</b>\n` +
      `Usa /billing per verificare lo stato del piano.`,
    approachingMonthlyLimit: (
      planName: string,
      used: number,
      limit: number,
      higherLimits: string,
    ) =>
      `⏳ <b>Hai usato ${used} delle ${limit} email mensili del piano ${planName}.</b>\n` +
      `Al raggiungimento del limite, le nuove email verranno respinte ai mittenti finché il contatore non si azzera il giorno 1.\n` +
      `Usa /usage per i dettagli.\n` +
      higherLimits,
  },
} as const;
