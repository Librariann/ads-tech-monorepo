import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdAccount } from '../../../database/entities/advertising.entity';
import { AdAccountStatus, AdPlatform } from '../../../database/entities/enums';
import { GoogleAdsOAuthService } from '../../auth/oauth.service';
import { GoogleAdsClient } from '../../client/google-ads.client';
import {
  GoogleAdsHttpError,
  GoogleAdsHttpService,
} from '../../client/http.service';
import { GoogleAdsReportRow } from '../report.type';
import { GoogleAdsReportingService } from '../reporting.service';

describe('GoogleAdsReportingService (offline)', () => {
  const originalEnv = process.env;
  const accounts = { find: jest.fn() };
  const http = { postJson: jest.fn() };
  const oauth = {
    getAccessToken: jest.fn(),
    markReauthorizationRequired: jest.fn(),
  };
  const config = { get: jest.fn() };
  const range = { dateFrom: '2026-11-01', dateTo: '2026-11-02' };
  let registered: AdAccount[];
  let service: GoogleAdsReportingService;

  const account = (overrides: Partial<AdAccount> = {}) =>
    Object.assign(new AdAccount(), {
      id: '50',
      workspaceId: '20',
      connectionId: '30',
      platform: AdPlatform.GOOGLE_ADS,
      status: AdAccountStatus.ACTIVE,
      externalAccountId: '1234567890',
      name: 'Offline advertiser',
      currency: 'USD',
      timezone: 'America/Los_Angeles',
      ...overrides,
    });
  const campaign = (id = '101'): GoogleAdsReportRow => ({
    campaign: {
      id,
      name: `Campaign ${id}`,
      status: 'PAUSED',
      primaryStatus: 'PAUSED',
      advertisingChannelType: 'SEARCH',
    },
    campaignBudget: { amountMicros: '9007199254740993', period: 'DAILY' },
  });
  const daily = (
    id = '101',
    date = range.dateFrom,
    metrics: GoogleAdsReportRow['metrics'] = {
      impressions: '100',
      clicks: '10',
      costMicros: '10000000',
      conversions: 2.5,
      conversionsValue: 30,
    },
  ): GoogleAdsReportRow => ({ campaign: { id }, segments: { date }, metrics });
  const provider = async (
    url: string,
    body: { query: string; pageToken?: string },
  ) => {
    const selected = registered.find((entry) =>
      url.includes(`/customers/${entry.externalAccountId}/`),
    );
    if (!selected) throw new Error('Unexpected offline customer');
    if (/FROM customer\b/.test(body.query))
      return {
        results: [
          {
            customer: {
              id: selected.externalAccountId,
              descriptiveName: 'Verified advertiser',
              currencyCode: selected.currency,
              timeZone: selected.timezone,
              testAccount: false,
              manager: false,
              status: 'ENABLED',
            },
          },
        ],
      };
    if (/segments\.date/.test(body.query)) return { results: [daily()] };
    return { results: [campaign()] };
  };

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: new Date('2026-11-02T00:30:00.000Z') });
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      GOOGLE_ADS_ALLOW_TEST_ACCOUNTS: 'false',
    };
    registered = [account()];
    accounts.find.mockImplementation(async ({ where }) =>
      registered.filter((entry) =>
        Object.entries(where).every(([key, value]) => entry[key] === value),
      ),
    );
    config.get.mockImplementation((_key, fallback) => fallback);
    oauth.getAccessToken.mockResolvedValue('offline-access-token');
    oauth.markReauthorizationRequired.mockResolvedValue(undefined);
    http.postJson.mockImplementation(provider);
    service = new GoogleAdsReportingService(
      new GoogleAdsClient(
        config as unknown as ConfigService,
        http as unknown as GoogleAdsHttpService,
      ),
      oauth as unknown as GoogleAdsOAuthService,
      accounts as never,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env = originalEnv;
  });

  it('queries only active Google accounts in the requested workspace and scopes OAuth to that workspace', async () => {
    registered.push(
      account({ id: '51', workspaceId: '21', externalAccountId: '2222222222' }),
      account({
        id: '52',
        status: AdAccountStatus.DISABLED,
        externalAccountId: '3333333333',
      }),
      account({
        id: '53',
        status: AdAccountStatus.DISCONNECTED,
        externalAccountId: '4444444444',
      }),
      account({
        id: '54',
        platform: AdPlatform.META_ADS,
        externalAccountId: '5555555555',
      }),
    );
    const result = await service.getReport('20', range);
    expect(accounts.find).toHaveBeenCalledWith({
      where: {
        workspaceId: '20',
        platform: AdPlatform.GOOGLE_ADS,
        status: AdAccountStatus.ACTIVE,
      },
      order: { id: 'ASC' },
    });
    expect(result.accounts.map(({ accountId }) => accountId)).toEqual(['50']);
    expect(oauth.getAccessToken).toHaveBeenCalledTimes(1);
    expect(oauth.getAccessToken).toHaveBeenCalledWith('20', '30');
    expect(
      http.postJson.mock.calls.every(([url]) =>
        url.includes('/customers/1234567890/'),
      ),
    ).toBe(true);
  });

  it.each([
    { workspaceId: '21' },
    { status: AdAccountStatus.DISABLED },
    { status: AdAccountStatus.DISCONNECTED },
    { platform: AdPlatform.META_ADS },
  ])(
    'returns 404 for an inaccessible requested account %j before OAuth or provider calls',
    async (overrides) => {
      registered = [account(overrides)];
      await expect(
        service.getReport('20', { ...range, accountId: '50' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(accounts.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            workspaceId: '20',
            platform: AdPlatform.GOOGLE_ADS,
            status: AdAccountStatus.ACTIVE,
            id: '50',
          },
        }),
      );
      expect(oauth.getAccessToken).not.toHaveBeenCalled();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it('preserves a large selected account ID as a string', async () => {
    registered[0].id = '9007199254740993';
    const result = await service.getReport('20', {
      ...range,
      accountId: registered[0].id,
    });
    expect(result.accounts[0].accountId).toBe('9007199254740993');
    expect(accounts.find.mock.calls[0][0].where.id).toBe('9007199254740993');
  });

  it('returns no_accounts without refreshing tokens or calling Google', async () => {
    registered = [];
    expect(await service.getReport('20', range)).toMatchObject({
      status: 'no_accounts',
      accounts: [],
      summaries: [],
    });
    expect(oauth.getAccessToken).not.toHaveBeenCalled();
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it.each([
    { dateFrom: '2026-11-01' },
    { dateTo: '2026-11-01' },
    { dateFrom: '2026-11-02', dateTo: '2026-11-01' },
    { dateFrom: '2026-01-01', dateTo: '2026-04-03' },
    { dateFrom: '2026-02-30', dateTo: '2026-03-01' },
    { dateFrom: "2026-11-01' OR 1=1 --", dateTo: '2026-11-02' },
  ])(
    'rejects invalid date ranges before repository, OAuth or provider work %j',
    async (query) => {
      await expect(service.getReport('20', query)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(accounts.find).not.toHaveBeenCalled();
      expect(oauth.getAccessToken).not.toHaveBeenCalled();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it('uses a common workspace-calendar default period while preserving each verified account timezone', async () => {
    const result = await service.getReport(
      '20',
      { accountId: '50' },
      'Asia/Seoul',
    );
    expect(result.accounts[0].timeZone).toBe('America/Los_Angeles');
    expect(result).toMatchObject({
      dateFrom: '2026-10-04',
      dateTo: '2026-11-02',
    });
    expect(result.accounts[0].daily.map(({ date }) => date)).toEqual(
      Array.from({ length: 30 }, (_, index) =>
        new Date(Date.UTC(2026, 9, 4 + index)).toISOString().slice(0, 10),
      ),
    );
    expect(http.postJson).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        query: expect.stringContaining("BETWEEN '2026-10-04' AND '2026-11-02'"),
      }),
      expect.any(Object),
    );
  });

  it('uses separate metadata and date-segmented queries and preserves paused zero-activity campaigns', async () => {
    http.postJson.mockImplementation(async (url, body) => {
      if (!/FROM customer\b|segments\.date/.test(body.query))
        return { results: [campaign(), campaign('102')] };
      return provider(url, body);
    });
    const result = await service.getReport('20', range);
    expect(result.status).toBe('ok');
    const report = result.accounts[0];
    expect(report).toMatchObject({
      status: 'ok',
      name: 'Verified advertiser',
      currency: 'USD',
      testAccount: false,
      fetchedAt: '2026-11-02T00:30:00.000Z',
    });
    expect(report.campaigns).toHaveLength(2);
    expect(report.campaigns[1]).toMatchObject({
      id: '102',
      status: 'PAUSED',
      primaryStatus: 'PAUSED',
      channel: 'SEARCH',
      budgetMicros: '9007199254740993',
      budgetPeriod: 'DAILY',
      metrics: {
        costMicros: '0',
        impressions: 0,
        clicks: 0,
        conversions: 0,
        ctr: null,
        averageCpc: null,
        costPerConversion: null,
        roas: null,
      },
    });
    expect(report.daily).toHaveLength(2);
    expect(report.daily[1]).toMatchObject({
      date: '2026-11-02',
      costMicros: '0',
      ctr: null,
    });
    expect(report.totals).toMatchObject({
      costMicros: '10000000',
      conversions: 2.5,
    });
    const queries = http.postJson.mock.calls.map(([, body]) => body.query);
    expect(queries).toHaveLength(3);
    expect(queries[1]).toContain('FROM campaign');
    expect(queries[1]).not.toMatch(/segments\.|metrics\.|WHERE/);
    expect(queries[2]).toContain("BETWEEN '2026-11-01' AND '2026-11-02'");
    expect(queries[2]).toContain('metrics.conversions_value');
  });

  it('recomputes weighted metrics and exact micros across daily campaign rows', async () => {
    http.postJson.mockImplementation(async (url, body) =>
      /segments\.date/.test(body.query)
        ? {
            results: [
              daily(),
              daily('101', '2026-11-02', {
                impressions: '900',
                clicks: '9',
                costMicros: '90000000',
                conversions: 7.5,
                conversionsValue: 170,
              }),
            ],
          }
        : provider(url, body),
    );
    const report = await service.getReport('20', range);
    const total = report.accounts[0].totals;
    expect(total).toMatchObject({
      impressions: 1000,
      clicks: 19,
      costMicros: '100000000',
      conversions: 10,
      conversionValue: 200,
      ctr: 0.019,
      costPerConversion: 10,
      roas: 2,
    });
    expect(total.averageCpc).toBeCloseTo(100 / 19, 12);
    expect(report.accounts[0].campaigns[0].metrics).toEqual(total);
    expect(report.summaries[0].totals).toEqual(total);
    http.postJson.mockImplementation(async (url, body) =>
      /segments\.date/.test(body.query)
        ? {
            results: [
              daily('101', range.dateFrom, { costMicros: '9007199254740993' }),
              daily('101', range.dateTo, { costMicros: '9007199254740995' }),
            ],
          }
        : provider(url, body),
    );
    const exact = await service.getReport('20', range);
    expect(exact.accounts[0].totals.costMicros).toBe('18014398509481988');
    expect(exact.accounts[0].campaigns[0].metrics.costMicros).toBe(
      '18014398509481988',
    );
    expect(exact.summaries[0].totals.costMicros).toBe('18014398509481988');
  });

  it('returns a genuine empty provider result as successful zeros', async () => {
    http.postJson.mockImplementation(async (url, body) =>
      /FROM customer\b/.test(body.query)
        ? provider(url, body)
        : { results: [] },
    );
    const result = await service.getReport('20', range);
    expect(result.status).toBe('ok');
    expect(result.accounts[0]).toMatchObject({
      status: 'ok',
      campaigns: [],
      totals: { costMicros: '0', ctr: null },
      error: null,
    });
    expect(result.accounts[0].daily).toHaveLength(2);
  });

  it('sends the registered manager as login-customer-id on every read-only search', async () => {
    registered[0].loginCustomerId = '9876543210';
    await service.getReport('20', range);
    expect(http.postJson).toHaveBeenCalledTimes(3);
    for (const [url, body, headers] of http.postJson.mock.calls) {
      expect(url).toBe(
        'https://googleads.googleapis.com/v25/customers/1234567890/googleAds:search',
      );
      expect(body.query.trim()).toMatch(/^SELECT /);
      expect(headers).toEqual({
        Authorization: 'Bearer offline-access-token',
        'login-customer-id': '9876543210',
      });
    }
  });

  it('omits manager credentials when the registered account has no manager', async () => {
    await service.getReport('20', range);
    for (const [, , headers] of http.postJson.mock.calls) {
      expect(headers).not.toHaveProperty('login-customer-id');
    }
  });

  it('follows every pageToken independently for customer, campaign metadata and daily queries', async () => {
    http.postJson.mockImplementation(async (url, body) => {
      const base = await provider(url, body);
      if (/FROM customer\b/.test(body.query))
        return body.pageToken
          ? { results: [] }
          : { ...base, nextPageToken: 'customer-2' };
      const isDaily = /segments\.date/.test(body.query);
      if (!body.pageToken) return { ...base, nextPageToken: 'page-2' };
      if (body.pageToken === 'page-2')
        return {
          results: isDaily ? [daily('102')] : [campaign('102')],
          nextPageToken: 'page-3',
        };
      if (body.pageToken === 'page-3')
        return { results: isDaily ? [daily('103')] : [campaign('103')] };
      throw new Error('Unexpected offline page token');
    });
    const result = await service.getReport('20', range);
    expect(result.status).toBe('ok');
    expect(result.accounts[0].campaigns.map(({ id }) => id)).toEqual([
      '101',
      '102',
      '103',
    ]);
    expect(result.accounts[0].totals).toMatchObject({
      costMicros: '30000000',
      conversions: 7.5,
    });
    expect(http.postJson.mock.calls.map(([, body]) => body.pageToken)).toEqual([
      undefined,
      'customer-2',
      undefined,
      'page-2',
      'page-3',
      undefined,
      'page-2',
      'page-3',
    ]);
    const calls = http.postJson.mock.calls;
    expect(calls[2][1].query).toBe(calls[4][1].query);
    expect(calls[5][1].query).toBe(calls[7][1].query);
  });

  it.each(['customer', 'metadata', 'daily'])(
    'treats repeated %s page tokens as errors, not partial or zero success',
    async (stage) => {
      http.postJson.mockImplementation(async (url, body) => {
        const current = /FROM customer\b/.test(body.query)
          ? 'customer'
          : /segments\.date/.test(body.query)
          ? 'daily'
          : 'metadata';
        const response = await provider(url, body);
        return current === stage
          ? { ...response, nextPageToken: 'loop' }
          : response;
      });
      const result = await service.getReport('20', range);
      expect(result).toMatchObject({ status: 'error', summaries: [] });
      expect(result.accounts[0]).toMatchObject({
        status: 'error',
        totals: null,
        daily: [],
        campaigns: [],
        fetchedAt: null,
        error: { code: 'GOOGLE_ADS_REPORT_FAILED' },
      });
      expect(
        http.postJson.mock.calls.filter(
          ([, body]) => body.pageToken === 'loop',
        ),
      ).toHaveLength(1);
    },
  );

  it('shares an in-flight token promise for one connection across accounts and fan-out batches', async () => {
    registered = Array.from({ length: 4 }, (_, index) =>
      account({
        id: String(50 + index),
        externalAccountId: String(1234567890 + index),
      }),
    );
    let resolveToken: (value: string) => void;
    oauth.getAccessToken.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveToken = resolve;
      }),
    );
    const pending = service.getReport('20', range);
    await Promise.resolve();
    await Promise.resolve();
    expect(oauth.getAccessToken).toHaveBeenCalledTimes(1);
    expect(http.postJson).not.toHaveBeenCalled();
    resolveToken('shared-offline-token');
    const result = await pending;
    expect(result.status).toBe('ok');
    expect(result.accounts).toHaveLength(4);
    expect(oauth.getAccessToken).toHaveBeenCalledTimes(1);
    expect(
      http.postJson.mock.calls.every(
        ([, , headers]) =>
          headers.Authorization === 'Bearer shared-offline-token',
      ),
    ).toBe(true);
  });

  it('does not share tokens between different connections or separate report requests', async () => {
    registered.push(
      account({
        id: '51',
        connectionId: '31',
        externalAccountId: '2222222222',
      }),
    );
    oauth.getAccessToken.mockImplementation(
      async (_workspaceId, connectionId) => `offline-${connectionId}`,
    );
    await service.getReport('20', range);
    await service.getReport('20', range);
    expect(oauth.getAccessToken).toHaveBeenCalledTimes(4);
    for (const [url, , headers] of http.postJson.mock.calls) {
      expect(headers.Authorization).toBe(
        url.includes('/1234567890/')
          ? 'Bearer offline-30'
          : 'Bearer offline-31',
      );
    }
  });

  it('shares a rejected token promise without contacting Google or inventing zero totals', async () => {
    registered.push(account({ id: '51', externalAccountId: '2222222222' }));
    oauth.getAccessToken.mockRejectedValue(
      new UnauthorizedException('offline-private-token-detail'),
    );
    const result = await service.getReport('20', range);
    expect(oauth.getAccessToken).toHaveBeenCalledTimes(1);
    expect(http.postJson).not.toHaveBeenCalled();
    expect(result.status).toBe('error');
    expect(result.summaries).toEqual([]);
    for (const report of result.accounts) {
      expect(report).toMatchObject({
        totals: null,
        daily: [],
        error: { code: 'GOOGLE_ADS_REAUTH_REQUIRED' },
      });
    }
    expect(JSON.stringify(result)).not.toContain(
      'offline-private-token-detail',
    );
  });

  it('marks a provider 401 as reauthorization required in the correct workspace and connection', async () => {
    http.postJson.mockRejectedValue(
      new GoogleAdsHttpError(401, {
        error: { message: 'offline-secret-provider-detail' },
      }),
    );
    const result = await service.getReport('20', range);
    expect(oauth.markReauthorizationRequired).toHaveBeenCalledWith(
      '20',
      '30',
      'GOOGLE_ADS_ACCESS_TOKEN_REJECTED',
    );
    expect(result.accounts[0]).toMatchObject({
      status: 'error',
      totals: null,
      fetchedAt: null,
      error: { code: 'GOOGLE_ADS_REAUTH_REQUIRED' },
    });
    expect(result.summaries).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(
      'offline-secret-provider-detail',
    );
  });

  it.each([
    [403, 'GOOGLE_ADS_PERMISSION_DENIED'],
    [429, 'GOOGLE_ADS_RATE_LIMITED'],
    [503, 'GOOGLE_ADS_UPSTREAM_UNAVAILABLE'],
  ])(
    'sanitizes HTTP %s and keeps failed accounts out of mixed-currency partial totals',
    async (status, code) => {
      registered.push(
        account({ id: '51', externalAccountId: '2222222222' }),
        account({ id: '52', externalAccountId: '3333333333', currency: 'KRW' }),
      );
      http.postJson.mockImplementation(async (url, body) => {
        if (url.includes('/customers/2222222222/'))
          throw new GoogleAdsHttpError(Number(status), {
            error: {
              message: 'offline-secret-developer-token',
              requestId: 'private-request-id',
              query: 'private-GAQL',
            },
          });
        return provider(url, body);
      });
      const result = await service.getReport('20', range);
      expect(result.status).toBe('partial');
      expect(result.accounts[1]).toMatchObject({
        status: 'error',
        totals: null,
        campaigns: [],
        daily: [],
        fetchedAt: null,
        error: { code },
      });
      expect(
        result.summaries.map(({ currency, accountIds }) => ({
          currency,
          accountIds,
        })),
      ).toEqual([
        { currency: 'KRW', accountIds: ['52'] },
        { currency: 'USD', accountIds: ['50'] },
      ]);
      expect(
        result.summaries.every(
          ({ totals }) => totals.costMicros === '10000000',
        ),
      ).toBe(true);
      expect(JSON.stringify(result)).not.toMatch(
        /offline-secret|private-request-id|private-GAQL|offline-access-token/,
      );
      expect(oauth.markReauthorizationRequired).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      campaign: { id: 'unknown' },
      segments: { date: range.dateFrom },
      metrics: {},
    },
    daily('101', '2026-10-31'),
    daily('101', range.dateFrom, { costMicros: Number.MAX_SAFE_INTEGER + 1 }),
  ])(
    'rejects inconsistent or imprecise provider rows without publishing partial totals %j',
    async (row) => {
      http.postJson.mockImplementation(async (url, body) =>
        /segments\.date/.test(body.query)
          ? { results: [daily(), row] }
          : provider(url, body),
      );
      const result = await service.getReport('20', range);
      expect(result).toMatchObject({ status: 'error', summaries: [] });
      expect(result.accounts[0]).toMatchObject({
        status: 'error',
        totals: null,
        daily: [],
        campaigns: [],
      });
    },
  );

  it.each(['CLOSED', 'CANCELED', 'SUSPENDED'])(
    'blocks real inactive customer status %s even with the local test flag',
    async (status) => {
      process.env.GOOGLE_ADS_ALLOW_TEST_ACCOUNTS = 'true';
      http.postJson.mockResolvedValue({
        results: [
          {
            customer: {
              id: '1234567890',
              currencyCode: 'USD',
              timeZone: 'America/Los_Angeles',
              status,
              testAccount: false,
            },
          },
        ],
      });
      const result = await service.getReport('20', range);
      expect(result.accounts[0]).toMatchObject({
        status: 'error',
        totals: null,
        error: { code: 'GOOGLE_ADS_CUSTOMER_NOT_ENABLED' },
      });
      expect(http.postJson).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['test', 'true', true],
    ['development', 'true', true],
    ['production', 'true', false],
    ['test', 'false', false],
  ])(
    'allows a Google-verified CLOSED test account only in local opted-in mode (%s, %s)',
    async (environment, flag, allowed) => {
      process.env.NODE_ENV = String(environment);
      process.env.GOOGLE_ADS_ALLOW_TEST_ACCOUNTS = String(flag);
      http.postJson.mockImplementation(async (url, body) => {
        if (/FROM customer\b/.test(body.query))
          return {
            results: [
              {
                customer: {
                  id: '1234567890',
                  currencyCode: 'USD',
                  timeZone: 'America/Los_Angeles',
                  status: 'CLOSED',
                  testAccount: true,
                },
              },
            ],
          };
        return provider(url, body);
      });
      const result = await service.getReport('20', range);
      expect(result.accounts[0].status).toBe(allowed ? 'ok' : 'error');
      expect(result.accounts[0].testAccount).toBe(true);
      expect(http.postJson).toHaveBeenCalledTimes(allowed ? 3 : 1);
    },
  );

  it.each([
    { id: '9999999999' },
    { currencyCode: undefined },
    { timeZone: undefined },
    { manager: true },
  ])(
    'rejects mismatched, incomplete or manager customer metadata %j',
    async (overrides) => {
      http.postJson.mockResolvedValue({
        results: [
          {
            customer: {
              id: '1234567890',
              currencyCode: 'USD',
              timeZone: 'America/Los_Angeles',
              status: 'ENABLED',
              ...overrides,
            },
          },
        ],
      });
      const result = await service.getReport('20', range);
      expect(result.accounts[0]).toMatchObject({
        status: 'error',
        totals: null,
      });
      expect(result.summaries).toEqual([]);
      expect(http.postJson).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    null,
    { results: null },
    { results: {} },
    { results: 'not-an-array' },
    { results: [], nextPageToken: 123 },
    { results: [], nextPageToken: {} },
    { results: [], nextPageToken: null },
    { results: [null] },
  ])(
    'does not publish false zeros for malformed upstream results or page tokens %j',
    async (response) => {
      http.postJson.mockImplementation(async (url, body) =>
        /segments\.date/.test(body.query) ? response : provider(url, body),
      );
      const result = await service.getReport('20', range);
      expect(result).toMatchObject({ status: 'error', summaries: [] });
      expect(result.accounts[0]).toMatchObject({
        status: 'error',
        totals: null,
        daily: [],
        campaigns: [],
        error: { code: 'GOOGLE_ADS_REPORT_FAILED' },
      });
    },
  );

  it.each([
    null,
    'private-offline-error',
    {},
    { error: { details: 'not-an-array' } },
    { error: { details: {} } },
    {
      error: {
        details: [
          null,
          { errors: 'not-an-array' },
          { errors: {} },
          { errors: [null] },
        ],
      },
    },
  ])(
    'sanitizes malformed Google error.details/errors arrays without losing the whole report %j',
    async (body) => {
      registered.push(account({ id: '51', externalAccountId: '2222222222' }));
      http.postJson.mockImplementation(async (url, query) => {
        if (url.includes('/customers/2222222222/'))
          throw new GoogleAdsHttpError(403, body);
        return provider(url, query);
      });
      const result = await service.getReport('20', range);
      expect(result.status).toBe('partial');
      expect(result.accounts[0].status).toBe('ok');
      expect(result.accounts[1]).toMatchObject({
        status: 'error',
        totals: null,
        error: {
          code: 'GOOGLE_ADS_PERMISSION_DENIED',
          message: expect.any(String),
        },
      });
      expect(result.summaries[0].accountIds).toEqual(['50']);
      expect(JSON.stringify(result)).not.toContain('private-offline-error');
    },
  );

  it('preserves a nested CUSTOMER_NOT_ENABLED code without exposing Google error details', async () => {
    http.postJson.mockRejectedValue(
      new GoogleAdsHttpError(403, {
        error: {
          details: [
            {
              errors: [
                {
                  errorCode: { authorizationError: 'CUSTOMER_NOT_ENABLED' },
                  message: 'private-offline-provider-message',
                },
              ],
            },
          ],
        },
      }),
    );
    const result = await service.getReport('20', range);
    expect(result.accounts[0].error.code).toBe(
      'GOOGLE_ADS_CUSTOMER_NOT_ENABLED',
    );
    expect(result.accounts[0].totals).toBeNull();
    expect(JSON.stringify(result)).not.toContain(
      'private-offline-provider-message',
    );
  });
});
