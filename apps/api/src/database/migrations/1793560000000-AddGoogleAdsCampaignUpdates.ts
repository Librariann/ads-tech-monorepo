import { MigrationInterface, QueryRunner } from 'typeorm';
export class AddGoogleAdsCampaignUpdates1793560000000
  implements MigrationInterface
{
  name = 'AddGoogleAdsCampaignUpdates1793560000000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      `ALTER TABLE "google_ads_campaign_creations" ADD COLUMN "current_keyword_resource_names" jsonb, ADD COLUMN "management_revision" integer NOT NULL DEFAULT 0`,
    );
    await runner.query(`CREATE TABLE "google_ads_campaign_updates" (
      "id" bigserial PRIMARY KEY,
      "workspace_id" bigint NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "creation_id" bigint NOT NULL REFERENCES "google_ads_campaign_creations"("id") ON DELETE RESTRICT,
      "creation_request_id" uuid NOT NULL,
      "user_id" bigint NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
      "request_id" uuid NOT NULL,
      "request_hash" char(64) NOT NULL,
      "base_version" char(64) NOT NULL,
      "search_ad" jsonb NOT NULL,
      "keyword_removal_consent" boolean NOT NULL,
      "status" varchar(16) NOT NULL CHECK ("status" IN ('applying','applied','failed','unknown')),
      "error_code" varchar(100),
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      UNIQUE ("workspace_id", "request_id")
    )`);
    await runner.query(
      `CREATE UNIQUE INDEX "UQ_google_ads_update_unresolved" ON "google_ads_campaign_updates" ("creation_id") WHERE "status" IN ('applying','unknown')`,
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE "google_ads_campaign_updates"');
    await runner.query(
      'ALTER TABLE "google_ads_campaign_creations" DROP COLUMN "management_revision", DROP COLUMN "current_keyword_resource_names"',
    );
  }
}
