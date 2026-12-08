CREATE TABLE "managed_strm_movie_removals" (
	"integration_id" uuid NOT NULL,
	"tmdb_id" integer NOT NULL,
	"revision" text NOT NULL,
	"managed_revision" uuid NOT NULL,
	"relative_path" text NOT NULL,
	"refresh_jellyfin" boolean NOT NULL,
	"completed" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_strm_movie_removals" ADD CONSTRAINT "managed_strm_movie_removals_integration_id_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "managed_strm_movie_removals_integration_tmdb_idx" ON "managed_strm_movie_removals" USING btree ("integration_id","tmdb_id");