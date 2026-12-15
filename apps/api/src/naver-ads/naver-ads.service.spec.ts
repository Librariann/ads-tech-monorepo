import {
  AdAccount,
  AdPlatformConnection,
} from '../database/entities/advertising.entity';
import {
  AdAccountStatus,
  AdPlatform,
  AdPlatformConnectionStatus,
  EntitlementResource,
} from '../database/entities/enums';
import { Workspace } from '../database/entities/workspace.entity';
import { naverReportPeriod, NaverAdsService } from './naver-ads.service';

describe('naverReportPeriod', () => {
  const now = new Date('2026-11-03T16:00:00Z');
  it('defaults to 30 days including today in Seoul, not the UTC day', () => {
    expect(naverReportPeriod({}, now)).toEqual({
      dateFrom: '2026-10-06',
      dateTo: '2026-11-04',
    });
  });
  it('accepts a 31-day inclusive window', () => {
    expect(
      naverReportPeriod({ dateFrom: '2026-10-05', dateTo: '2026-11-04' }, now)
        .dateFrom,
    ).toBe('2026-10-05');
  });
  it.each([
    { dateFrom: '2026-10-04', dateTo: '2026-11-04' },
    { dateFrom: '2026-11-04' },
    { dateTo: '2026-11-04' },
    { dateFrom: '2026-02-30', dateTo: '2026-03-01' },
    { dateFrom: '2026-11-04', dateTo: '2026-11-05' },
    { dateFrom: '2026-11-04', dateTo: '2026-11-03' },
  ])(
    'rejects impossible, partial, inverted, future or oversized ranges: %p',
    (input) => {
      expect(() => naverReportPeriod(input, now)).toThrow();
    },
  );
});

