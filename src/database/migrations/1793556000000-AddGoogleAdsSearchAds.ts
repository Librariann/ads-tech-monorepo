import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGoogleAdsSearchAds1793556000000 implements MigrationInterface {
  name = 'AddGoogleAdsSearchAds1793556000000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE "google_ads_campaign_creations"
      ADD COLUMN "search_ad" jsonb,
      ADD COLUMN "ad_group_id" varchar(32),
      ADD COLUMN "ad_resource_name" varchar(128),
      ADD COLUMN "keyword_resource_names" jsonb NOT NULL DEFAULT '[]'::jsonb`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE "google_ads_campaign_creations"
      DROP COLUMN "keyword_resource_names", DROP COLUMN "ad_resource_name",
      DROP COLUMN "ad_group_id", DROP COLUMN "search_ad"`);
  }
}
