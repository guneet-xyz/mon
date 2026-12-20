CREATE TABLE "mon_github_commit" (
	"key" text NOT NULL,
	"commit_hash" text NOT NULL,
	"latest_timestamp" timestamp with time zone NOT NULL,
	CONSTRAINT "mon_github_commit_key_commit_hash_pk" PRIMARY KEY("key","commit_hash")
);
--> statement-breakpoint
CREATE INDEX "github_commit_key_latest_timestamp_idx" ON "mon_github_commit" USING btree ("key","latest_timestamp" DESC NULLS FIRST,"commit_hash");
--> statement-breakpoint
INSERT INTO "mon_github_commit" ("key", "commit_hash", "latest_timestamp")
SELECT "key", "commit_hash", MAX("timestamp")
FROM "mon_github_ping"
WHERE "commit_hash" IS NOT NULL
GROUP BY "key", "commit_hash"
ON CONFLICT ("key", "commit_hash")
DO UPDATE SET "latest_timestamp" = GREATEST("mon_github_commit"."latest_timestamp", EXCLUDED."latest_timestamp");