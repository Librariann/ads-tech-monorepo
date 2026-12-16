import { getMetadataArgsStorage } from 'typeorm';
import { databaseEntities } from '../entities';
import { GoogleAdsAdGroupCreation } from '../entities/google-ads-ad-group-creation.entity';
import { AddGoogleAdsAdGroupCreations1793568000000 } from '../migrations/1793568000000-AddGoogleAdsAdGroupCreations';

describe('existing-campaign ad group creation journal schema', () => {
  const metadata = getMetadataArgsStorage();

  it('registers workspace UUID idempotency and one unresolved account/campaign intent', () => {
    expect(databaseEntities).toContain(GoogleAdsAdGroupCreation);
    expect(metadata.tables).toContainEqual(
      expect.objectContaining({
        target: GoogleAdsAdGroupCreation,
        name: 'google_ads_ad_group_creations',
      }),
    );
    expect(
      metadata.indices.filter(
        (index) => index.target === GoogleAdsAdGroupCreation,
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          columns: ['workspaceId', 'requestId'],
          unique: true,
        }),
        expect.objectContaining({
          name: 'UQ_google_ads_ad_group_unresolved',
          columns: ['accountId', 'campaignId'],
          unique: true,
          where: `"status" IN ('creating','unknown')`,
        }),
      ]),
    );
    expect(metadata.checks).toContainEqual(
      expect.objectContaining({
        target: GoogleAdsAdGroupCreation,
        expression: `"status" IN ('creating','created','failed','unknown')`,
      }),
    );
  });

  it('stores immutable JSON intent, hidden hash and nullable results without modeling campaign budgets', () => {
    const columns = metadata.columns.filter(
      (column) => column.target === GoogleAdsAdGroupCreation,
    );
    for (const [propertyName, options] of [
      ['requestId', { type: 'uuid' }],
      ['requestHash', { type: 'char', length: 64, select: false }],
      ['baseVersion', { type: 'char', length: 64 }],
      ['searchAd', { type: 'jsonb' }],
      ['managementId', { type: 'uuid', nullable: true }],
      ['adGroupId', { nullable: true }],
      ['adResourceName', { nullable: true }],
    ]) {
      expect(columns).toContainEqual(
        expect.objectContaining({
          propertyName,
          options: expect.objectContaining(options),
        }),
      );
    }
    expect(columns.map((column) => column.propertyName)).not.toEqual(
      expect.arrayContaining(['dailyBudgetMicros', 'budgetResourceName']),
    );
    expect(columns.some((column) => /budget/i.test(column.propertyName))).toBe(
      false,
    );
    for (const [propertyName, onDelete] of [
      ['workspace', 'CASCADE'],
      ['account', 'RESTRICT'],
      ['user', 'RESTRICT'],
    ]) {
      expect(metadata.relations).toContainEqual(
        expect.objectContaining({
          target: GoogleAdsAdGroupCreation,
          propertyName,
          options: expect.objectContaining({ onDelete }),
        }),
      );
    }
  });

  it('only creates its journal and partial unique index, never altering campaigns or budgets', async () => {
    const runner = { query: jest.fn() };
    await new AddGoogleAdsAdGroupCreations1793568000000().up(runner as never);
    const statements: string[] = runner.query.mock.calls.map(([sql]) => sql);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toMatch(
      /^CREATE TABLE "google_ads_ad_group_creations"/,
    );
    expect(statements[0]).toContain('UNIQUE ("workspace_id", "request_id")');
    expect(statements[0]).toContain('"request_id" uuid NOT NULL');
    expect(statements[0]).toContain('"search_ad" jsonb NOT NULL');
    expect(statements[0]).toContain(
      `CHECK ("status" IN ('creating','created','failed','unknown'))`,
    );
    for (const [table, onDelete] of [
      ['workspaces', 'CASCADE'],
      ['ad_accounts', 'RESTRICT'],
      ['users', 'RESTRICT'],
    ]) {
      expect(statements[0]).toContain(
        `REFERENCES "${table}"("id") ON DELETE ${onDelete}`,
      );
    }
    expect(statements[1]).toContain(
      '("account_id", "campaign_id") WHERE "status" IN (\'creating\',\'unknown\')',
    );
    expect(statements.join('\n')).not.toMatch(
      /\b(?:ALTER|DROP|UPDATE|TRUNCATE|INSERT)\b|DELETE FROM|budget|google_ads_campaign_creations/i,
    );
  });

  it('refuses downgrade before dropping a journal containing history', async () => {
    const migration = new AddGoogleAdsAdGroupCreations1793568000000();
    const runner = { query: jest.fn() };
    await migration.down(runner as never);
    expect(runner.query.mock.calls[0][0]).toContain(
      'IF EXISTS (SELECT 1 FROM "google_ads_ad_group_creations")',
    );
    expect(runner.query.mock.calls[0][0]).toContain('RAISE EXCEPTION');
    expect(runner.query.mock.calls[1][0]).toBe(
      'DROP TABLE "google_ads_ad_group_creations"',
    );
    const blocked = {
      query: jest.fn().mockRejectedValue(new Error('History exists')),
    };
    await expect(migration.down(blocked as never)).rejects.toThrow(
      'History exists',
    );
    expect(blocked.query).toHaveBeenCalledTimes(1);
  });
});
