import {
  pgTable,
  bigint,
  varchar,
  boolean,
  timestamp,
  uuid,
  integer,
  smallint,
  text,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./users.js";
import { emailAddresses } from "./aliases.js";

// ─── delivery_logs ───────────────────────────────────────────────────────────

export const deliveryLogs = pgTable(
  "delivery_logs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    emailAddressId: uuid("email_address_id")
      .notNull()
      .references(() => emailAddresses.id, { onDelete: "cascade" }),
    userId: bigint("user_id", { mode: "bigint" }).references(() => users.id),
    messageIdHeader: varchar("message_id_header", { length: 998 }),
    bodySha256: varchar("body_sha256", { length: 64 }),
    bodyDedupApplied: boolean("body_dedup_applied").notNull().default(false),
    envelopeFrom: varchar("envelope_from", { length: 320 }),
    headerFrom: varchar("header_from", { length: 320 }),
    subject: text("subject"),
    metadataCiphertext: text("metadata_ciphertext"),
    metadataEncryptionMode: varchar("metadata_encryption_mode", { length: 20 })
      .notNull()
      .default("none"),
    metadataWrappedDek: text("metadata_wrapped_dek"),
    metadataKekKeyId: varchar("metadata_kek_key_id", { length: 255 }),
    metadataEncryptedAt: timestamp("metadata_encrypted_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    // Set when the primary delivery path claims the log as "processing". Lets
    // the retry worker tell an in-progress delivery from one stranded by a
    // crashed process: a "processing" row is only retried once this is stale.
    processingStartedAt: timestamp("processing_started_at", { withTimezone: true }),
    rawSizeBytes: integer("raw_size_bytes"),
    rawEmailPath: varchar("raw_email_path", { length: 512 }),
    rawEmailEncryptionMode: varchar("raw_email_encryption_mode", { length: 20 })
      .notNull()
      .default("none"),
    rawEmailWrappedDek: text("raw_email_wrapped_dek"),
    rawEmailKekKeyId: varchar("raw_email_kek_key_id", { length: 255 }),
    rawEmailEncryptedAt: timestamp("raw_email_encrypted_at", { withTimezone: true }),
    hasAttachments: boolean("has_attachments").notNull().default(false),
    // Attachment bytes the queue stage charged to the user's storage before
    // any attachment row existed. Meaningful only while processing_started_at
    // is NULL: preparation hands the bytes over to the attachment rows. See
    // storage/attachmentReservation.ts.
    reservedAttachmentBytes: bigint("reserved_attachment_bytes", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    // Photos (attachment ids) of a delivered log that have not reached the
    // chat yet, and when the retry worker may send them.
    pendingPhotoIds: uuid("pending_photo_ids").array(),
    // Subset safe for the next upload pass. Consumed on claim,
    // so old rows and interrupted attempts fall back to links.
    retryPhotoIds: uuid("retry_photo_ids").array(),
    photoRetryStage: smallint("photo_retry_stage").notNull().default(0),
    photosDueAt: timestamp("photos_due_at", { withTimezone: true }),
    // For a mail that "Accept the first mail" let in: the allow rule its sender
    // needs, offered under the mail (activation/firstMail.ts). NULL for any
    // other mail, once the rule is added, and after 7 days.
    firstMailSender: varchar("first_mail_sender", { length: 320 }),
    finalStatus: varchar("final_status", { length: 20 }).notNull().default("received"),
    billable: boolean("billable").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_log_user_time").on(t.userId, t.receivedAt),
    index("idx_log_alias_time").on(t.emailAddressId, t.receivedAt),
    index("idx_log_message_id").on(t.messageIdHeader),
    index("idx_log_body_hash").on(t.bodySha256),
    // Unique partial indexes enforce dedup at the DB level, closing the
    // SELECT-then-INSERT race when two requests arrive simultaneously.
    uniqueIndex("idx_log_dedup_msgid")
      .on(t.emailAddressId, t.messageIdHeader)
      .where(sql`message_id_header IS NOT NULL`),
    uniqueIndex("idx_log_dedup_bodyhash")
      .on(t.emailAddressId, t.bodySha256)
      .where(sql`body_sha256 IS NOT NULL AND body_dedup_applied = true`),
    // The delivery backlog (non-final rows, NON_FINAL_DELIVERY_STATUSES in
    // repos/deliveryLogs.ts): keeps the /metrics backlog query off a full
    // scan. Stays small, since rows leave it once they reach a final status.
    index("idx_log_backlog_received")
      .on(t.receivedAt)
      .where(sql`final_status IN ('received', 'processing', 'retrying', 'failed')`),
    // Delivered logs that still owe photos: few, and polled by every retry run.
    index("idx_log_photos_due")
      .on(t.photosDueAt)
      .where(sql`photos_due_at IS NOT NULL`),
    // The cleanup pass only visits logs that still hold a first-mail sender.
    index("idx_log_first_mail_sender")
      .on(t.receivedAt)
      .where(sql`first_mail_sender IS NOT NULL`),
  ],
);

// ─── delivery_attempts ───────────────────────────────────────────────────────

export const deliveryAttempts = pgTable(
  "delivery_attempts",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    deliveryLogId: uuid("delivery_log_id")
      .notNull()
      .references(() => deliveryLogs.id, { onDelete: "cascade" }),
    attemptNo: smallint("attempt_no").notNull(),
    targetChatId: bigint("target_chat_id", { mode: "bigint" }).notNull(),
    targetThreadId: bigint("target_thread_id", { mode: "bigint" }),
    telegramMessageId: bigint("telegram_message_id", { mode: "bigint" }),
    status: varchar("status", { length: 20 }).notNull(),
    errorText: text("error_text"),
    // Coarse class of the send failure (see telegram/errorClassifier.ts).
    // NULL on succeeded attempts and on rows from before the column existed.
    errorClass: varchar("error_class", { length: 32 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_attempt_log").on(t.deliveryLogId),
    // One row per (log, attempt). Lets the post-send persistence retry be
    // idempotent: a re-run of the same transaction conflicts instead of
    // inserting a duplicate attempt row that would skew the retry budget.
    uniqueIndex("idx_attempt_log_no").on(t.deliveryLogId, t.attemptNo),
  ],
);

// ─── delivery_view_links ─────────────────────────────────────────────────────

export const deliveryViewLinks = pgTable(
  "delivery_view_links",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    deliveryLogId: uuid("delivery_log_id")
      .notNull()
      .references(() => deliveryLogs.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    viewedAt: timestamp("viewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("idx_delivery_view_link_token_hash").on(t.tokenHash),
    uniqueIndex("idx_delivery_view_link_delivery_log").on(t.deliveryLogId),
    index("idx_delivery_view_link_expires").on(t.expiresAt),
  ],
);

// ─── Type exports ─────────────────────────────────────────────────────────────

export type DeliveryLog = typeof deliveryLogs.$inferSelect;
export type NewDeliveryLog = typeof deliveryLogs.$inferInsert;
export type DeliveryAttempt = typeof deliveryAttempts.$inferSelect;
export type NewDeliveryAttempt = typeof deliveryAttempts.$inferInsert;
export type DeliveryViewLink = typeof deliveryViewLinks.$inferSelect;
export type NewDeliveryViewLink = typeof deliveryViewLinks.$inferInsert;
