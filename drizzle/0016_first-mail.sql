ALTER TABLE "alias_activation" ADD COLUMN "accept_first_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "alias_activation" ADD COLUMN "first_mail_log_id" uuid;--> statement-breakpoint
ALTER TABLE "alias_activation" ADD COLUMN "first_mail_sender" varchar(320);--> statement-breakpoint
ALTER TABLE "alias_activation" ADD COLUMN "first_mail_at" timestamp with time zone;