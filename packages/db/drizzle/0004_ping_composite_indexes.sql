DROP INDEX "containers_key_idx";--> statement-breakpoint
DROP INDEX "github_ping_key_idx";--> statement-breakpoint
DROP INDEX "hosts_key_idx";--> statement-breakpoint
DROP INDEX "system_pings_key_idx";--> statement-breakpoint
DROP INDEX "websites_key_idx";--> statement-breakpoint
CREATE INDEX "containers_key_timestamp_idx" ON "mon_container_ping" USING btree ("key","timestamp" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "github_ping_key_timestamp_idx" ON "mon_github_ping" USING btree ("key","timestamp" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "hosts_key_timestamp_idx" ON "mon_host_ping" USING btree ("key","timestamp" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "system_pings_key_timestamp_idx" ON "mon_system_ping" USING btree ("key","timestamp" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "websites_key_timestamp_idx" ON "mon_website_ping" USING btree ("key","timestamp" DESC NULLS FIRST);