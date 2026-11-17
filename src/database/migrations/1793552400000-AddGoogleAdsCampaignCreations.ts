import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGoogleAdsCampaignCreations1793552400000
  implements MigrationInterface
{
  name = 'AddGoogleAdsCampaignCreations1793552400000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE "google_ads_campaign_creations" (
      "id" bigserial PRIMARY KEY,
      "workspace_id" bigint NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "account_id" bigint NOT NULL REFERENCES "ad_accounts"("id") ON DELETE RESTRICT,
      "user_id" bigint NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
      "request_id" uuid NOT NULL,
      "request_hash" char(64) NOT NULL,
      "status" varchar(16) NOT NULL CHECK ("status" IN ('creating','created','failed','unknown')),
      "name" varchar(128) NOT NULL,
      "daily_budget_micros" bigint NOT NULL CHECK ("daily_budget_micros" > 0 AND "daily_budget_micros" <= 1000000000000),
      "customer_id" varchar(10) NOT NULL,
      "currency" char(3),
      "campaign_id" varchar(32),
      "budget_resource_name" varchar(128),
      "error_code" varchar(100),
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      UNIQUE ("workspace_id", "request_id")
    )`);
    await runner.query(`CREATE UNIQUE INDEX "UQ_google_ads_campaign_unresolved"
      ON "google_ads_campaign_creations" ("account_id") WHERE "status" IN ('creating','unknown')`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE "google_ads_campaign_creations"');
  }
}
