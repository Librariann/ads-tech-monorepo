import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNaverAdsOperations1793793600000 implements MigrationInterface {
  name = 'AddNaverAdsOperations1793793600000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE "naver_ads_operations" (
      "id" bigserial PRIMARY KEY,
      "workspace_id" bigint NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "account_id" bigint NOT NULL REFERENCES "ad_accounts"("id") ON DELETE RESTRICT,
      "user_id" bigint NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
      "request_id" uuid NOT NULL, "request_hash" char(64) NOT NULL,
      "action" varchar(32) NOT NULL,
      "status" varchar(16) NOT NULL CHECK ("status" IN ('pending','succeeded','failed','unknown')),
      "result" jsonb, "error_code" varchar(100),
      "created_at" timestamptz NOT NULL DEFAULT now(), "updated_at" timestamptz NOT NULL DEFAULT now(),
      UNIQUE ("workspace_id", "request_id")
    )`);
    await runner.query(
      `CREATE UNIQUE INDEX "UQ_naver_ads_unresolved_account" ON "naver_ads_operations" ("account_id") WHERE "status" IN ('pending','unknown')`,
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM "naver_ads_operations") THEN RAISE EXCEPTION 'Cannot remove NAVER operation history'; END IF;
    END $$`);
    await runner.query('DROP TABLE "naver_ads_operations"');
  }
}
