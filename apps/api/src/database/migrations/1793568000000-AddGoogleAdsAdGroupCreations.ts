import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGoogleAdsAdGroupCreations1793568000000
  implements MigrationInterface
{
  name = 'AddGoogleAdsAdGroupCreations1793568000000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE "google_ads_ad_group_creations" (
      "id" bigserial PRIMARY KEY,
      "workspace_id" bigint NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "account_id" bigint NOT NULL REFERENCES "ad_accounts"("id") ON DELETE RESTRICT,
      "user_id" bigint NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
      "request_id" uuid NOT NULL,
      "request_hash" char(64) NOT NULL,
      "base_version" char(64) NOT NULL,
      "customer_id" varchar(10) NOT NULL,
      "campaign_id" varchar(32) NOT NULL,
      "campaign_name" text NOT NULL,
      "currency" char(3) NOT NULL,
      "search_ad" jsonb NOT NULL,
      "status" varchar(16) NOT NULL CHECK ("status" IN ('creating','created','failed','unknown')),
      "ad_group_id" varchar(32), "ad_resource_name" varchar(128),
      "keyword_resource_names" jsonb NOT NULL DEFAULT '[]'::jsonb,
      "management_id" uuid, "error_code" varchar(100),
      "created_at" timestamptz NOT NULL DEFAULT now(), "updated_at" timestamptz NOT NULL DEFAULT now(),
      UNIQUE ("workspace_id", "request_id")
    )`);
    await runner.query(
      `CREATE UNIQUE INDEX "UQ_google_ads_ad_group_unresolved" ON "google_ads_ad_group_creations" ("account_id", "campaign_id") WHERE "status" IN ('creating','unknown')`,
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM "google_ads_ad_group_creations") THEN
        RAISE EXCEPTION 'Cannot remove Google Ads ad group creation history';
      END IF;
    END $$`);
    await runner.query('DROP TABLE "google_ads_ad_group_creations"');
  }
}
