import { getMetadataArgsStorage } from 'typeorm';
import { databaseEntities } from '../entities';
import { GoogleAdsAccountCreation } from '../entities/google-ads-account-creation.entity';
import { AddGoogleAdsAccountCreations1792713600000 } from '../migrations/1792713600000-AddGoogleAdsAccountCreations';

describe('Google Ads creation journal schema', () => {
  it('registers the entity, scoped uniqueness, foreign key policies, and hidden request hash', () => {
    expect(databaseEntities).toContain(GoogleAdsAccountCreation);
    const metadata = getMetadataArgsStorage();
    const indexes = metadata.indices.filter(
      (index) => index.target === GoogleAdsAccountCreation,
    );
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          columns: ['workspaceId', 'requestId'],
          unique: true,
        }),
        expect.objectContaining({
          columns: ['workspaceId'],
          unique: true,
          where: expect.stringContaining("'unknown'"),
        }),
      ]),
    );
    expect(
      metadata.relations.filter(
        (relation) => relation.target === GoogleAdsAccountCreation,
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          propertyName: 'workspace',
          options: expect.objectContaining({ onDelete: 'CASCADE' }),
        }),
        expect.objectContaining({
          propertyName: 'user',
          options: expect.objectContaining({ onDelete: 'RESTRICT' }),
        }),
      ]),
    );
    expect(
      metadata.columns.find(
        (column) =>
          column.target === GoogleAdsAccountCreation &&
          column.propertyName === 'requestHash',
      )?.options.select,
    ).toBe(false);
  });

  it('only creates a new journal table and index in the forward migration', async () => {
    const runner = { query: jest.fn() };
    await new AddGoogleAdsAccountCreations1792713600000().up(runner as never);
    const sql = runner.query.mock.calls.map(([query]) => query).join('\n');
    expect(sql).toContain('CREATE TABLE "google_ads_account_creations"');
    expect(sql).toContain('UNIQUE ("workspace_id", "request_id")');
    expect(sql).toContain('ON DELETE CASCADE');
    expect(sql).toContain('ON DELETE RESTRICT');
    expect(sql).toContain(
      "WHERE \"status\" IN ('creating','created','unknown')",
    );
    expect(sql).not.toMatch(/DROP |ALTER |DELETE FROM|UPDATE /i);
    expect(sql).not.toContain('token');
  });
});
