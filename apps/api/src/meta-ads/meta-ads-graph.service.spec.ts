import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { EventEmitter } from 'events';
import { ClientRequest, IncomingMessage } from 'http';
import * as https from 'https';
import {
  MetaAdsGraphError,
  MetaAdsGraphService,
} from './meta-ads-graph.service';

jest.mock('https', () => ({ request: jest.fn() }));

type ResponsePlan = {
  body?: unknown;
  raw?: string;
  status?: number;
  chunks?: Buffer[];
  mode?:
    | 'request-error'
    | 'response-error'
    | 'aborted'
    | 'close'
    | 'hang'
    | 'throw';
};
type RecordedRequest = {
  options: https.RequestOptions;
  body?: string;
  request: ClientRequest;
  response?: IncomingMessage;
};

const NOW = 1_800_000_000_000;
const TOKEN = 'test-user-token';
const SECRET = 'test-app-secret';
const account = (id = '123') => ({
  id: `act_${id}`,
  account_id: id,
  name: 'Test account',
  currency: 'KRW',
  timezone_name: 'Asia/Seoul',
  account_status: 1,
});
const insight = () => ({
  campaign_id: '456',
  account_currency: 'KRW',
  impressions: '90071992547409931234567890',
  clicks: '0',
  spend: '12345678901234567890.000100',
  reach: '100',
});

