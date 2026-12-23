# email-to-telegram

Alias email che consegnano la posta su Telegram. Crea un indirizzo da un bot
Telegram, scegli chi può scriverti e leggi i messaggi in una chat privata, in
un gruppo o in un topic del forum.

[English](README.md) · [Українська](README.uk.md) · [中文](README.zh-CN.md) ·
[Français](README.fr.md) · Italiano

<img src="docs/assets/demo.webp" alt="Demo: crea un alias, invia un'email, ricevila su Telegram" width="380" />

## Due modi per usarlo

**Il bot ospitato.** Apri [@tgemails_Bot](https://t.me/tgemails_Bot), invia
`/start` e tocca **Crea il mio primo indirizzo**, oppure invia direttamente
`/newemail`. Un nuovo indirizzo rifiuta tutta la posta finché non autorizzi un
mittente. Tocca **Accetta la prima email** per far entrare una sola email e poi
autorizzarne il mittente, oppure inserisci tu il mittente. Non servono dominio,
server o account Cloudflare. C'è un piano gratuito: `/plan` nel bot ne mostra i
limiti attuali. Se ti serve di più, scrivi a [@yolovlad](https://t.me/yolovlad).

La documentazione del bot ospitato (in inglese) è sul
[sito del progetto](https://vladkarok.github.io/email-to-telegram/). Se qualcosa
non funziona, parti dalla
[pagina di supporto](https://vladkarok.github.io/email-to-telegram/hosted/support/).
Prima di farci affidamento, leggi le
[regole d'uso](https://vladkarok.github.io/email-to-telegram/hosted/acceptable-use/)
e l'[informativa sulla privacy](https://vladkarok.github.io/email-to-telegram/hosted/privacy-and-data-requests/).

**Il tuo server.** Il codice è rilasciato con licenza MIT. Cloudflare Email
Routing riceve la posta per il tuo dominio, un piccolo Worker controlla
l'alias e un'applicazione Node sul tuo server consegna il messaggio su
Telegram. La guida al deploy è in inglese:
[First deployment guide](README.md#first-deployment-guide).

## A cosa serve

- avvisi da applicazioni, server e monitoraggio della disponibilità
- notifiche di CI, deploy e GitHub
- notifiche SaaS che si perdono in una casella troppo piena
- automazioni che sanno inviare un'email, come un flusso Power Automate
- gli avvisi di un team in un unico gruppo o topic Telegram

Il bot funziona in una sola direzione, per scelta. Non invia mai email. Le
copie salvate di messaggi e allegati scadono (dopo 7 giorni con il piano
gratuito), mentre Telegram conserva i messaggi consegnati.

## Modello di fiducia

Non usare questo progetto come cassaforte né per trasmettere segreti, codici di
recupero, password, documenti medici, legali o finanziari o altri contenuti
molto riservati.

Chi può vedere la tua posta:

- Cloudflare (instrada la posta in arrivo) e Telegram (conserva i messaggi consegnati)
- l'operatore del server e chiunque abbia accesso ai suoi backup
- chiunque abbia accesso alla chat Telegram di destinazione
- chiunque abbia accesso al token del bot

Qui Telegram è un canale comodo, non un sistema di allerta per le emergenze.

## Comandi del bot

| Comando                                  | Cosa fa                                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| `/start`                                 | Apre il menu di gestione nella chat privata                                             |
| `/newemail [nome]`                       | Crea un alias per la chat o il topic corrente                                           |
| `/listemail`                             | Elenca i tuoi alias                                                                     |
| `/pauseemail <nome>`                     | Mette in pausa un alias                                                                 |
| `/resumeemail <nome>`                    | Riattiva un alias in pausa                                                              |
| `/deleteemail <nome>`                    | Elimina un alias                                                                        |
| `/settings <nome>`                       | Formato, rimozione dei duplicati, modalità privacy                                      |
| `/settings notices on\|off`              | Attiva o disattiva gli avvisi sui mittenti rifiutati                                    |
| `/label <nome> <testo>`                  | Assegna a un alias una breve etichetta (`--clear` la rimuove)                           |
| `/allow add <nome> <email_o_dominio>`    | Autorizza un mittente                                                                   |
| `/allow remove <nome> <email_o_dominio>` | Revoca un'autorizzazione                                                                |
| `/allow list <nome>`                     | Mostra i mittenti autorizzati                                                           |
| `/usage`                                 | Utilizzo di questo mese e limiti (bot ospitato)                                         |
| `/plan`                                  | Piano attuale e relativi limiti (bot ospitato)                                          |
| `/billing`                               | Stato della fatturazione e dettagli del piano (bot ospitato)                            |
| `/donate`                                | Sostiene il progetto (bot ospitato)                                                     |
| `/privacy`                               | Mostra quali dati conserva il bot e i tuoi diritti su di essi                           |
| `/export_me`                             | Scarica una copia JSON dei tuoi dati (solo in chat privata)                             |
| `/delete_me`                             | Elimina il tuo account e i dati archiviati (solo in chat privata; log e backup scadono) |
| `/language`                              | Cambia la lingua del bot                                                                |
| `/help`                                  | Aiuto                                                                                   |

## Licenza

[MIT](LICENSE)
