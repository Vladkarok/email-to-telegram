/** Ukrainian noun form for a count: 1 аліас, 2 аліаси, 5 аліасів (21 like 1, 12 like 5). */
function ukPlural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export const uk = {
  localeName: "Українська",
  language: {
    choose: "<b>Мова</b>\n\nОберіть мову повідомлень бота.",
    current: (name: string) => `Поточна мова: <b>${name}</b>`,
    saved: (name: string) => `Мову змінено на ${name}.`,
    unavailable: "Вибір мови тимчасово недоступний, поки очікується міграція бази даних.",
    buttonEnglish: "English",
    buttonUkrainian: "Українська",
    buttonFrench: "Français",
    buttonItalian: "Italiano",
    closeButton: "✖ Закрити",
    invalidLanguage: "Невідома мова.",
  },
  common: {
    groupReplyHint: "Надішліть відповідь через «Відповісти» на цьому повідомленні.",
    accessDenied: "⛔ Доступ заборонено.",
    tooManyRequests: "⚠️ Забагато запитів. Будь ласка, повільніше.",
    hostedAccountInactive: "⛔ Ваш hosted-акаунт зараз не готовий до створення аліасів.",
    aliasCreationUnavailable: "❌ Створення аліаса зараз недоступне. Спробуйте пізніше.",
    noHostedAccount: "❌ Hosted-акаунт не знайдено. Використайте /start, щоб створити його.",
    aliasNotFound: "❌ Аліас не знайдено.",
    aliasNotFoundShort: "Аліас не знайдено.",
    chatNotFoundShort: "Чат не знайдено.",
    ruleNotFoundShort: "Правило не знайдено.",
    closeButton: "✖ Закрити",
    acceptableUse: (url: string) => `<a href="${url}">Правила користування</a> (англійською)`,
    languageHint:
      "🌐 Також доступно: English, Français, Italiano — використайте /language, щоб переключити.",
  },
  start: {
    openDmButton: "💬 Відкрити приватний чат",
    privateChatRedirect: "Керуйте email-аліасами в приватному чаті 👇",
    dmTitle: (name: string) => `${name} (приватний чат)`,
    privacyDisclaimer:
      "ℹ️ Використовуючи бота, ви погоджуєтеся з обробкою даних. /privacy — політика, /delete_me — видалити всі дані.",
    firstRunWelcome:
      "Вітаю! Я створюю для вас email-адреси. Листи, надіслані на них, приходять у цей чат.\n\nЩоб використовувати мене в групі, додайте мене туди й надішліть /newemail.",
    createFirstButton: "📧 Створити першу адресу",
  },
  chatMenu: {
    welcomePrefix: "👋 Вітаю! Усі email-аліаси керуються тут.\n\n",
    noChats:
      "Поки немає зареєстрованих чатів.\n\nДодайте мене до групи, щоб керувати email-аліасами для неї, або використовуйте мене тут у приватному чаті.",
    noChatsEdit:
      "Поки немає зареєстрованих чатів.\n\nДодайте мене до групи, щоб керувати email-аліасами для неї.",
    selectChat: "Оберіть чат для керування:",
    planFooter: (planName: string, used: number, limit: number) =>
      `План: ${planName} | використано аліасів ${used}/${limit}`,
    newEmailButton: "📧 Новий email",
    listEmailsButton: "📋 Список email",
    backButton: "⬅️ Назад",
    managing: (chatTitle: string) => `Керування: <b>${chatTitle}</b>`,
  },
  freeText: {
    hint: "Не знаю, що робити з цим повідомленням. Скористайтеся кнопками нижче або надішліть /help, щоб побачити всі команди.",
    allChatsButton: "👥 Усі чати",
  },
  help: {
    support: (contact: string, issuesUrl: string) =>
      `Проблеми чи ідеї? Напишіть ${contact} або відкрийте issue: ${issuesUrl}`,
    billingManual: `<b>План і використання</b>
/billing — план акаунта та статус квот
/plan — показати поточний план і ліміти
/usage — показати прийняті/доставлені/невдалі/відхилені листи та квоти за місяць`,
    text: (billingSection: string, settingsHelp: string, safetyNotes: string) => `<b>📖 Довідка</b>

<b>Меню</b>
/start — відкрити меню керування
/language — обрати мову бота

<b>Аліаси</b>
/newemail — створити новий email-аліас
/newemail &lt;alias&gt; — одразу створити аліас із заданою назвою
/listemail — показати всі ваші аліаси
/pauseemail &lt;alias&gt; — призупинити аліас
/resumeemail &lt;alias&gt; — відновити призупинений аліас
/deleteemail &lt;alias&gt; — видалити аліас
/settings &lt;alias&gt; — змінити режим відображення, дедуплікацію тіла або privacy mode
/settings notices on|off — сповіщення про відхилених відправників

${settingsHelp}

<b>Allow rules</b>
Allow rule дозволяє відправнику доставляти листи на аліас. Правило звіряється з адресою в полі From; автоматичне пересилання з Gmail зберігає початкового відправника.
/allow list &lt;alias&gt;
/allow add &lt;alias&gt; &lt;email_or_domain&gt;
/allow remove &lt;alias&gt; &lt;email_or_domain&gt;
${billingSection}
<b>Приватність і дані</b>
/privacy — переглянути політику приватності
/export_me — експортувати ваші дані (GDPR)
/delete_me — видалити акаунт і всі дані

/donate — підтримати проєкт
/help — показати це повідомлення

${safetyNotes}

💡 Після створення аліаса дозвольте відправника. Без allow rule він прийме щонайбільше перший лист.`,
  },
  renderGuidance: {
    plaintextGuidance:
      "Plaintext: надсилає текст без форматування. Підпис і цитата наприкінці відповіді не показуються; примітка вказує, скільки рядків цитати приховано.",
    htmlGuidance:
      "HTML: використовуйте rich-text панель вашого поштового клієнта. Не вводьте сирі HTML-теги.",
    bodyDedupOn:
      "Дедуплікація тіла: увімкнено. Майбутні листи з тим самим тілом можуть бути приглушені для цього аліаса. Дублікати Message-ID все одно блокуються, коли цей заголовок присутній.",
    bodyDedupOff:
      "Дедуплікація тіла: вимкнено. Повторні алерти з тим самим тілом доставляються. Рекомендовано для alarm-аліасів. Дублікати Message-ID все одно блокуються, коли цей заголовок присутній.",
    privacyOn:
      "Privacy mode: увімкнено. Telegram отримує короткий алерт і посилання для перегляду в браузері. Тіло листа не потрапляє в Telegram, а посилання на вкладення генеруються лише після відкриття перегляду в браузері.",
    privacyOff:
      "Privacy mode: вимкнено. Telegram отримує відрендерене тіло листа та будь-яку обробку вкладень, дозволену налаштуваннями аліаса.",
    renderModeHelp: [
      "<b>Режими відображення</b>",
      "plaintext — надсилає текст без форматування, без підпису й цитати наприкінці відповіді",
      "html — використовуйте кнопки форматування Gmail або поштового клієнта, а не сирі <code>&lt;b&gt;</code> теги",
    ].join("\n"),
    bodyDedupHelp: [
      "<b>Дедуплікація тіла</b>",
      "Дублікати Message-ID все одно блокуються, коли цей заголовок присутній",
      "для нових аліасів дедуплікація тіла вимкнена",
      "body dedup off — повторні алерти з тим самим тілом доставляються (рекомендовано для alarm-аліасів)",
      "body dedup on — майбутні листи з тим самим тілом можуть бути приглушені для цього аліаса",
    ].join("\n"),
    privacyModeHelp: [
      "<b>Privacy Mode</b>",
      "privacy off — Telegram отримує відрендерене тіло листа",
      "privacy on — Telegram отримує лише короткий алерт і посилання для перегляду в браузері",
      "відкриття посилання в браузері попросить ще одне підтвердження перед показом тіла листа",
    ].join("\n"),
    safety: [
      "<b>Безпека</b>",
      "Використовуйте це для операційних алертів і зручного форвардингу, не для секретів або регульованих/конфіденційних даних.",
      "Вміст пошти може бути видимий оператору VPS, у бекапах, учасникам Telegram-чату та всім, хто має доступ до бота або цільового чату.",
      "Не покладайтеся на Telegram-форвардинг як на єдиний life-safety або paging канал.",
    ].join("\n"),
  },
  newemail: {
    autoNameButton: "⏭ Автоназва",
    cancelButton: "✖ Скасувати",
    customDomainButton: "✏️ Власний домен…",
    manageAliasButton: "⚙️ Керувати аліасом",
    prompt: (chatTitle: string) =>
      `📧 Створення аліаса для <b>${chatTitle}</b>\n\n` +
      "Надішліть назву аліаса (наприклад <code>alerts</code>) або натисніть Автоназва, і я підберу назву сам.",
    nameTooLong: "❌ Назва задовга. Максимум 32 символи.",
    invalidName:
      "❌ Некоректна назва. Можна лише латинські літери, цифри, крапки, дефіси та підкреслення.",
    retryHint: "Надішліть нову назву сюди.",
    sharedDomainUnavailable: "⛔ Ваш hosted-акаунт зараз не готовий до створення аліасів.",
    uniqueNameFailed: "❌ Не вдалося підібрати унікальну назву аліаса. Спробуйте іншу.",
    chatUnavailable:
      "❌ Цей чат наразі недоступний — можливо, його щойно оновлено до супергрупи. Спробуйте ще раз за мить.",
    nameTaken: "❌ Ця назва вже зайнята. Спробуйте іншу.",
    nameCooldown:
      "❌ Цю назву нещодавно видалив інший користувач, вона тимчасово недоступна. Спробуйте пізніше або оберіть іншу назву.",
    created: (fullAddress: string, chatNote: string, minutes: number) =>
      `✅ Email-аліас створено!\n\n📧 <code>${fullAddress}</code>${chatNote}\n\n⏳ Протягом ${minutes} хвилин адреса прийме один лист від будь-якого перевіреного відправника. Надішліть лист або почніть реєстрацію, для якої потрібна адреса: під листом можна буде одним дотиком дозволити відправника.\n\nУсю іншу пошту буде відхилено, доки ви не дозволите її відправника.`,
    deliveringTo: (chatTitle: string) => `\nДоставка в: <b>${chatTitle}</b>`,
    aliasLimitReached: (used: number | undefined, limit: number, more: string) =>
      `📦 Досягнуто ліміт плану: використано аліасів ${used ?? limit}/${limit}. ${more}`,
    weeklyLimitReached: (limit: number, date: string, rules: string) =>
      `📦 Безкоштовний план дозволяє ${limit} нових аліасів за 7 днів, і ви їх уже використали. Видалені теж рахуються. Наступний можна створити ${date}.\n\n${rules}`,
    cancelledToast: "Скасовано.",
    invalidAllowFormat:
      "❌ Невірний формат. Введіть домен (наприклад <code>github.com</code>) або email (наприклад <code>user@example.com</code>).",
  },
  aliasDemo: {
    copy: "📋 Копіювати адресу",
    show: "📨 Приклад листа",
    subject: "Приклад · Ваш перший лист",
    body: "Так виглядає пересланий лист у Telegram. Цей приклад не перевіряє доставку й не рахується як перший лист.",
    privacy:
      "🔒 Приклад · Privacy mode увімкнено. Коли надійде справжній лист, ви отримаєте коротке сповіщення з одноразовим посиланням. Цей приклад не перевіряє доставку.",
    unavailable: "Цей приклад уже недоступний.",
    failed: "Не вдалося підтвердити надсилання прикладу. Спробуйте трохи згодом.",
  },
  firstMail: {
    acceptButton: "📨 Прийняти перший лист",
    nameSenderButton: "✍️ Вказати відправника",
    waitAgainButton: (minutes: number) => `🔄 Чекати ще ${minutes} хвилин`,
    notActive: "Цей аліас призупинено або видалено.",
    waitingToast: (minutes: number) => `Чекаю ${minutes} хвилин.`,
    waiting: (address: string, minutes: number, where: string) =>
      `⏳ Протягом ${minutes} хвилин перший лист на <code>${address}</code> дійде, хоч би хто його надіслав. Листи, що не проходять перевірку відправника (DKIM/DMARC), усе одно буде відхилено.\n\nНадішліть лист самі або почніть реєстрацію, для якої потрібна ця адреса. Лист прийде в ${where} з кнопкою, щоб дозволити відправника.`,
    offer: (address: string, sender: string) =>
      `Це перший лист на <code>${address}</code>. Дозволити <b>${sender}</b>? Доки ви цього не зробите, наступний лист звідти буде відхилено.`,
  },
  senderIntent: {
    question: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nХто писатиме на цю адресу? Коли ви додасте відправника, листи доходитимуть лише від дозволених.`,
    ownButton: "✉️ Моя власна адреса",
    gmailButton: "↪️ Пересилання з Gmail",
    appButton: "🌐 Сервіс або застосунок",
    backButton: "‹ Назад",
    addSenderButton: "➕ Додати відправника",
    ownPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nНадішліть адресу, з якої писатимете, наприклад <code>name@proton.me</code>.`,
    gmailPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nНадішліть свою адресу Gmail. Я дозволю її та google.com, звідки Gmail надсилає код підтвердження пересилання.`,
    appPrompt: (fullAddress: string) =>
      `📧 <code>${fullAddress}</code>\n\nНадішліть домен, з якого приходить пошта, наприклад <code>github.com</code>, або одну точну адресу. Правило звіряється з адресою в полі From листа.`,
    aliasChat: "чат цього аліасу",
    thisChat: "цей чат",
    invalidEmail: "❌ Надішліть одну адресу, наприклад <code>name@example.com</code>.",
    ownSaved: (address: string, sender: string, where: string) =>
      `✅ Листи від <b>${sender}</b> тепер доходять на <code>${address}</code>.\n\nНадішліть тестовий лист з ${sender} на цю адресу. Він прийде в ${where}.`,
    gmailSaved: (address: string, sender: string, where: string) =>
      `✅ Дозволено: <b>${sender}</b> і google.com.\n\n1. У Gmail відкрийте Налаштування → Пересилання та POP/IMAP і додайте <code>${address}</code>. Код підтвердження прийде в ${where}.\n2. Пересланий лист зберігає початкового відправника. Дозвольте кожного відправника, чию пошту пересилаєте, наприклад github.com, кнопкою ➕ Додати відправника.\n\nЩоб перевірити зараз, надішліть лист з ${sender} на <code>${address}</code>.`,
    appSaved: (address: string, sender: string, where: string) =>
      `✅ Листи від <b>${sender}</b> тепер доходять на <code>${address}</code> і надходитимуть в ${where}.`,
  },
  activationNudge: {
    noRules: (address: string) =>
      `На <code>${address}</code> ще не надійшло жодного листа. Ця адреса відхиляє всю пошту, доки ви не дозволите відправника. Найшвидше: прийміть перший лист, а потім дозвольте його відправника одним дотиком.`,
    withRules: (address: string, where: string) =>
      `На <code>${address}</code> ще не надійшло жодного листа. Щоб перевірити, що все працює, надішліть тестовий лист з дозволеної адреси. Він прийде в ${where}.`,
  },
  deadRouteNotice: {
    topicDeleted: (address: string, chat: string) =>
      `<code>${address}</code> призупинено. Теми, у яку він доставляє пошту (${chat}), більше немає.\n\nЩойно отриманий лист не вдалося доставити, як і попередні листи, що чекають на повторну спробу. Нові листи відхиляються, і відправники про це дізнаються.\n\nЩоб знову отримувати пошту, натисніть ⚙️ Керувати аліасом і виберіть «📤 Доставляти в «Загальне»» або «📦 Перемістити в інший чат». Щоб вибрати іншу тему, надішліть /listemail у ній і відкрийте аліас там. Потім натисніть «▶️ Відновити».`,
    chatUnreachable: (address: string, chat: string) =>
      `<code>${address}</code> призупинено. Чат, у який він доставляє пошту (${chat}), мені більше недоступний: мене з нього видалили або його більше немає.\n\nЩойно отриманий лист не вдалося доставити, як і попередні листи, що чекають на повторну спробу. Нові листи відхиляються, і відправники про це дізнаються.\n\nЩоб знову отримувати пошту, натисніть ⚙️ Керувати аліасом і виберіть «📦 Перемістити в інший чат» або поверніть мене в старий чат. Потім натисніть «▶️ Відновити» в меню аліаса. Знайти його можна також через /listemail.`,
  },
  listemail: {
    noAliasesForChat: "📭 У цьому чаті немає аліасів.\n\nСтворіть один командою /newemail <name>",
    noAliases: "📭 Аліасів ще немає.\n\nВикористайте /start, щоб створити перший.",
    aliasesForChat: (count: number) => `📬 Аліаси цього чату (${count}):`,
    allAliases: (count: number) => `📬 Усі ваші аліаси (${count}):`,
    manageHint: "<i>Натисніть аліас нижче, щоб керувати ним.</i>",
    orphanHeader: "<b>⚠️ Недоступний чат</b>",
    orphanHint:
      "<i>Бота більше немає в чаті, куди надходить ця пошта. Ви можете перемістити аліаси в інше місце або видалити їх, щоб звільнити назву.</i>",
    orphanButton: (localPart: string) => `⚠️ ${localPart}`,
    orphanMenuHeader: (address: string) =>
      `⚠️ <code>${address}</code>\n\nЙого чат більше недоступний, тому пошту неможливо доставити. Перемістіть аліас в інший чат або видаліть, щоб звільнити назву.`,
    orphanUnavailable: "Цей аліас знову доступний — відкрийте його зі списку.",
  },
  aliasMenu: {
    createFirstButton: "📧 Створити перший email",
    emptyHeader: (chatTitle: string) => `📭 <b>${chatTitle}</b>\n\nАліасів ще немає.`,
    listHeader: (chatTitle: string, count: number) =>
      `📬 <b>${chatTitle}</b> — аліасів: ${count}\n\nНатисніть аліас, щоб керувати ним.`,
    statusActive: "активний",
    statusPaused: "призупинений",
    statusNoSender: "жодного відправника ще не дозволено",
    statusDeleted: "видалений",
    allowRulesHeader: "<b>Allow rules:</b>",
    allowRulesEmpty: "⚠️ Немає — уся пошта відхиляється",
    allowRulesWaiting: "⏳ Ще немає — чекаю на перший лист",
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
        `Статус: ${params.statusIcon} ${params.statusText}\n` +
        `Рендер: <code>${params.renderMode}</code>\n` +
        `Privacy mode: <code>${params.privacyOn ? "on" : "off"}</code>\n` +
        `Дедуплікація тіла: <code>${params.bodyDedupOn ? "on" : "off"}</code>\n\n` +
        `<b>Allow rules:</b>\n${params.rulesText}`
      );
    },
    pauseButton: "⏸ Призупинити",
    resumeButton: "▶️ Відновити",
    deleteButton: "🗑 Видалити",
    allowRulesButton: "📋 Allow rules",
    settingsButton: "⚙️ Налаштування",
    editLabelButton: "✏️ Змінити мітку",
    clearLabelButton: "🧹 Прибрати мітку",
    setLabelButton: "🏷️ Додати мітку",
    backButton: "⬅️ Назад",
    deleteConfirmHeader: (address: string) =>
      `⚠️ Видалити цей email-аліас?\n\n📧 <code>${address}</code>\n\nМайбутні листи на цю адресу будуть відхилятися.`,
    moveButton: "📦 Перемістити в інший чат",
    moveToOwnDm: "👤 Мій приватний чат із ботом",
    moveOwnDmTitle: "ваш приватний чат",
    movePickerHeader: (address: string) =>
      `📦 Перемістити <code>${address}</code>\n\nОберіть, куди тепер має надходити пошта. Сама адреса не змінюється.`,
    moveNoTargets: (address: string) =>
      `📦 Перемістити <code>${address}</code>\n\nІнших чатів немає. Додайте бота до групи або каналу, де ви адміністратор, і спробуйте знову.`,
    movePickerSentToDm: (address: string) =>
      `📦 Перемістити <code>${address}</code>\n\nСписок чатів надіслано вам в особистий чат із ботом, щоб його не бачила ця група.`,
    movePickerDmBlocked: (address: string, bot: string | null) =>
      `📦 Перемістити <code>${address}</code>\n\nСписок ваших чатів показується лише в особистому чаті. Відкрийте ${bot ?? "особистий чат зі мною"}, натисніть «Почати», а потім знову натисніть «Перемістити» тут.`,
    moveConfirmHeader: (address: string, target: string) =>
      `📦 Перемістити <code>${address}</code> до <b>${target}</b>?\n\nПодальша пошта надходитиме туди. Форум починає із «Загального»; згодом можна надіслати в конкретну тему.`,
    topicHowTo: `💡 <b>Форум із темами?</b> Пошта надходить у «Загальне». Щоб доставляти в конкретну тему: відкрийте цю тему, надішліть там <code>/listemail</code>, торкніться аліаса, а потім натисніть «📌 Доставляти в цю тему».`,
    moveConfirmYes: "📦 Так, перемістити",
    moveConfirmCancel: "⬅️ Скасувати",
    moveDone: (address: string, target: string) =>
      `✅ <code>${address}</code> тепер доставляється в <b>${target}</b>.`,
    moveDeniedToast: "⛔ Ви більше не можете керувати цим аліасом.",
    moveDenied: (reason: string) => {
      const detail: Record<string, string> = {
        actor_not_admin: "Ви не адміністратор того чату.",
        not_admin: "Бот має бути адміністратором того каналу.",
        cannot_post: "Бот не може публікувати повідомлення в тому каналі.",
        not_member: "Бот не є учасником того чату.",
        cannot_send: "Боту заборонено надсилати повідомлення там.",
        foreign_dm: "Пошту можна перемістити лише у ваш власний приватний чат.",
        dm_not_here:
          "Спочатку відкрийте цей аліас у нашому приватному чаті, а потім перемістіть його туди — так я знатиму, що можу вам написати.",
        probe_failed: "Наразі не вдалося перевірити той чат. Спробуйте трохи згодом.",
        chat_migrated:
          "Той чат щойно оновлено до супергрупи, тому його адреса змінилася. Відкрийте меню переміщення знову, щоб обрати його заново.",
      };
      return `⛔ Переміщення скасовано.\n\n${detail[reason] ?? "Той чат не може отримувати пошту."}`;
    },
    topicButton: "📌 Доставляти в цю тему",
    topicGeneralButton: "📤 Доставляти в «Загальне»",
    topicSet: "✅ Пошта для цього аліаса тепер надходить у цю тему.",
    topicCleared: "✅ Пошта для цього аліаса тепер надходить у «Загальне».",
    deleteConfirmYes: "🗑 Так, видалити",
    deleteConfirmCancel: "⬅️ Залишити аліас",
  },
  allowRulesMenu: {
    addRuleButton: "➕ Додати правило",
    backButton: "⬅️ Назад",
    headerEmpty: (address: string, waiting: boolean) =>
      `📋 <b>${address}</b> — Allow Rules\n\n${waiting ? "⏳ Правил ще немає — чекаю на перший лист." : "⚠️ Немає правил — уся пошта відхиляється."}\n\nДодайте домен або email з поля From листів, на які чекаєте. Пересилаєте з Gmail? Спершу дозвольте google.com, щоб дійшов код підтвердження.`,
    headerWithRules: (address: string, count: number) =>
      `📋 <b>${address}</b> — правил: ${count}\n\nНатисніть ❌, щоб видалити правило.`,
  },
  aliasResolver: {
    ambiguous: (input: string) =>
      `❌ Аліас <code>${input}</code> відповідає кільком інбоксам. Використайте повну адресу (name@domain.tld), щоб усунути неоднозначність.`,
    forbidden: "⛔ Доступ заборонено.",
    notFoundDm: (input: string) =>
      `❌ Аліас <code>${input}</code> не знайдено. Список аліасів — /listemail.`,
    notFoundGroup: (input: string) =>
      `❌ Аліас <code>${input}</code> не знайдено в цьому чаті. Список — /listemail.`,
  },
  aliasActions: {
    deleteUsage: "Використання: /deleteemail <alias-name>",
    deleted: (address: string) =>
      `🗑 Аліас <code>${address}</code> видалено. Майбутні листи будуть відхилятися.`,
    pauseUsage: "Використання: /pauseemail <alias-name>",
    alreadyPaused: (address: string) => `⏸ Аліас <code>${address}</code> уже призупинений.`,
    paused: (address: string) =>
      `⏸ Аліас <code>${address}</code> призупинено. Листи відхилятимуться до відновлення.`,
    resumeUsage: "Використання: /resumeemail <alias-name>",
    alreadyActive: (address: string) => `✅ Аліас <code>${address}</code> уже активний.`,
    resumed: (address: string) =>
      `▶️ Аліас <code>${address}</code> відновлено. Листи знову доставлятимуться.`,
    resumedNoRules: (address: string) =>
      `▶️ Аліас <code>${address}</code> відновлено. Ця адреса відхиляє всю пошту, доки ви не дозволите відправника. Найшвидше: прийміть перший лист, а потім дозвольте його відправника одним дотиком.`,
    pausedToast: "Призупинено.",
    resumedToast: "Відновлено.",
    deletedToast: "Видалено.",
    keptToast: "Залишено.",
    routingChanged:
      "⚠️ Цей аліас змінився, поки ви вирішували — можливо, його перенесено в інший чат. Нічого не виконано. Відкрийте його знову, щоб побачити поточний стан.",
    cancelledToast: "Скасовано.",
  },
  settingsCommand: {
    usage: [
      "Використання: /settings <alias-name> [plaintext|html]",
      "Використання: /settings <alias-name> dedup <on|off>",
      "Використання: /settings <alias-name> privacy <on|off>",
      "Використання: /settings notices <on|off>",
    ].join("\n"),
    renderModeSet: (address: string, mode: string, guidance: string) =>
      `✅ Режим відображення для <code>${address}</code> встановлено на <b>${mode}</b>.\n${guidance}`,
    bodyDedupSet: (address: string, on: boolean, guidance: string) =>
      `✅ Дедуплікацію тіла для <code>${address}</code> встановлено на <b>${on ? "on" : "off"}</b>.\n${guidance}`,
    privacySet: (address: string, on: boolean, guidance: string) =>
      `✅ Privacy mode для <code>${address}</code> встановлено на <b>${on ? "on" : "off"}</b>.\n${guidance}`,
    header: (address: string) => `⚙️ Налаштування для <code>${address}</code>`,
    renderModeLine: (mode: string) => `Режим відображення: <b>${mode}</b>`,
    privacyLine: (on: boolean) => `Privacy mode: <b>${on ? "on" : "off"}</b>`,
    bodyDedupLine: (on: boolean) => `Дедуплікація тіла: <b>${on ? "on" : "off"}</b>`,
    privacyButton: "Privacy",
    bodyDedupButton: "Дедуп",
    backButton: "⬅️ Назад",
    invalidModeToast: "Невірний режим",
    modeSetToast: (mode: string) => `✅ Режим встановлено: ${mode}`,
    bodyDedupToast: (on: boolean) => `Дедуплікацію тіла ${on ? "увімкнено" : "вимкнено"}`,
    privacyToast: (on: boolean) => `Privacy mode ${on ? "увімкнено" : "вимкнено"}`,
    accountHeader: "<b>Обліковий запис</b>",
    rejectionNoticesLine: (on: boolean) =>
      `Сповіщення про відхилених відправників: <b>${on ? "on" : "off"}</b>`,
    rejectionNoticesGuidance:
      "Коли аліас, який уже отримує пошту, відхиляє відправника, бот повідомляє про це в цьому чаті, не частіше ніж 3 рази на добу.",
    rejectionNoticesButton: "Сповіщення про відхилених відправників",
    rejectionNoticesSet: (on: boolean) =>
      `✅ Сповіщення про відхилених відправників встановлено на <b>${on ? "on" : "off"}</b>.`,
    rejectionNoticesToast: (on: boolean) =>
      `Сповіщення про відхилених відправників ${on ? "увімкнено" : "вимкнено"}`,
  },
  allowCommand: {
    usage: `Використання:
  /allow add <alias_or_address> <email_or_domain>
  /allow remove <alias_or_address> <email_or_domain>
  /allow list <alias_or_address>

Приклади:
  /allow add alerts-ab12cd@example.com github.com
  /allow add alerts-ab12cd user@example.com
  /allow list alerts-ab12cd`,
    aliasNotFound: (alias: string) => `❌ Аліас <code>${alias}</code> не знайдено.`,
    listEmpty: (alias: string, waiting: boolean) =>
      `📋 Для <code>${alias}</code> немає allow rules.\n\n${waiting ? "Аліас чекає на перший лист." : "Зараз уся пошта відхиляється."}`,
    listHeader: (alias: string, lines: string) =>
      `📋 Allow rules для <code>${alias}</code>:\n\n${lines}`,
    removed: (alias: string, value: string) =>
      `✅ Видалено allow rule для <code>${alias}</code>: ${value}`,
    removeNotFound: (alias: string, value: string) =>
      `ℹ️ Для <code>${alias}</code> немає allow rule ${value}.`,
    resendHint:
      "Нещодавно лист на цей аліас повернуто відправнику, і його не збережено. Якщо він був від цього відправника, попросіть надіслати його ще раз.",
    retryHint: "Надішліть нове значення сюди.",
    invalidFormat:
      "❌ Невірний формат. Введіть домен (наприклад <code>github.com</code>) або email (наприклад <code>user@example.com</code>).",
    alreadyExists: (address: string, icon: string, value: string) =>
      `ℹ️ Allow rule вже існує для <code>${address}</code>: ${icon} ${value}`,
    added: (address: string, icon: string, value: string) =>
      `✅ Додано allow rule для <code>${address}</code>: ${icon} ${value}`,
    subscriptionInactive: (address: string) =>
      `⛔ <code>${address}</code> не прив'язаний до активного hosted-акаунта.`,
    limitReached: (address: string, used: number | undefined, limit: number, more: string) =>
      `📦 Досягнуто ліміт плану для <code>${address}</code>: ${used ?? limit}/${limit} allow rules. ${more}`,
    createUnavailable: "❌ Створення allow rules зараз недоступне. Спробуйте пізніше.",
    addRulePrompt: (fullAddress: string) =>
      `📋 Додати allow rule для <code>${fullAddress}</code>\n\nПравило звіряється з адресою в полі From листа. Правило для домену охоплює лише цей точний домен: <code>github.com</code> не охоплює <code>mail.github.com</code>. Натисніть швидкий варіант або надішліть домен (наприклад <code>github.com</code>) чи email (наприклад <code>user@example.com</code>).`,
    addingToast: "Додаю…",
    removedToast: "Правило видалено.",
  },
  label: {
    usage: "Використання: /label <alias-name> <text>\n• Очистити: /label <alias-name> --clear",
    cleared: (address: string) => `🧹 Мітку для <code>${address}</code> прибрано.`,
    tooLong: "❌ Мітка задовга. Максимум 64 символи.",
    setSuccess: (label: string, address: string) =>
      `🏷️ Мітку встановлено: <b>${label}</b> · <code>${address}</code>`,
    prompt: (address: string, currentLabel: string | null) => {
      const current = currentLabel ? `\n\nПоточна мітка: <b>${currentLabel}</b>` : "";
      return `🏷️ Встановити мітку для <code>${address}</code>${current}\n\nНадішліть нову мітку (макс. 64 символи) або натисніть Скасувати.`;
    },
    cancelButton: "✖ Скасувати",
    clearedToast: "Мітку прибрано.",
    cancelledToast: "Скасовано.",
    emptyInput: "❌ Мітка не може бути порожньою. Спробуйте ще раз або натисніть Скасувати.",
  },
  billingCommands: {
    planSelfHosted:
      "ℹ️ Білінг не увімкнено в self-hosted режимі. /plan доступна лише в hosted-сервісі.",
    usageSelfHosted:
      "ℹ️ Білінг не увімкнено в self-hosted режимі. /usage доступна лише в hosted-сервісі.",
    billingSelfHosted:
      "ℹ️ Білінг не увімкнено в self-hosted режимі. /billing доступна лише в hosted-сервісі.",
    usageUnavailable: "❌ Дані використання тимчасово недоступні. Спробуйте трохи пізніше.",
    billingUnavailable: "❌ Дані білінгу тимчасово недоступні. Спробуйте трохи пізніше.",
    manualBilling: (contact: string) =>
      `ℹ️ Self-serve платежі недоступні для вашого акаунта.\n\n` +
      `Вашим планом особисто керує оператор — зверніться до ${contact}, щоб оновити, продовжити, скасувати план або поставити питання щодо білінгу.`,
    manualBillingDonation: (contact: string) =>
      `ℹ️ Цей сервер працює на моделі донатів — підписки тут не продаються.\n\n` +
      `Потрібні вищі ліміти? Напишіть ${contact}, щоб обговорити ваш випадок.\n` +
      `Якщо бот вам корисний, підтримайте проєкт через /donate — донати є подарунком, а не оплатою послуг.`,
  },
  donate: {
    title: "☕ Підтримати проєкт",
    body: "Цей бот безкоштовний і підтримується як особистий проєкт.\nЯкщо він вам корисний — невелика донація допомагає тримати його живим.\n\nДонати — це подарунок, а не оплата сервісу. Жодних перків за донат немає.",
    button: "💛 Підтримати",
    unavailable: "ℹ️ Донати не налаштовані на цьому інстансі.",
  },
  privacy: {
    text: (supportContact: string | null, policyUrl: string | null) =>
      `<b>🔒 Конфіденційність</b>

Бот зберігає лише дані, необхідні для доставки пошти у ваші чати Telegram:

• <b>Акаунт Telegram:</b> ваш id, юзернейм, код мови
• <b>Чати:</b> id і назви чатів, де встановлений бот
• <b>Аліаси:</b> створені вами email-адреси та їхні налаштування
• <b>Журнал доставки:</b> метадані листів (відправник, тема, час, обсяг) для квот і політики зберігання
• <b>Білінг:</b> план, статус підписки, посилання на платежі (якщо застосовно)
• <b>Сповіщення про повернені листи:</b> коли лист повертається, бо жодне allow rule йому не відповідає, домен відправника зберігається до 7 днів, щоб запропонувати дозвіл одним дотиком
• <b>Нагадування:</b> коли надіслано єдине нагадування, що на ваш перший аліас ще не надійшло листів

Тіла листів і вкладення зберігаються лише в межах терміну вашого тарифу, після чого видаляються.

<b>Ваші права</b>
• <b>Доступ / експорт:</b> виконайте /export_me, щоб завантажити JSON-копію ваших даних
• <b>Видалення:</b> виконайте /delete_me
• <b>Відкликання згоди:</b> припиніть користуватися ботом і виконайте /delete_me

${policyUrl ? `Повна політика: ${policyUrl}\n` : ""}${supportContact ? `Контакт: ${supportContact}` : ""}`.trim(),
  },
  deleteMe: {
    prompt: (aliasCount: number, deliveryCount: number, billingCount: number) =>
      `<b>⚠️ Видалити всі ваші дані?</b>

Буде остаточно видалено:
• ${aliasCount} email-${ukPlural(aliasCount, "аліас", "аліаси", "аліасів")} і пов'язані правила allow
• ${deliveryCount} ${ukPlural(deliveryCount, "запис", "записи", "записів")} журналу доставки (вкл. тіла листів і вкладення)
• ${billingCount} ${ukPlural(billingCount, "запис", "записи", "записів")} білінгу
• Лічильники використання, кастомні домени, акаунт

Цю дію <b>неможливо скасувати</b>. Підтвердіть, щоб продовжити.`,
    confirmButton: "🗑 Так, видалити все",
    cancelButton: "✖ Скасувати",
    activeSubscription: (contact: string) =>
      `⛔ У вашому акаунті є застарілі записи білінгу, які оператор має перевірити перед видаленням. Напишіть ${contact}, щоб їх очистити, потім знову виконайте /delete_me.`,
    success: "✅ Ваші дані видалено. Дякуємо за використання бота — до зустрічі 👋",
    cancelled: "Видалення скасовано. Дані не змінено.",
    failed: "❌ Не вдалося видалити. Зверніться до оператора.",
    partial:
      "⚠️ Акаунт і записи в базі видалено, але деякі збережені файли листів не вдалося видалити або перевірити. Зверніться до оператора для завершення видалення.",
  },
  exportMe: {
    preparing: "⏳ Готую ваш експорт… хвилинку.",
    caption:
      "Експорт ваших даних (JSON). Тіла листів і вмісту вкладень не включено — за потреби запросіть їх в оператора.",
    noData: "ℹ️ Немає що експортувати — для вашого акаунту записів не знайдено.",
    rateLimited: (retryAfterSeconds: number) =>
      `⏳ Зачекайте ${retryAfterSeconds} с перед наступним експортом.`,
    tooLarge:
      "⚠️ Ваш експорт завеликий для надсилання через Telegram. Зверніться до оператора, щоб отримати його іншим способом.",
    failed: "❌ Не вдалося створити експорт. Спробуйте ще раз або зверніться до оператора.",
  },
  botCommands: [
    { command: "start", description: "Розпочати" },
    { command: "newemail", description: "Створити новий email-аліас" },
    { command: "listemail", description: "Список ваших email-аліасів" },
    { command: "language", description: "Змінити мову бота" },
    { command: "usage", description: "Використання за цей місяць" },
    { command: "donate", description: "Підтримати проєкт" },
    { command: "privacy", description: "Політика конфіденційності" },
    { command: "export_me", description: "Завантажити JSON-копію ваших даних" },
    { command: "delete_me", description: "Видалити всі ваші дані" },
    { command: "help", description: "Показати довідку" },
  ],
  usageSummary: {
    planTitle: "<b>📦 План</b>",
    name: "Назва",
    status: "Статус",
    renewsEnds: "Поновлення/завершення",
    limits: "<b>Ліміти</b>",
    aliases: "Аліаси",
    allowRules: "Allow rules",
    acceptedEmailsMonth: "Прийняті листи / місяць",
    acceptedEmailsHourPerAlias: "Прийняті листи / година, на аліас",
    egressMonth: "Egress / місяць",
    storage: "Сховище",
    maxMessageSize: "Макс. розмір повідомлення",
    retention: "Зберігання",
    days: "днів",
    customDomains: "Власні домени",
    usageTitle: (month: string) => `<b>📊 Використання — ${month}</b>`,
    plan: "План",
    inboundThisMonth: "<b>Вхідна пошта цього місяця</b>",
    acceptedBillable: "Прийнято (враховується в місячному ліміті)",
    rejected: "Відхилено",
    deliveredTelegram: "Доставлено в Telegram",
    telegramFailures: "Невдалі доставки в Telegram",
    pendingRetrying: "Очікує / retrying",
    billableNote:
      "<i>Примітка: невдалі доставки в Telegram і повідомлення в очікуванні все одно враховуються в місячному ліміті, бо email був прийнятий в обробку.</i>",
    bandwidthStorage: "<b>Трафік і сховище</b>",
    egress: "Egress",
    account: "<b>Акаунт</b>",
    billingTitle: "<b>💳 Білінг</b>",
    accountName: "Акаунт",
    thisMonth: (month: string) => `<b>Цей місяць — ${month}</b>`,
  },
  activationNotice: {
    bouncedFromDomain: (address: string, domain: string) =>
      `Лист на <code>${address}</code> від <code>${domain}</code> повернуто відправнику: жодне allow rule йому не відповідає. Правило звіряється з адресою в полі From листа.`,
    bouncedNoSender: (address: string) =>
      `Лист на <code>${address}</code> повернуто відправнику: жодне allow rule не відповідає його відправнику.`,
    bouncedNoRules: (address: string) =>
      `Лист на <code>${address}</code> повернуто відправнику: у цього аліаса ще немає allow rules.`,
    allowDomainButton: (domain: string) => `Дозволити ${domain}`,
    added: (address: string, domain: string) =>
      `Додано allow rule для <code>${address}</code>: <code>${domain}</code>. Воно дозволяє всі адреси на <code>${domain}</code>.`,
    alreadyAllowed: (address: string, domain: string) =>
      `<code>${address}</code> вже має allow rule для <code>${domain}</code>. Воно дозволяє всі адреси на <code>${domain}</code>.`,
    expired: "Ця кнопка вже недійсна.",
    ruleLimit: (address: string, domain: string, limit: number) =>
      `Не вдалося дозволити <code>${domain}</code> для <code>${address}</code>: досягнуто ліміту в ${limit} allow rules.`,
    addFailed: (address: string, domain: string) =>
      `Не вдалося дозволити <code>${domain}</code> для <code>${address}</code>.`,
    resendHint: "Повернутий лист не збережено. Попросіть відправника надіслати його ще раз.",
    tryAgainToast: "Не вдалося додати правило. Спробуйте ще раз.",
  },
  rejectionNotice: {
    rejectedFromDomain: (address: string, domain: string) =>
      `Лист від <code>${domain}</code> на <code>${address}</code> відхилено: цей відправник не дозволений. Лист не збережено.`,
    rejectedNoSender: (address: string) =>
      `Лист на <code>${address}</code> відхилено: його відправник не дозволений. Лист не збережено.`,
    turnOffButton: "Вимкнути ці сповіщення",
    turnedOffToast:
      "Сповіщення про відхилених відправників вимкнено. Увімкнути їх знову можна в /settings.",
  },
  quotaNotice: {
    higherLimitsContact: (contact: string) => `Потрібні вищі ліміти? Напишіть ${contact}.`,
    monthlyEmailLimit: (planName: string, limit: number, higherLimits: string) =>
      `⚠️ <b>Ваша скринька досягла місячного ліміту плану ${planName} — ${limit} листів.</b>\n` +
      `Нові вхідні листи повертаються відправникам, доки лічильник не скинеться 1-го числа.\n` +
      `Використайте /usage, щоб переглянути цей місяць.\n` +
      higherLimits,
    storageLimit: (planName: string, higherLimits: string) =>
      `⚠️ <b>Ваше сховище на плані ${planName} заповнене.</b>\n` +
      `Нові вхідні листи повертаються відправникам.\n` +
      `Збережені листи й вкладення видаляються автоматично, коли минає термін їх зберігання.\n` +
      higherLimits,
    subscriptionInactive: () =>
      `⚠️ <b>Ваша підписка неактивна, тому вхідні листи повертаються відправникам.</b>\n` +
      `Використайте /billing, щоб перевірити стан плану.`,
    approachingMonthlyLimit: (
      planName: string,
      used: number,
      limit: number,
      higherLimits: string,
    ) =>
      `⏳ <b>Ви використали ${used} із ${limit} листів на місяць плану ${planName}.</b>\n` +
      `Після досягнення ліміту нові листи повертатимуться відправникам, доки лічильник не скинеться 1-го числа.\n` +
      `Використайте /usage для деталей.\n` +
      higherLimits,
  },
} as const;