describe('MetaAdsGraphService', () => {
  let config: Record<string, string>;
  let service: MetaAdsGraphService;
  let plans: ResponsePlan[];
  let requests: RecordedRequest[];
  const mockedRequest = https.request as jest.Mock;
  const enqueue = (body: unknown, status = 200) => plans.push({ body, status });
  const url = (index = 0) =>
    new URL(
      requests[index].options.path as string,
      'https://graph.facebook.com',
    );
  const debugData = () => ({
    is_valid: true,
    app_id: '123456',
    type: 'USER',
    user_id: '98765432101234567890',
    scopes: ['public_profile', 'ads_read'],
    expires_at: NOW / 1000 + 8000,
    data_access_expires_at: NOW / 1000 + 4000,
  });
  const exchange = (
    data: unknown = debugData(),
    long: unknown = {
      access_token: 'long-token',
      expires_in: 10_000,
    },
  ) => {
    enqueue({ access_token: 'short-token', expires_in: 3600 });
    enqueue(long);
    enqueue({ data });
    return service.exchangeCode('test-code');
  };

  beforeEach(() => {
    config = {
      META_APP_ID: '123456',
      META_APP_SECRET: SECRET,
      META_GRAPH_API_VERSION: 'v42.7',
      META_REDIRECT_URI: 'https://example.test/meta/callback',
    };
    service = new MetaAdsGraphService({
      get: (key: string) => config[key],
    } as ConfigService);
    plans = [];
    requests = [];
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    mockedRequest.mockReset();
    mockedRequest.mockImplementation((options, callback) => {
      const plan = plans.shift();
      if (!plan || plan.mode === 'throw')
        throw new Error('sensitive transport detail');
      const request = new EventEmitter() as ClientRequest;
      const recorded: RecordedRequest = { options, request };
      requests.push(recorded);
      request.destroy = jest.fn(() => request);
      request.end = jest.fn((body?: string) => {
        recorded.body = body;
        void Promise.resolve().then(() => {
          if (plan.mode === 'request-error') {
            request.emit('error', new Error('sensitive transport detail'));
            return;
          }
          const response = new EventEmitter() as IncomingMessage;
          recorded.response = response;
          response.statusCode = plan.status ?? 200;
          response.complete = false;
          response.destroy = jest.fn(() => response);
          callback(response);
          if (plan.mode === 'hang') return;
          if (plan.mode === 'response-error') {
            response.emit('error', new Error('sensitive response detail'));
            return;
          }
          if (plan.mode === 'aborted' || plan.mode === 'close') {
            response.emit(plan.mode);
            return;
          }
          for (const chunk of plan.chunks ?? [
            Buffer.from(plan.raw ?? JSON.stringify(plan.body)),
          ]) {
            response.emit('data', chunk);
          }
          response.complete = true;
          response.emit('end');
          response.emit('close');
        });
        return request;
      }) as unknown as ClientRequest['end'];
      return request;
    });
  });

  afterEach(() => {
    expect(plans).toHaveLength(0);
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('configuration', () => {
    it('does not fail construction without configuration or assume a version', () => {
      config = {};
      expect(service.configuration()).toEqual({
        configured: false,
        missing: [
          'META_APP_ID',
          'META_APP_SECRET',
          'META_GRAPH_API_VERSION',
          'META_REDIRECT_URI',
        ],
      });
      expect(() => service.apiVersion()).toThrow(ServiceUnavailableException);
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it.each([
      'META_APP_ID',
      'META_APP_SECRET',
      'META_GRAPH_API_VERSION',
      'META_REDIRECT_URI',
    ])(
      'reports missing %s and fails at operation time with a fixed response',
      async (key) => {
        config[key] = ' ';
        expect(service.configuration()).toEqual({
          configured: false,
          missing: [key],
        });
        const error = await service.listAccounts(TOKEN).catch((error) => error);
        expect(error).toBeInstanceOf(ServiceUnavailableException);
        expect(error.getResponse()).toEqual({
          code: 'META_ADS_NOT_CONFIGURED',
          message: 'Meta Ads is not configured',
        });
        expect(mockedRequest).not.toHaveBeenCalled();
      },
    );

    it.each([
      'v25',
      '25.0',
      'v25.0/path',
      'https://evil.test',
      'v1.0?x=y',
      'v1.0\nx',
    ])('rejects unsafe version %s', (version) => {
      config.META_GRAPH_API_VERSION = version;
      expect(service.configuration().missing).toEqual([
        'META_GRAPH_API_VERSION',
      ]);
      expect(() => service.apiVersion()).toThrow(ServiceUnavailableException);
    });

    it('exposes trimmed explicit configuration and ignores optional login configuration', () => {
      config.META_GRAPH_API_VERSION = ' v0.0 ';
      expect(service.apiVersion()).toBe('v0.0');
      expect(service.requiredConfig('META_APP_ID')).toBe('123456');
      expect(service.configuration()).toEqual({
        configured: true,
        missing: [],
      });
    });

    it.each(['abc', '123/456', '1e10', '-1'])(
      'rejects nonnumeric app ID %s',
      (id) => {
        config.META_APP_ID = id;
        expect(service.configuration().missing).toEqual(['META_APP_ID']);
        expect(() => service.requiredConfig('META_APP_ID')).toThrow(
          ServiceUnavailableException,
        );
      },
    );

    it.each([
      'http://example.test/callback',
      'https://user:password@example.test/callback',
      'https://example.test/callback?code=x',
      'https://example.test/callback?',
      'https://example.test/callback#',
      'https://example.test/callback#fragment',
      'https://example.test/call\nback',
      'https://example.test\\callback',
      '/relative/callback',
      'javascript:alert(1)',
      'http://localhost.evil.test/callback',
      'http://192.168.0.1/callback',
    ])('rejects invalid redirect URI %s', (uri) => {
      config.META_REDIRECT_URI = uri;
      expect(service.configuration().missing).toEqual(['META_REDIRECT_URI']);
    });

    it.each([
      'https://example.test/callback',
      'http://localhost:3000/callback',
      'http://127.0.0.1:3000/callback',
      'http://127.0.0.2/callback',
      'http://[::1]:3000/callback',
    ])('accepts safe redirect URI %s', (uri) => {
      config.META_REDIRECT_URI = uri;
      expect(service.configuration().configured).toBe(true);
    });
  });

  describe('token exchange', () => {
    it('POSTs both exchanges, debugs with app authentication, and uses the earliest expiry', async () => {
      const result = await exchange();
      expect(result).toEqual({
        accessToken: 'long-token',
        expiresAt: new Date(NOW + 4_000_000),
        externalUserId: '98765432101234567890',
        scopes: ['public_profile', 'ads_read'],
      });
      expect(requests.map(({ options }) => options.method)).toEqual([
        'POST',
        'POST',
        'GET',
      ]);
      expect(url(0).pathname).toBe('/v42.7/oauth/access_token');
      expect(url(0).search).toBe('');
      expect(Object.fromEntries(new URLSearchParams(requests[0].body))).toEqual(
        {
          client_id: '123456',
          client_secret: SECRET,
          redirect_uri: config.META_REDIRECT_URI,
          code: 'test-code',
        },
      );
      expect(Object.fromEntries(new URLSearchParams(requests[1].body))).toEqual(
        {
          client_id: '123456',
          client_secret: SECRET,
          grant_type: 'fb_exchange_token',
          fb_exchange_token: 'short-token',
          appsecret_proof: createHmac('sha256', SECRET)
            .update('short-token')
            .digest('hex'),
        },
      );
      expect(requests[1].options.headers).toMatchObject({
        Authorization: 'Bearer short-token',
      });
      expect(url(2).pathname).toBe('/v42.7/debug_token');
      expect(url(2).searchParams.get('input_token')).toBe('long-token');
      expect(url(2).searchParams.has('access_token')).toBe(false);
      expect(requests[2].options.headers).toMatchObject({
        Authorization: `Bearer 123456|${SECRET}`,
      });
      for (const { options } of requests) {
        expect(options).toMatchObject({
          protocol: 'https:',
          hostname: 'graph.facebook.com',
          port: 443,
          rejectUnauthorized: true,
        });
      }
    });

    it('accepts ads_management and removes duplicate scopes', async () => {
      const result = await exchange({
        ...debugData(),
        scopes: ['ads_management', 'ads_management'],
      });
      expect(result.scopes).toEqual(['ads_management']);
    });

    it('honors exchange expires_in when shorter than debug expiries', async () => {
      const result = await exchange(debugData(), {
        access_token: 'long-token',
        expires_in: 100,
      });
      expect(result.expiresAt).toEqual(new Date(NOW + 100_000));
    });

    it('can use debug expiry without exchange expires_in and ignores zero expiry sentinels', async () => {
      const result = await exchange(
        { ...debugData(), data_access_expires_at: 0 },
        { access_token: 'long-token' },
      );
      expect(result.expiresAt).toEqual(new Date(NOW + 8_000_000));
    });

    it.each([
      { is_valid: false },
      { app_id: 'another-app' },
      { app_id: 123456 },
      { type: 'PAGE' },
      { expires_at: NOW / 1000 - 1 },
      { data_access_expires_at: NOW / 1000 },
    ])(
      'requires reauthorization for invalid token metadata %j',
      async (patch) => {
        await expect(
          exchange({ ...debugData(), ...patch }),
        ).rejects.toMatchObject({
          code: 'META_ADS_REAUTHORIZATION_REQUIRED',
          status: 401,
          reauthorizationRequired: true,
        });
      },
    );

    it.each([
      { user_id: 987 },
      { user_id: '' },
      { scopes: undefined },
      { scopes: ['ads_read', null] },
      { expires_at: '1800008000' },
      { expires_at: -1 },
      { expires_at: 1.5 },
      { expires_at: 8_640_000_000_001 },
      { data_access_expires_at: undefined },
    ])('rejects malformed token metadata %j', async (patch) => {
      await expect(
        exchange({ ...debugData(), ...patch }),
      ).rejects.toMatchObject({
        code: 'META_ADS_INVALID_RESPONSE',
        status: 502,
      });
    });

    it.each([0, -1, '3600', 1.5, Number.MAX_SAFE_INTEGER])(
      'rejects invalid exchange expiry %s',
      async (expires_in) => {
        await expect(
          exchange(debugData(), { access_token: 'long-token', expires_in }),
        ).rejects.toMatchObject({
          code: 'META_ADS_INVALID_RESPONSE',
        });
      },
    );

    it('rejects a token without any finite expiry', async () => {
      await expect(
        exchange(
          { ...debugData(), expires_at: 0, data_access_expires_at: 0 },
          { access_token: 'long-token' },
        ),
      ).rejects.toMatchObject({ code: 'META_ADS_INVALID_RESPONSE' });
    });

    it.each([{ scopes: [] }, { scopes: ['public_profile'] }])(
      'requires an ads permission: %j',
      async ({ scopes }) => {
        await expect(
          exchange({ ...debugData(), scopes }),
        ).rejects.toMatchObject({
          code: 'META_ADS_PERMISSION_REQUIRED',
          status: 403,
        });
      },
    );

    it.each([undefined, '', 'token\r\nheader', 123])(
      'rejects invalid token response %s',
      async (token) => {
        enqueue({ access_token: token });
        await expect(service.exchangeCode('test-code')).rejects.toMatchObject({
          code: 'META_ADS_INVALID_RESPONSE',
        });
        expect(requests).toHaveLength(1);
      },
    );
  });

  describe('accounts and pagination', () => {
    it('uses cursor-only pagination on the fixed host, authenticates every page, and deduplicates accounts', async () => {
      enqueue({
        data: [account()],
        paging: {
          next: 'http://evil.test/steal?access_token=attacker-token&fields=evil',
          cursors: { after: 'cursor+/=one' },
        },
      });
      enqueue({
        data: [account(), account('789')],
        paging: { cursors: { after: 'terminal' } },
      });
      await expect(service.listAccounts(TOKEN)).resolves.toEqual([
        {
          externalAccountId: '123',
          name: 'Test account',
          currency: 'KRW',
          timezone: 'Asia/Seoul',
          accountStatus: 1,
        },
        {
          externalAccountId: '789',
          name: 'Test account',
          currency: 'KRW',
          timezone: 'Asia/Seoul',
          accountStatus: 1,
        },
      ]);
      expect(url(0).searchParams.has('after')).toBe(false);
      expect(url(1).searchParams.get('after')).toBe('cursor+/=one');
      for (const [index, { options }] of requests.entries()) {
        expect(options.hostname).toBe('graph.facebook.com');
        expect(url(index).pathname).toBe('/v42.7/me/adaccounts');
        expect(url(index).searchParams.get('fields')).toContain(
          'account_status',
        );
        expect(url(index).searchParams.get('limit')).toBe('100');
        expect(url(index).searchParams.has('access_token')).toBe(false);
        expect(url(index).searchParams.get('appsecret_proof')).toBe(
          createHmac('sha256', SECRET).update(TOKEN).digest('hex'),
        );
        expect(options.headers).toMatchObject({
          Authorization: `Bearer ${TOKEN}`,
        });
      }
    });

    it('continues across empty pages when a continuation exists', async () => {
      enqueue({
        data: [],
        paging: { next: 'ignored', cursors: { after: 'next' } },
      });
      enqueue({ data: [account()] });
      await expect(service.listAccounts(TOKEN)).resolves.toHaveLength(1);
    });

    it('does not reuse a previous invocation cursor', async () => {
      enqueue({
        data: [],
        paging: { next: 'ignored', cursors: { after: 'next' } },
      });
      enqueue({ data: [] });
      enqueue({ data: [] });
      await service.listAccounts(TOKEN);
      await service.listAccounts('different-token');
      expect(url(2).searchParams.has('after')).toBe(false);
      expect(requests[2].options.headers).toMatchObject({
        Authorization: 'Bearer different-token',
      });
    });

    it.each([
      { next: 'ignored' },
      { next: 'ignored', cursors: {} },
      { next: 'ignored', cursors: { after: '' } },
      { next: 'ignored', cursors: { after: 123 } },
      { next: 'ignored', cursors: { after: 'x\n' } },
      { next: 'ignored', cursors: { after: 'x'.repeat(4097) } },
      { next: 123, cursors: { after: 'next' } },
      { next: '', cursors: { after: 'next' } },
      null,
    ])(
      'fails rather than truncating invalid paging state %j',
      async (paging) => {
        enqueue({ data: [account()], paging });
        await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
          code: 'META_ADS_INVALID_RESPONSE',
        });
      },
    );

    it('detects repeated cursors without returning accumulated data', async () => {
      for (let page = 0; page < 2; page++) {
        enqueue({
          data: [account()],
          paging: { next: 'ignored', cursors: { after: 'repeat' } },
        });
      }
      await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
        code: 'META_ADS_INVALID_RESPONSE',
      });
      expect(requests).toHaveLength(2);
    });

    it('fails at 100 pages when more data remains', async () => {
      for (let page = 0; page < 100; page++) {
        enqueue({
          data: [],
          paging: { next: 'ignored', cursors: { after: `page-${page}` } },
        });
      }
      await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
        code: 'META_ADS_PAGINATION_LIMIT',
        status: 502,
      });
      expect(requests).toHaveLength(100);
    });

    it('accepts a complete result ending on page 100', async () => {
      for (let page = 0; page < 99; page++) {
        enqueue({
          data: [],
          paging: { next: 'ignored', cursors: { after: `page-${page}` } },
        });
      }
      enqueue({ data: [account()] });
      await expect(service.listAccounts(TOKEN)).resolves.toHaveLength(1);
      expect(requests).toHaveLength(100);
    });

    it('reads and validates one account, including an id-only account response', async () => {
      const row = account();
      delete row.account_id;
      enqueue(row);
      await expect(service.getAccount(TOKEN, '123')).resolves.toMatchObject({
        externalAccountId: '123',
      });
      expect(url().pathname).toBe('/v42.7/act_123');
    });

    it('rejects a different account than requested', async () => {
      enqueue(account('456'));
      await expect(service.getAccount(TOKEN, '123')).rejects.toMatchObject({
        code: 'META_ADS_INVALID_RESPONSE',
      });
    });

    it.each([
      { account_id: 123 },
      { account_id: '123\n', id: 'act_123\n' },
      { account_id: undefined, id: 'act_123\n' },
      { id: 'act_456' },
      { name: '' },
      { name: 'x'.repeat(161) },
      { currency: 'krw' },
      { timezone_name: 'Invalid/Timezone' },
      { timezone_name: 'x'.repeat(65) },
      { timezone_name: '' },
      { account_status: '1' },
      { account_status: -1 },
      { account_status: 1.5 },
    ])('rejects malformed account fields %j', async (patch) => {
      enqueue({ data: [{ ...account(), ...patch }] });
      await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
        code: 'META_ADS_INVALID_RESPONSE',
      });
    });

    it('accepts a 160-character account name', async () => {
      enqueue({ data: [{ ...account(), name: 'x'.repeat(160) }] });
      await expect(service.listAccounts(TOKEN)).resolves.toHaveLength(1);
    });

    it('validates duplicate account rows rather than discarding malformed duplicates', async () => {
      enqueue({ data: [account(), { ...account(), currency: null }] });
      await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
        code: 'META_ADS_INVALID_RESPONSE',
      });
    });
  });

  describe('campaigns and insights', () => {
    const campaign = () => ({
      id: '456',
      name: 'Campaign',
      status: 'ARCHIVED',
      effective_status: 'ARCHIVED',
      objective: 'OUTCOME_SALES',
      daily_budget: '900719925474099312345',
    });

    it('requests every campaign state, paginates, and preserves minor-unit budgets', async () => {
      enqueue({
        data: [campaign()],
        paging: { next: 'ignored', cursors: { after: 'next' } },
      });
      enqueue({
        data: [
          {
            ...campaign(),
            id: '789',
            status: 'DELETED',
            lifetime_budget: '1000',
          },
        ],
      });
      await expect(service.campaigns(TOKEN, '123')).resolves.toEqual([
        {
          id: '456',
          name: 'Campaign',
          status: 'ARCHIVED',
          effectiveStatus: 'ARCHIVED',
          objective: 'OUTCOME_SALES',
          dailyBudget: '900719925474099312345',
          lifetimeBudget: null,
        },
        {
          id: '789',
          name: 'Campaign',
          status: 'DELETED',
          effectiveStatus: 'ARCHIVED',
          objective: 'OUTCOME_SALES',
          dailyBudget: '900719925474099312345',
          lifetimeBudget: '1000',
        },
      ]);
      expect(url().pathname).toBe('/v42.7/act_123/campaigns');
      expect(JSON.parse(url().searchParams.get('effective_status'))).toEqual([
        'ACTIVE',
        'ARCHIVED',
        'DELETED',
        'IN_PROCESS',
        'PAUSED',
        'WITH_ISSUES',
      ]);
      expect(url(1).searchParams.get('effective_status')).toBe(
        url().searchParams.get('effective_status'),
      );
    });

    it.each([
      { daily_budget: 100 },
      { lifetime_budget: '-1' },
      { daily_budget: '1.5' },
      { id: 456 },
      { objective: null },
    ])('rejects malformed campaigns %j', async (patch) => {
      enqueue({ data: [{ ...campaign(), ...patch }] });
      await expect(service.campaigns(TOKEN, '123')).rejects.toMatchObject({
        code: 'META_ADS_INVALID_RESPONSE',
      });
    });

    it.each(['account', 'campaign'] as const)(
      'requests whole-range %s insights and never converts numeric strings',
      async (level) => {
        enqueue({
          data: [insight()],
          paging: { next: 'ignored', cursors: { after: 'next' } },
        });
        enqueue({ data: [] });
        const result = await service.insights(
          TOKEN,
          '123',
          '2026-01-01',
          '2026-01-31',
          level,
        );
        expect(result).toEqual([
          {
            ...(level === 'campaign' ? { campaignId: '456' } : {}),
            currency: 'KRW',
            impressions: '90071992547409931234567890',
            clicks: '0',
            spend: '12345678901234567890.000100',
            reach: '100',
          },
        ]);
        const fields = url().searchParams.get('fields').split(',');
        expect(fields).toEqual([
          'account_currency',
          ...(level === 'campaign' ? ['campaign_id'] : []),
          'impressions',
          'clicks',
          'spend',
          'reach',
        ]);
        for (let index = 0; index < 2; index++) {
          expect(url(index).pathname).toBe('/v42.7/act_123/insights');
          expect(url(index).searchParams.get('level')).toBe(level);
          expect(JSON.parse(url(index).searchParams.get('time_range'))).toEqual(
            { since: '2026-01-01', until: '2026-01-31' },
          );
          expect(url(index).searchParams.has('time_increment')).toBe(false);
          expect(url(index).searchParams.has('breakdowns')).toBe(false);
        }
      },
    );

    it('preserves zero metrics and nullable reach', async () => {
      enqueue({
        data: [{ ...insight(), impressions: '0', spend: '0.00', reach: null }],
      });
      await expect(
        service.insights(TOKEN, '123', '2026-01-01', '2026-01-01', 'account'),
      ).resolves.toEqual([
        {
          currency: 'KRW',
          impressions: '0',
          clicks: '0',
          spend: '0.00',
          reach: null,
        },
      ]);
    });

    it.each([
      { impressions: 1 },
      { impressions: undefined },
      { impressions: '-1' },
      { impressions: '1\n' },
      { clicks: '1.0' },
      { clicks: null },
      { clicks: '1e3' },
      { spend: 1.23 },
      { spend: '-0.1' },
      { spend: 'NaN' },
      { spend: '.5' },
      { spend: '1.' },
      { spend: '1e3' },
      { spend: ' 1' },
      { spend: '1.0\r\n' },
      { reach: 'unknown' },
      { campaign_id: undefined },
      { account_currency: undefined },
      { account_currency: null },
      { account_currency: 'krw' },
      { account_currency: 'KRW\n' },
    ])('fails closed for malformed insights %j', async (patch) => {
      enqueue({ data: [{ ...insight(), ...patch }] });
      await expect(
        service.insights(TOKEN, '123', '2026-01-01', '2026-01-31', 'campaign'),
      ).rejects.toMatchObject({ code: 'META_ADS_INVALID_RESPONSE' });
    });

    it.each([
      ['2026-02-30', '2026-03-01', 'account'],
      ['2026-1-01', '2026-01-31', 'account'],
      ['2026-02-01', '2026-01-01', 'account'],
      ['2026-01-01', '2026-01-31', 'ad'],
    ])(
      'rejects invalid insight inputs before network I/O',
      async (from, to, level) => {
        await expect(
          service.insights(TOKEN, '123', from, to, level as 'account'),
        ).rejects.toMatchObject({ code: 'META_ADS_INVALID_REQUEST' });
        expect(mockedRequest).not.toHaveBeenCalled();
      },
    );

    it.each([
      'act_123',
      '../me',
      '123?x=y',
      '123\n',
      '-1',
      '',
      'https://evil.test',
    ])('rejects unsafe account path %s', async (id) => {
      await expect(service.getAccount(TOKEN, id)).rejects.toMatchObject({
        code: 'META_ADS_INVALID_REQUEST',
      });
      expect(mockedRequest).not.toHaveBeenCalled();
    });
  });

  describe('transport and sanitized errors', () => {
    it.each([
      [190, 'META_ADS_REAUTHORIZATION_REQUIRED', 401, true],
      [102, 'META_ADS_REAUTHORIZATION_REQUIRED', 401, true],
      [200, 'META_ADS_PERMISSION_REQUIRED', 403, false],
      [10, 'META_ADS_PERMISSION_REQUIRED', 403, false],
      [4, 'META_ADS_RATE_LIMITED', 429, false],
      [17, 'META_ADS_RATE_LIMITED', 429, false],
      [32, 'META_ADS_RATE_LIMITED', 429, false],
      [613, 'META_ADS_RATE_LIMITED', 429, false],
      [999, 'META_ADS_UPSTREAM_UNAVAILABLE', 502, false],
    ])(
      'maps provider code %s without retaining raw details',
      async (providerCode, code, status, reauthorizationRequired) => {
        enqueue(
          {
            error: {
              code: providerCode,
              message: `${TOKEN} ${SECRET}`,
              error_data: { secret: SECRET },
              fbtrace_id: 'private-trace',
            },
          },
          400,
        );
        const error = await service.listAccounts(TOKEN).catch((error) => error);
        expect(error).toBeInstanceOf(MetaAdsGraphError);
        expect(error).toMatchObject({
          code,
          status,
          reauthorizationRequired,
          message: code,
        });
        expect(error).not.toHaveProperty('body');
        expect(error).not.toHaveProperty('cause');
        expect(`${error.stack} ${JSON.stringify(error)}`).not.toMatch(
          /test-user-token|test-app-secret|private-trace/,
        );
      },
    );

    it('handles a Graph error inside HTTP 200', async () => {
      enqueue({ error: { code: 190, message: TOKEN } });
      await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
        reauthorizationRequired: true,
      });
    });

    it('maps HTTP 429 even when the body is not JSON', async () => {
      plans.push({ status: 429, raw: `private ${TOKEN}` });
      await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
        code: 'META_ADS_RATE_LIMITED',
      });
    });

    it.each([301, 302, 307, 308])(
      'never follows HTTP %s redirects',
      async (status) => {
        enqueue({ location: `https://evil.test/${TOKEN}` }, status);
        await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
          code: 'META_ADS_UPSTREAM_UNAVAILABLE',
        });
        expect(requests).toHaveLength(1);
      },
    );

    it.each([
      'request-error',
      'response-error',
      'aborted',
      'close',
      'throw',
    ] as const)('sanitizes %s transport failures', async (mode) => {
      plans.push({ mode });
      await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
        code: 'META_ADS_UPSTREAM_UNAVAILABLE',
        status: 502,
      });
    });

    it.each(['not JSON', 'null', '[]', '{"data":{}}', '{"data":[null]}'])(
      'rejects malformed JSON/schema %s',
      async (raw) => {
        plans.push({ raw });
        await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
          code: 'META_ADS_INVALID_RESPONSE',
        });
      },
    );

    it('bounds response bytes across chunks and destroys oversized requests', async () => {
      plans.push({
        chunks: [Buffer.alloc(1024 * 1024), Buffer.alloc(1024 * 1024 + 1)],
      });
      await expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
        code: 'META_ADS_RESPONSE_TOO_LARGE',
      });
      expect(requests[0].request.destroy).toHaveBeenCalled();
    });

    it('decodes UTF-8 only after assembling chunks', async () => {
      const raw = Buffer.from(
        JSON.stringify({ data: [{ ...account(), name: '\uD55C\uAE00' }] }),
      );
      const split = raw.indexOf(Buffer.from('\uD55C')) + 1;
      plans.push({ chunks: [raw.subarray(0, split), raw.subarray(split)] });
      await expect(service.listAccounts(TOKEN)).resolves.toMatchObject([
        { name: '\uD55C\uAE00' },
      ]);
    });

    it('enforces an absolute timeout and ignores late response events', async () => {
      jest.useFakeTimers();
      plans.push({ mode: 'hang' });
      const result = expect(service.listAccounts(TOKEN)).rejects.toMatchObject({
        code: 'META_ADS_UPSTREAM_TIMEOUT',
        status: 504,
      });
      await Promise.resolve();
      jest.advanceTimersByTime(14_999);
      expect(requests[0].request.destroy).not.toHaveBeenCalled();
      requests[0].response.emit('data', Buffer.from('slow drip'));
      jest.advanceTimersByTime(1);
      await result;
      expect(requests[0].request.destroy).toHaveBeenCalledTimes(1);
      requests[0].response.emit('end');
      requests[0].request.emit('error', new Error('late secret'));
      expect(jest.getTimerCount()).toBe(0);
    });

    it('clears the deadline after a successful request', async () => {
      jest.useFakeTimers();
      enqueue({ data: [] });
      await service.listAccounts(TOKEN);
      expect(jest.getTimerCount()).toBe(0);
      jest.advanceTimersByTime(15_000);
      expect(requests[0].request.destroy).not.toHaveBeenCalled();
    });

    it.each(['', ' ', 'token\r\nInjected: value'])(
      'rejects invalid input tokens without making a request',
      async (token) => {
        await expect(service.listAccounts(token)).rejects.toMatchObject({
          code: 'META_ADS_INVALID_REQUEST',
        });
        expect(mockedRequest).not.toHaveBeenCalled();
      },
    );
  });
});
