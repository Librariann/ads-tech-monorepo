import { getMetadataArgsStorage } from 'typeorm';
import { databaseEntities } from '../entities';
import { GoogleAdsCampaignUpdate } from '../entities/google-ads-campaign-update.entity';
import { GoogleAdsManagedAd } from '../entities/google-ads-managed-ad.entity';
import { AddGoogleAdsManagedAds1793564000000 } from '../migrations/1793564000000-AddGoogleAdsManagedAds';

describe('external managed Google Ads schema', () => {
  const metadata = getMetadataArgsStorage();

  it('registers durable per-workspace/account/ad bindings with UUIDs and revisions', () => {
    expect(databaseEntities).toContain(GoogleAdsManagedAd);
    expect(
      metadata.indices.filter((item) => item.target === GoogleAdsManagedAd),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          columns: ['workspaceId', 'requestId'],
          unique: true,
        }),
        expect.objectContaining({
          columns: ['workspaceId', 'accountId', 'adResourceName'],
          unique: true,
        }),
      ]),
    );
    const columns = metadata.columns.filter(
      (item) => item.target === GoogleAdsManagedAd,
    );
    expect(columns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          propertyName: 'requestId',
          options: expect.objectContaining({ type: 'uuid' }),
        }),
        expect.objectContaining({
          propertyName: 'managementRevision',
          options: expect.objectContaining({ default: 0 }),
        }),
      ]),
    );
    for (const property of ['searchAd', 'dailyBudgetMicros', 'requestHash']) {
      expect(columns.map((item) => item.propertyName)).not.toContain(property);
    }
  });

  it('requires exactly one nullable journal binding and protects unresolved groups across bindings', () => {
    const columns = metadata.columns.filter(
      (item) => item.target === GoogleAdsCampaignUpdate,
    );
    for (const propertyName of ['creationId', 'managedAdId']) {
      expect(columns).toContainEqual(
        expect.objectContaining({
          propertyName,
          options: expect.objectContaining({ nullable: true }),
        }),
      );
    }
    expect(columns).toContainEqual(
      expect.objectContaining({
        propertyName: 'groupKey',
        options: expect.objectContaining({ nullable: true }),
      }),
    );
    expect(metadata.checks).toContainEqual(
      expect.objectContaining({
        target: GoogleAdsCampaignUpdate,
        expression:
          '("creation_id" IS NOT NULL) <> ("managed_ad_id" IS NOT NULL)',
      }),
    );
    for (const columns of [['creationId'], ['managedAdId'], ['groupKey']]) {
      expect(metadata.indices).toContainEqual(
        expect.objectContaining({
          target: GoogleAdsCampaignUpdate,
          columns,
          unique: true,
          where: `"status" IN ('applying','unknown')`,
        }),
      );
    }
    expect(metadata.relations).toContainEqual(
      expect.objectContaining({
        target: GoogleAdsCampaignUpdate,
        propertyName: 'managedAd',
        options: expect.objectContaining({ onDelete: 'RESTRICT' }),
      }),
    );
  });

  it('backfills group identity from immutable creations before enforcing the pending index', async () => {
    const runner = { query: jest.fn() };
    await new AddGoogleAdsManagedAds1793564000000().up(runner as never);
    const statements: string[] = runner.query.mock.calls.map(([sql]) => sql);
    const sql = statements.join('\n');
    expect(sql).toContain(
      'UNIQUE ("workspace_id", "account_id", "ad_resource_name")',
    );
    expect(sql).toContain('ALTER COLUMN "creation_id" DROP NOT NULL');
    expect(sql).toContain(
      'REFERENCES "google_ads_managed_ads"("id") ON DELETE RESTRICT',
    );
    expect(sql).toContain(
      'CHECK (("creation_id" IS NOT NULL) <> ("managed_ad_id" IS NOT NULL))',
    );
    const backfill = statements.findIndex((item) => item.startsWith('UPDATE '));
    const required = statements.findIndex((item) =>
      item.includes('Cannot backfill Google Ads journal group identities'),
    );
    const index = statements.findIndex((item) =>
      item.includes(
        'CREATE UNIQUE INDEX "UQ_google_ads_update_group_unresolved"',
      ),
    );
    expect(backfill).toBeGreaterThan(-1);
    expect(backfill).toBeLessThan(required);
    expect(required).toBeLessThan(index);
    expect(statements[backfill]).toContain(
      'creation."workspace_id"::text || \':\' || creation."customer_id" || \':\' || creation."ad_group_id"',
    );
    expect(statements[backfill]).toContain(
      'journal."workspace_id" = creation."workspace_id"',
    );
    expect(sql).not.toMatch(
      /DELETE FROM|TRUNCATE|UPDATE "google_ads_campaign_creations"/i,
    );
  });

  it('refuses a destructive downgrade before removing any schema', async () => {
    const runner = { query: jest.fn() };
    await new AddGoogleAdsManagedAds1793564000000().down(runner as never);
    const statements = runner.query.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toContain(
      'IF EXISTS (SELECT 1 FROM "google_ads_managed_ads")',
    );
    expect(statements[0]).toContain('"managed_ad_id" IS NOT NULL');
    expect(statements[0]).toContain('RAISE EXCEPTION');
    expect(statements.join('\n')).toContain(
      'ALTER COLUMN "creation_id" SET NOT NULL',
    );
    const blocked = {
      query: jest.fn().mockRejectedValue(new Error('Bindings exist')),
    };
    await expect(
      new AddGoogleAdsManagedAds1793564000000().down(blocked as never),
    ).rejects.toThrow('Bindings exist');
    expect(blocked.query).toHaveBeenCalledTimes(1);
  });
});
