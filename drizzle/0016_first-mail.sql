ALTER TABLE "delivery_logs" ADD COLUMN "first_mail_sender" varchar(320);--> statement-breakpoint
ALTER TABLE "alias_activation" ADD COLUMN "accept_first_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "idx_log_first_mail_sender" ON "delivery_logs" USING btree ("received_at") WHERE first_mail_sender IS NOT NULL;