import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPlatformAdmin1789660800000 implements MigrationInterface {
  name = 'AddPlatformAdmin1789660800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_platform_admin" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_audit_manual_subscription_request" ON "audit_logs" ("request_id") WHERE "action" IN ('manual_subscription.grant', 'manual_subscription.revoke')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_audit_manual_subscription_request"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "is_platform_admin"`,
    );
  }
}
