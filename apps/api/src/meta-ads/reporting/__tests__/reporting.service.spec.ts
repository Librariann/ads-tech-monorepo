import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AdAccount } from '../../../database/entities/advertising.entity';
import { AdAccountStatus, AdPlatform } from '../../../database/entities/enums';
import { MetaAdsGraphError } from '../../client/graph.service';
import { MetaAdsReportingService } from '../reporting.service';
import { MetaCampaign, MetaInsight } from '../../meta-ads.types';

describe('MetaAdsReportingService', () => {
  const accounts = { findOne: jest.fn() };
  const oauth = { withAccessToken: jest.fn() };
  const graph = {
    getAccount: jest.fn(),
    campaigns: jest.fn(),
    insights: jest.fn(),
  };
  const query = {
    accountId: '50',
    dateFrom: '2026-11-01',
    dateTo: '2026-11-02',
  };
  const live = {
    externalAccountId: '9007199254740993',
    name: 'Verified advertiser',
    currency: 'USD',
    timezone: 'America/Los_Angeles',
    accountStatus: 1,
  };
  const campaign = (id: string, status = 'PAUSED'): MetaCampaign => ({
    id,
    name: `Campaign ${id}`,
    status,
    effectiveStatus: status,
    objective: 'OUTCOME_TRAFFIC',
    dailyBudget: '9007199254740993',
    lifetimeBudget: null,
  });
  const insight = (overrides: Partial<MetaInsight> = {}): MetaInsight => ({
    campaignId: '101',
    currency: 'USD',
    impressions: '100',
    clicks: '10',
    spend: '123.4500',
    reach: '90',
    ...overrides,
  });
  let registered: AdAccount;
  let campaignRows: MetaInsight[];
  let accountRows: MetaInsight[];
  let campaigns: MetaCampaign[];
  let service: MetaAdsReportingService;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: new Date('2026-11-03T00:30:00Z') });
    registered = Object.assign(new AdAccount(), {
      id: '50',
      workspaceId: '20',
      connectionId: '30',
      platform: AdPlatform.META_ADS,
      status: AdAccountStatus.ACTIVE,
      ...live,
      connection: { accessTokenCiphertext: 'private-ciphertext' },
    });
    accounts.findOne.mockImplementation(async ({ where }) =>
      Object.entries(where).every(([key, value]) => registered[key] === value)
        ? registered
        : null,
    );
    oauth.withAccessToken.mockImplementation(
      async (_workspace, _connection, work) => work('private-access-token'),
    );
    graph.getAccount.mockResolvedValue(live);
    campaigns = [campaign('101'), campaign('102', 'ACTIVE')];
    campaignRows = [insight()];
    accountRows = [insight({ campaignId: undefined, reach: '80' })];
    graph.campaigns.mockImplementation(async () => campaigns);
    graph.insights.mockImplementation(async (_token, _id, _from, _to, level) =>
      level === 'campaign' ? campaignRows : accountRows,
    );
    service = new MetaAdsReportingService(
      graph as never,
      oauth as never,
      accounts as never,
    );
  });

  afterEach(() => jest.useRealTimers());

  it('isolates active registered accounts by workspace and platform before token access', async () => {
    const result = await service.getReport('20', query);
    expect(accounts.findOne).toHaveBeenCalledWith({
      where: {
        id: '50',
        workspaceId: '20',
        platform: AdPlatform.META_ADS,
        status: AdAccountStatus.ACTIVE,
      },
    });
    expect(oauth.withAccessToken).toHaveBeenCalledWith(
      '20',
      '30',
      expect.any(Function),
    );
    expect(result.account).toEqual({
      id: '50',
      externalAccountId: live.externalAccountId,
      name: live.name,
      currency: 'USD',
      timezone: live.timezone,
    });
    expect(JSON.stringify(result)).not.toContain('private-');
  });

  it.each([
    { workspaceId: '21' },
    { platform: AdPlatform.GOOGLE_ADS },
    { status: AdAccountStatus.DISCONNECTED },
    { status: AdAccountStatus.DISABLED },
    { id: '51' },
  ])(
    'rejects inaccessible account %j before OAuth or Graph',
    async (overrides) => {
      Object.assign(registered, overrides);
      await expect(service.getReport('20', query)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(oauth.withAccessToken).not.toHaveBeenCalled();
      expect(graph.getAccount).not.toHaveBeenCalled();
    },
  );

  it('preserves paused and zero-delivery campaigns without inventing reach', async () => {
    campaignRows = [];
    accountRows = [];
    const result = await service.getReport('20', query);
    expect(result.campaigns).toEqual(
      campaigns.map((row) => ({
        ...row,
        metrics: { impressions: '0', clicks: '0', spend: '0', reach: null },
      })),
    );
    expect(result.totals).toEqual({
      impressions: '0',
      clicks: '0',
      spend: '0',
      reach: null,
    });
    expect(graph.campaigns).toHaveBeenCalledWith(
      'private-access-token',
      live.externalAccountId,
    );
    expect(graph.insights).toHaveBeenNthCalledWith(
      1,
      'private-access-token',
      live.externalAccountId,
      query.dateFrom,
      query.dateTo,
      'campaign',
    );
    expect(graph.insights).toHaveBeenNthCalledWith(
      2,
      'private-access-token',
      live.externalAccountId,
      query.dateFrom,
      query.dateTo,
      'account',
    );
  });

  it('retains campaigns without insight rows alongside campaigns with activity', async () => {
    const result = await service.getReport('20', query);
    expect(result.campaigns).toHaveLength(2);
    expect(result.campaigns[0]).toMatchObject({
      id: '101',
      status: 'PAUSED',
      metrics: { spend: '123.4500' },
    });
    expect(result.campaigns[1].metrics).toEqual({
      impressions: '0',
      clicks: '0',
      spend: '0',
      reach: null,
    });
  });

  it('preserves exact money and large integer strings and uses account-level totals, never summed reach', async () => {
    campaignRows = [
      insight({
        impressions: '9007199254740993',
        spend: '9007199254740993.123456789',
        reach: '100',
      }),
      insight({ campaignId: '102', spend: '0.000000001', reach: '90' }),
    ];
    accountRows = [
      insight({
        campaignId: undefined,
        impressions: '9007199254741993',
        clicks: '999',
        spend: '9007199254740993.123456790',
        reach: '120',
      }),
    ];
    const result = await service.getReport('20', query);
    expect(result.campaigns[0].dailyBudget).toBe('9007199254740993');
    expect(result.campaigns[0].metrics).toEqual({
      impressions: '9007199254740993',
      clicks: '10',
      spend: '9007199254740993.123456789',
      reach: '100',
    });
    expect(result.campaigns[1].metrics.spend).toBe('0.000000001');
    expect(result.totals).toEqual({
      impressions: '9007199254741993',
      clicks: '999',
      spend: '9007199254740993.123456790',
      reach: '120',
    });
  });

  it('preserves unavailable reach as null, not zero', async () => {
    campaignRows = [insight({ reach: null })];
    accountRows = [insight({ campaignId: undefined, reach: null })];
    const result = await service.getReport('20', query);
    expect(result.totals.reach).toBeNull();
    expect(result.campaigns[0].metrics.reach).toBeNull();
  });

  it.each(['account', 'campaign', 'totals', 'identity'])(
    'rejects mismatched %s metadata instead of returning zero totals',
    async (source) => {
      if (source === 'account')
        graph.getAccount.mockResolvedValue({ ...live, currency: 'KRW' });
      if (source === 'identity')
        graph.getAccount.mockResolvedValue({
          ...live,
          externalAccountId: '99',
        });
      if (source === 'campaign') campaignRows[0].currency = 'KRW';
      if (source === 'totals') accountRows[0].currency = 'KRW';
      await expect(service.getReport('20', query)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'META_ADS_INVALID_REPORT' }),
      });
    },
  );

  it.each(['getAccount', 'campaigns', 'insights'] as const)(
    'propagates unavailable %s data instead of fabricating zeros',
    async (method) => {
      const error = new MetaAdsGraphError('META_ADS_UNAVAILABLE', 503);
      graph[method].mockRejectedValue(error);
      await expect(service.getReport('20', query)).rejects.toBe(error);
    },
  );

  it('does not hide unavailable account-level insights behind successful campaign insights', async () => {
    graph.insights
      .mockResolvedValueOnce(campaignRows)
      .mockRejectedValueOnce(
        new MetaAdsGraphError('META_ADS_UNAVAILABLE', 503),
      );
    await expect(service.getReport('20', query)).rejects.toBeInstanceOf(
      MetaAdsGraphError,
    );
  });

  it('does not turn reauthorization failures into an empty report', async () => {
    oauth.withAccessToken.mockRejectedValue(
      new UnauthorizedException({ code: 'META_ADS_REAUTH_REQUIRED' }),
    );
    await expect(service.getReport('20', query)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(graph.getAccount).not.toHaveBeenCalled();
  });

  it.each([
    { impressions: '1', clicks: '0', spend: '0' },
    { impressions: '0', clicks: '1', spend: '0' },
    { impressions: '0', clicks: '0', spend: '0.000000001' },
  ])(
    'rejects missing account insights when campaign activity exists %j',
    async (metrics) => {
      campaignRows = [insight(metrics)];
      accountRows = [];
      await expect(service.getReport('20', query)).rejects.toBeInstanceOf(
        BadGatewayException,
      );
    },
  );

  it.each([
    'duplicate-insights',
    'missing-campaign-id',
    'unknown-campaign',
    'duplicate-campaigns',
    'multiple-account-rows',
  ])('rejects ambiguous or incomplete provider data: %s', async (scenario) => {
    if (scenario === 'duplicate-insights') campaignRows.push(insight());
    if (scenario === 'missing-campaign-id')
      campaignRows[0].campaignId = undefined;
    if (scenario === 'unknown-campaign') campaignRows[0].campaignId = '999';
    if (scenario === 'duplicate-campaigns') campaigns.push(campaign('101'));
    if (scenario === 'multiple-account-rows')
      accountRows.push(insight({ campaignId: undefined }));
    await expect(service.getReport('20', query)).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it.each([
    { dateFrom: '2026-02-30', dateTo: '2026-03-01' },
    { dateFrom: '2026-02-29', dateTo: '2026-03-01' },
    { dateFrom: '2026-11-03', dateTo: '2026-11-02' },
    { dateFrom: '2026-01-01', dateTo: '2026-04-03' },
    { dateFrom: '2026-11-01', dateTo: undefined },
    { dateFrom: undefined, dateTo: '2026-11-02' },
    { dateFrom: '2026-1-01', dateTo: '2026-01-02' },
  ])(
    'rejects invalid dates %j before campaigns or insights are fetched',
    async (period) => {
      await expect(
        service.getReport('20', { accountId: '50', ...period }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(graph.campaigns).not.toHaveBeenCalled();
      expect(graph.insights).not.toHaveBeenCalled();
    },
  );

  it('uses account-local dates for the default inclusive 30-day range', async () => {
    const result = await service.getReport('20', { accountId: '50' });
    expect(result).toMatchObject({
      dateFrom: '2026-10-04',
      dateTo: '2026-11-02',
      fetchedAt: '2026-11-03T00:30:00.000Z',
    });
  });

  it('accepts a valid leap day and inclusive 92-day range', async () => {
    await expect(
      service.getReport('20', {
        accountId: '50',
        dateFrom: '2024-02-29',
        dateTo: '2024-05-30',
      }),
    ).resolves.toMatchObject({ dateFrom: '2024-02-29', dateTo: '2024-05-30' });
  });
});