describe('NaverAdsService', () => {
  const input = {
    customerId: '123',
    apiKey: 'fixture-key',
    secretKey: 'fixture-secret',
    name: 'Our account',
  };
  const account = {
    id: '3',
    connectionId: '4',
    workspaceId: '1',
    platform: AdPlatform.NAVER_ADS,
    externalAccountId: '123',
    name: 'Account',
    currency: 'KRW',
    timezone: 'Asia/Seoul',
    status: AdAccountStatus.ACTIVE,
  };
  const connection = {
    id: '4',
    workspaceId: '1',
    platform: AdPlatform.NAVER_ADS,
    externalUserId: '123',
    status: AdPlatformConnectionStatus.ACTIVE,
    accessTokenCiphertext: 'ciphertext-only',
  };
  const accounts = { find: jest.fn(), findOne: jest.fn() };
  const queryBuilder = {
    addSelect: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    getOne: jest.fn(),
  };
  const connections = { find: jest.fn(), createQueryBuilder: jest.fn() };
  const api = { campaigns: jest.fn(), metrics: jest.fn() };
  const credentials = {
    configured: jest.fn(),
    encrypt: jest.fn(),
    decrypt: jest.fn(),
  };
  const entitlement = { check: jest.fn(), assertCanConsume: jest.fn() };
  const manager = { findOne: jest.fn(), create: jest.fn(), save: jest.fn() };
  const dataSource = { transaction: jest.fn() };
  let service: NaverAdsService;
  let existing: typeof account | null;
  beforeEach(() => {
    jest.resetAllMocks();
    existing = null;
    accounts.findOne.mockResolvedValue(account);
    accounts.find.mockResolvedValue([account]);
    connections.find.mockResolvedValue([connection]);
    connections.createQueryBuilder.mockReturnValue(queryBuilder);
    for (const method of ['addSelect', 'where', 'andWhere'])
      queryBuilder[method].mockReturnValue(queryBuilder);
    queryBuilder.getOne.mockResolvedValue(connection);
    credentials.encrypt.mockReturnValue('ciphertext-only');
    credentials.decrypt.mockReturnValue(input);
    api.campaigns.mockResolvedValue([]);
    api.metrics.mockResolvedValue(new Map());
    manager.findOne.mockImplementation(async (entity) =>
      entity === Workspace
        ? { id: '1' }
        : entity === AdAccount
        ? existing
        : entity === AdPlatformConnection
        ? connection
        : null,
    );
    manager.create.mockImplementation((_entity, row) => ({ ...row }));
    manager.save.mockImplementation(async (row) => ({
      id: row.externalAccountId ? '3' : '4',
      ...row,
    }));
    dataSource.transaction.mockImplementation((work) => work(manager));
    service = new NaverAdsService(
      dataSource as never,
      entitlement as never,
      api as never,
      credentials as never,
      accounts as never,
      connections as never,
    );
  });

  it('authenticates before locks and stores only encrypted credentials with shared quota enforcement', async () => {
    const result = await service.register('1', '2', input);
    expect(api.campaigns.mock.invocationCallOrder[0]).toBeLessThan(
      dataSource.transaction.mock.invocationCallOrder[0],
    );
    expect(manager.findOne).toHaveBeenNthCalledWith(1, Workspace, {
      where: { id: '1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(entitlement.assertCanConsume).toHaveBeenCalledWith(
      '1',
      EntitlementResource.AD_ACCOUNTS,
      1,
      manager,
    );
    expect(manager.save.mock.calls[0][0]).toMatchObject({
      createdById: '2',
      accessTokenCiphertext: 'ciphertext-only',
      scopes: [],
    });
    expect(JSON.stringify(manager.save.mock.calls)).not.toContain(
      input.secretKey,
    );
    expect(JSON.stringify(result)).not.toContain('ciphertext-only');
    expect(result.externalAccountId).toBe('123');
  });

  it('does not persist invalid credentials or a failed entitlement', async () => {
    api.campaigns.mockRejectedValueOnce(new Error('provider failed'));
    await expect(service.register('1', '2', input)).rejects.toThrow();
    expect(dataSource.transaction).not.toHaveBeenCalled();
    api.campaigns.mockResolvedValueOnce([]);
    entitlement.assertCanConsume.mockRejectedValueOnce(new Error('quota full'));
    await expect(service.register('1', '2', input)).rejects.toThrow(
      'quota full',
    );
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('reuses the account/connection on retry or key rotation without consuming another slot', async () => {
    existing = account;
    expect((await service.register('1', '2', input)).id).toBe('3');
    expect(entitlement.assertCanConsume).not.toHaveBeenCalled();
    expect(manager.findOne).toHaveBeenCalledWith(AdPlatformConnection, {
      where: {
        id: '4',
        workspaceId: '1',
        platform: AdPlatform.NAVER_ADS,
        externalUserId: '123',
      },
      lock: { mode: 'pessimistic_write' },
    });
  });

  it('lists only safe workspace-scoped account summaries', async () => {
    const rows = await service.listAccounts('1');
    expect(accounts.find).toHaveBeenCalledWith({
      where: { workspaceId: '1', platform: AdPlatform.NAVER_ADS },
      order: { createdAt: 'ASC' },
    });
    expect(rows[0].connectionStatus).toBe('active');
    expect(JSON.stringify(rows)).not.toContain('ciphertext-only');
  });

  it('checks account tenant/platform/status and connection tenant/customer before decrypting', async () => {
    accounts.findOne.mockResolvedValueOnce(null);
    await expect(
      service.report('99', { accountId: '3' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(accounts.findOne).toHaveBeenCalledWith({
      where: {
        id: '3',
        workspaceId: '99',
        platform: AdPlatform.NAVER_ADS,
        status: AdAccountStatus.ACTIVE,
      },
    });
    expect(credentials.decrypt).not.toHaveBeenCalled();
    queryBuilder.getOne.mockResolvedValueOnce(null);
    await expect(service.report('1', { accountId: '3' })).rejects.toMatchObject(
      { status: 404 },
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      'connection.externalUserId = :customerId',
      { customerId: '123' },
    );
    expect(credentials.decrypt).not.toHaveBeenCalled();
  });

  it('keeps paused and missing-stat campaigns visible without inventing zero metrics', async () => {
    api.campaigns.mockResolvedValue([
      { id: 'a', status: 'PAUSED' },
      { id: 'b', status: 'ELIGIBLE' },
    ]);
    api.metrics.mockResolvedValue(
      new Map([['a', { impressions: '2', clicks: '1', cost: '1000' }]]),
    );
    const result = await service.report('1', { accountId: '3' });
    expect(result.campaigns[0]).toMatchObject({
      status: 'PAUSED',
      cost: '1000',
    });
    expect(result.campaigns[1]).toMatchObject({
      cost: null,
      impressions: null,
    });
    expect(result.totals).toEqual({
      cost: null,
      impressions: null,
      clicks: null,
    });
    expect(JSON.stringify(result)).not.toContain(input.secretKey);
  });

  it('sums exact integer metrics rather than rounding through Number', async () => {
    api.campaigns.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    api.metrics.mockResolvedValue(
      new Map(
        ['a', 'b'].map((id) => [
          id,
          { impressions: '3', clicks: '0', cost: '9007199254740993' },
        ]),
      ),
    );
    expect((await service.report('1', { accountId: '3' })).totals.cost).toBe(
      '18014398509481986',
    );
  });
});
