CREATE TABLE "sender_rejection_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" bigint NOT NULL,
	"alias_id" uuid NOT NULL,
	"domain_hash" varchar(64) NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "rejection_notices_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- compat: safe, constraint on the new empty sender_rejection_notices table
ALTER TABLE "sender_rejection_notices" ADD CONSTRAINT "sender_rejection_notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- compat: safe, constraint on the new empty sender_rejection_notices table
ALTER TABLE "sender_rejection_notices" ADD CONSTRAINT "sender_rejection_notices_alias_id_email_addresses_id_fk" FOREIGN KEY ("alias_id") REFERENCES "public"."email_addresses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_sender_rejection_notices_user_sent" ON "sender_rejection_notices" USING btree ("user_id","sent_at");--> statement-breakpoint
CREATE INDEX "idx_sender_rejection_notices_alias_domain_sent" ON "sender_rejection_notices" USING btree ("alias_id","domain_hash","sent_at");