ALTER TABLE "users" DROP COLUMN "created_at";--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "age" SET DATA TYPE text USING "age"::text;