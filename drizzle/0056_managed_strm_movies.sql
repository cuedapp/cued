CREATE TABLE "managed_strm_movies" (
	"integration_id" uuid NOT NULL,
	"tmdb_id" integer NOT NULL,
	"external_id" text NOT NULL,
	"relative_path" text NOT NULL,
	"stream_fingerprint" text NOT NULL,
	"requester_id" uuid
);
--> statement-breakpoint
ALTER TABLE "managed_strm_movies" ADD CONSTRAINT "managed_strm_movies_integration_id_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "managed_strm_movies" ADD CONSTRAINT "managed_strm_movies_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "managed_strm_movies_integration_tmdb_idx" ON "managed_strm_movies" USING btree ("integration_id","tmdb_id");--> statement-breakpoint
CREATE UNIQUE INDEX "managed_strm_movies_relative_path_idx" ON "managed_strm_movies" USING btree ("relative_path");