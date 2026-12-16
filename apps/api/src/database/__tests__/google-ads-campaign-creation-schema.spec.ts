import { getMetadataArgsStorage } from 'typeorm';
import { databaseEntities } from '../entities';
import { GoogleAdsCampaignCreation } from '../entities/google-ads-campaign-creation.entity';
import { AddGoogleAdsCampaignCreations1793552400000 } from '../migrations/1793552400000-AddGoogleAdsCampaignCreations';
import { AddGoogleAdsSearchAds1793556000000 } from '../migrations/1793556000000-AddGoogleAdsSearchAds';

describe('campaign creation journal schema', () => {
  it('adds nullable ad input and identifiers without changing existing journal rows', async () => {
    const runner = { query: jest.fn() };
    await new AddGoogleAdsSearchAds1793556000000().up(runner as never);
    const sql = runner.query.mock.calls.map(([value]) => value).join('\n');
    expect(sql).toContain('ADD COLUMN "search_ad" jsonb');
    expect(sql).toContain('ADD COLUMN "keyword_resource_names" jsonb');
    expect(sql).not.toMatch(/DROP |DELETE |UPDATE |TRUNCATE /i);
  });
  it('registers scoped request uniqueness, unresolved account uniqueness, hidden hash and bounds', () => {
    expect(databaseEntities).toContain(GoogleAdsCampaignCreation);
    const metadata = getMetadataArgsStorage();
    expect(
      metadata.indices.filter(
        (index) => index.target === GoogleAdsCampaignCreation,
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          columns: ['workspaceId', 'requestId'],
          unique: true,
        }),
        expect.objectContaining({
          columns: ['accountId'],
          unique: true,
          where: `"status" IN ('creating','unknown')`,
        }),
      ]),
    );
    expect(
      metadata.columns.find(
        (column) =>
          column.target === GoogleAdsCampaignCreation &&
          column.propertyName === 'requestHash',
      )?.options.select,
    ).toBe(false);
    expect(
      metadata.checks.filter(
        (check) => check.target === GoogleAdsCampaignCreation,
      ),
    ).toHaveLength(2);
  });
  it('forward migration only creates the new journal and safety index', async () => {
    const runner = { query: jest.fn() };
    await new AddGoogleAdsCampaignCreations1793552400000().up(runner as never);
    const sql = runner.query.mock.calls.map(([value]) => value).join('\n');
    expect(sql).toContain('CREATE TABLE "google_ads_campaign_creations"');
    expect(sql).toContain('UNIQUE ("workspace_id", "request_id")');
    expect(sql).toContain('ON DELETE RESTRICT');
    expect(sql).toContain('1000000000000');
    expect(sql).not.toMatch(/DROP |ALTER |DELETE FROM|UPDATE |token/i);
  });
});
