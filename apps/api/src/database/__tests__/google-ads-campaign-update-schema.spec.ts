import { getMetadataArgsStorage } from 'typeorm';
import { databaseEntities } from '../entities';
import { GoogleAdsCampaignUpdate } from '../entities/google-ads-campaign-update.entity';
import { AddGoogleAdsCampaignUpdates1793560000000 } from '../migrations/1793560000000-AddGoogleAdsCampaignUpdates';

describe('campaign edit journal schema', () => {
  it('scopes idempotency by workspace and blocks concurrent/unknown edits per creation', () => {
    expect(databaseEntities).toContain(GoogleAdsCampaignUpdate);
    const metadata = getMetadataArgsStorage();
    expect(
      metadata.indices.filter(
        (index) => index.target === GoogleAdsCampaignUpdate,
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          columns: ['workspaceId', 'requestId'],
          unique: true,
        }),
        expect.objectContaining({
          columns: ['creationId'],
          unique: true,
          where: `"status" IN ('applying','unknown')`,
        }),
      ]),
    );
    expect(
      metadata.columns.find(
        (column) =>
          column.target === GoogleAdsCampaignUpdate &&
          column.propertyName === 'requestHash',
      )?.options.select,
    ).toBe(false);
  });
  it('adds separate edit records and current resource pointers without rewriting creation payloads', async () => {
    const runner = { query: jest.fn() };
    await new AddGoogleAdsCampaignUpdates1793560000000().up(runner as never);
    const sql = runner.query.mock.calls.map(([value]) => value).join('\n');
    expect(sql).toContain('CREATE TABLE "google_ads_campaign_updates"');
    expect(sql).toContain('"current_keyword_resource_names" jsonb');
    expect(sql).toContain('UNIQUE ("workspace_id", "request_id")');
    expect(sql).not.toMatch(
      /DROP |DELETE FROM|UPDATE "google_ads_campaign_creations"|TRUNCATE /i,
    );
  });
});
