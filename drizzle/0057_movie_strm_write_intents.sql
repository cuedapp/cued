ALTER TABLE "managed_strm_movies" ADD COLUMN "revision" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "managed_strm_movies" ADD COLUMN "published_identity" text;--> statement-breakpoint
ALTER TABLE "managed_strm_movies" ADD COLUMN "pending_write" jsonb;