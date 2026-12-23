import {
  pgTable,
  bigint,
  varchar,
  timestamp,
  uuid,
  integer,
  index,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { emailAddresses } from "./aliases.js";
import { users } from "./users.js";

// ─── alias_activation ────────────────────────────────────────────────────────
// One row per alias, written by three independent paths:
//
// - Delivery writes `first_delivered_at` once, after the first Telegram text
//   message of any delivery to the alias succeeded. An alias with that marker
//   (or with any surviving succeeded delivery attempt) is "working".
// - "Accept the first mail" opens a short window (`accept_first_until`) in
//   which one authenticated mail gets in without an allow rule. The queue
//   closes it together with that mail's delivery log and keeps the rule its
//   sender would need (`first_mail_sender`) for the one-tap allow under the
//   mail. A tap nulls that at once, the cleanup loop after 7 days.
// - The bounce notice for a not-yet-working alias claims the row: the claim
//   spends one of a small lifetime budget (`claims_used`), stamps
//   `last_claim_at` for the rolling 24 h window, and issues a fresh one-tap
//   token that expires with `expires_at`. `domain` is the only piece of
//   sender data a claim stores: the header From domain of the latest claim, set only
//   when that domain authenticated the message. The cleanup loop nulls
//   `token` and `domain` once `expires_at` passes.
//
// `chat_id` and `routing_version` snapshot the alias at claim time; the
// one-tap button only works while the alias still matches them. The alias
// row itself is never written by this feature. Deleting the alias deletes
// this row (FK cascade), which is also how /delete_me reaches it.

export const aliasActivation = pgTable(
  "alias_activation",
  {
    aliasId: uuid("alias_id")
      .primaryKey()
      .references(() => emailAddresses.id, { onDelete: "cascade" }),
    firstDeliveredAt: timestamp("first_delivered_at", { withTimezone: true }),
    claimsUsed: integer("claims_used").notNull().default(0),
    lastClaimAt: timestamp("last_claim_at", { withTimezone: true }),
    firstNoticeAt: timestamp("first_notice_at", { withTimezone: true }),
    token: varchar("token", { length: 22 }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    domain: varchar("domain", { length: 253 }),
    chatId: bigint("chat_id", { mode: "bigint" }),
    routingVersion: integer("routing_version"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    firstSentAt: timestamp("first_sent_at", { withTimezone: true }),
    acceptFirstUntil: timestamp("accept_first_until", { withTimezone: true }),
    // No foreign key: the log may be purged first, and this row outlives it.
    firstMailLogId: uuid("first_mail_log_id"),
    firstMailSender: varchar("first_mail_sender", { length: 320 }),
    firstMailAt: timestamp("first_mail_at", { withTimezone: true }),
  },
  (t) => [
    // The cleanup pass only visits rows that still hold a token or a domain.
    index("idx_alias_activation_expiry")
      .on(t.expiresAt)
      .where(sql`token IS NOT NULL OR domain IS NOT NULL`),
    check("chk_alias_activation_claims_nonnegative", sql`${t.claimsUsed} >= 0`),
  ],
);

export type AliasActivation = typeof aliasActivation.$inferSelect;
export type NewAliasActivation = typeof aliasActivation.$inferInsert;

// ─── sender_rejection_notices ────────────────────────────────────────────────
// One row per notice claimed for a working alias that rejected a sender at
// the raw stage. The rows only enforce the limits: at most 3 per owner per
// rolling 24 h, and at most one per (alias, sender domain) per 7 days.
// `domain_hash` is the hex SHA-256 of the lowercased header From domain (of
// '' when the mail had no usable one); the domain itself is never stored
// here. The cleanup loop deletes rows older than 7 days. Deleting the owner
// or the alias deletes the rows (FK cascade).

export const senderRejectionNotices = pgTable(
  "sender_rejection_notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: bigint("user_id", { mode: "bigint" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    aliasId: uuid("alias_id")
      .notNull()
      .references(() => emailAddresses.id, { onDelete: "cascade" }),
    domainHash: varchar("domain_hash", { length: 64 }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_sender_rejection_notices_user_sent").on(t.userId, t.sentAt),
    index("idx_sender_rejection_notices_alias_domain_sent").on(t.aliasId, t.domainHash, t.sentAt),
  ],
);

export type SenderRejectionNotice = typeof senderRejectionNotices.$inferSelect;
