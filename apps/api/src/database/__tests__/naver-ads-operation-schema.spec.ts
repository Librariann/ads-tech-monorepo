import { getMetadataArgsStorage } from 'typeorm';
import { NaverAdsOperation } from '../entities/naver-ads-operation.entity';
import { databaseEntities } from '../entities';
import { AddNaverAdsOperations1793793600000 } from '../migrations/1793793600000-AddNaverAdsOperations';

describe('NAVER operation durable schema', () => {
  it('registers an entity with tenant request uniqueness and account-scoped unresolved uniqueness', () => {
    expect(databaseEntities).toContain(NaverAdsOperation);
    const indexes = getMetadataArgsStorage().indices.filter(
      (row) => row.target === NaverAdsOperation,
    );
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          columns: ['workspaceId', 'requestId'],
          unique: true,
        }),
        expect.objectContaining({
          columns: ['accountId'],
          unique: true,
          where: "\"status\" IN ('pending', 'unknown')",
        }),
      ]),
    );
    const columns = getMetadataArgsStorage()
      .columns.filter((row) => row.target === NaverAdsOperation)
      .map((row) => row.propertyName);
    expect(columns).not.toContain('apiKey');
    expect(columns).not.toContain('secretKey');
    expect(columns).not.toContain('payload');
  });
  it('creates matching constraints and refuses to remove nonempty operation history', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    const migration = new AddNaverAdsOperations1793793600000();
    await migration.up({ query } as never);
    expect(query.mock.calls.flat().join('\n')).toContain(
      'CREATE UNIQUE INDEX "UQ_naver_ads_unresolved_account"',
    );
    expect(query.mock.calls.flat().join('\n')).toContain(
      'UNIQUE ("workspace_id", "request_id")',
    );
    query.mockClear();
    await migration.down({ query } as never);
    expect(query.mock.calls[0][0]).toContain(
      'IF EXISTS (SELECT 1 FROM "naver_ads_operations")',
    );
    expect(query.mock.calls[0][0]).toContain('RAISE EXCEPTION');
  });
});
