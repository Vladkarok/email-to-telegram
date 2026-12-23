ALTER TABLE "delivery_logs" ADD COLUMN "reserved_attachment_bytes" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "delivery_logs" ADD COLUMN "pending_photo_ids" uuid[];--> statement-breakpoint
ALTER TABLE "delivery_logs" ADD COLUMN "photos_due_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "idx_log_photos_due" ON "delivery_logs" USING btree ("photos_due_at") WHERE photos_due_at IS NOT NULL;