import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGoogleAdsManagedAds1793564000000 implements MigrationInterface {
  name = 'AddGoogleAdsManagedAds1793564000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE "google_ads_managed_ads" (
      "id" bigserial PRIMARY KEY,
      "workspace_id" bigint NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "account_id" bigint NOT NULL REFERENCES "ad_accounts"("id") ON DELETE RESTRICT,
      "request_id" uuid NOT NULL,
      "customer_id" varchar(10) NOT NULL,
      "campaign_id" varchar(32) NOT NULL,
      "name" varchar(128) NOT NULL,
      "ad_group_id" varchar(32) NOT NULL,
      "ad_resource_name" varchar(128) NOT NULL,
      "currency" char(3),
      "management_revision" integer NOT NULL DEFAULT 0,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      UNIQUE ("workspace_id", "request_id"),
      UNIQUE ("workspace_id", "account_id", "ad_resource_name")
    )`);
    await runner.query(`ALTER TABLE "google_ads_campaign_updates"
      ALTER COLUMN "creation_id" DROP NOT NULL,
      ADD COLUMN "managed_ad_id" bigint,
      ADD COLUMN "group_key" varchar(96),
      ADD CONSTRAINT "FK_google_ads_update_managed_ad" FOREIGN KEY ("managed_ad_id")
        REFERENCES "google_ads_managed_ads"("id") ON DELETE RESTRICT,
      ADD CONSTRAINT "CK_google_ads_update_binding"
        CHECK (("creation_id" IS NOT NULL) <> ("managed_ad_id" IS NOT NULL))`);
    await runner.query(`UPDATE "google_ads_campaign_updates" AS journal
      SET "group_key" = creation."workspace_id"::text || ':' || creation."customer_id" || ':' || creation."ad_group_id"
      FROM "google_ads_campaign_creations" AS creation
      WHERE journal."creation_id" = creation."id"
        AND journal."workspace_id" = creation."workspace_id"`);
    // Keep the column nullable for local schema sync; migration backfill must be complete.
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM "google_ads_campaign_updates" WHERE "group_key" IS NULL) THEN
        RAISE EXCEPTION 'Cannot backfill Google Ads journal group identities';
      END IF;
    END $$`);
    await runner.query(`CREATE UNIQUE INDEX "UQ_google_ads_update_managed_ad_unresolved"
      ON "google_ads_campaign_updates" ("managed_ad_id") WHERE "status" IN ('applying','unknown')`);
    await runner.query(`CREATE UNIQUE INDEX "UQ_google_ads_update_group_unresolved"
      ON "google_ads_campaign_updates" ("group_key") WHERE "status" IN ('applying','unknown')`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM "google_ads_managed_ads") OR EXISTS (
        SELECT 1 FROM "google_ads_campaign_updates" WHERE "managed_ad_id" IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'Cannot remove external Google Ads bindings or their edit history';
      END IF;
    END $$`);
    await runner.query('DROP INDEX "UQ_google_ads_update_group_unresolved"');
    await runner.query(
      'DROP INDEX "UQ_google_ads_update_managed_ad_unresolved"',
    );
    await runner.query(`ALTER TABLE "google_ads_campaign_updates"
      DROP CONSTRAINT "CK_google_ads_update_binding",
      DROP CONSTRAINT "FK_google_ads_update_managed_ad",
      DROP COLUMN "managed_ad_id", DROP COLUMN "group_key",
      ALTER COLUMN "creation_id" SET NOT NULL`);
    await runner.query('DROP TABLE "google_ads_managed_ads"');
  }
}
