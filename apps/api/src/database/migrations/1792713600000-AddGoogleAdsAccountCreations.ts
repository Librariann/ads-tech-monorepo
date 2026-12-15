import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGoogleAdsAccountCreations1792713600000
  implements MigrationInterface
{
  name = 'AddGoogleAdsAccountCreations1792713600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "google_ads_account_creations" (
      "id" bigserial PRIMARY KEY,
      "workspace_id" bigint NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "user_id" bigint NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
      "request_id" uuid NOT NULL,
      "request_hash" char(64) NOT NULL,
      "status" varchar(16) NOT NULL CHECK ("status" IN ('creating','created','unknown','failed','connected')),
      "name" varchar(160) NOT NULL,
      "currency_code" char(3) NOT NULL,
      "time_zone" varchar(64) NOT NULL,
      "invitation_email" varchar(320) NOT NULL,
      "customer_id" varchar(10),
      "invitation_status" varchar(16) NOT NULL CHECK ("invitation_status" IN ('pending','sent','failed','unknown')),
      "error_code" varchar,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      UNIQUE ("workspace_id", "request_id")
    )`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_google_ads_creation_unresolved"
      ON "google_ads_account_creations" ("workspace_id") WHERE "status" IN ('creating','created','unknown')`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "google_ads_account_creations"`);
  }
}
