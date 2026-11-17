import { createHmac } from 'crypto';
import { EventEmitter } from 'events';
import * as https from 'https';
import {
  NaverAdsManagementApiService,
  NaverManagementApiError,
} from './naver-ads-management-api.service';

jest.mock('https', () => ({ request: jest.fn() }));

const creds = {
  customerId: '12345',
  apiKey: 'fixture-api-key',
  secretKey: 'fixture-secret-key',
};
const campaign = (changes = {}) => ({
  customerId: 12345,
  nccCampaignId: 'cmp-1',
  name: 'Campaign',
  campaignTp: 'WEB_SITE',
  status: 'PAUSED',
  userLock: true,
  useDailyBudget: true,
  dailyBudget: 1000,
  deliveryMethod: 'STANDARD',
  ...changes,
});
const group = (changes = {}) => ({
  customerId: 12345,
  nccCampaignId: 'cmp-1',
  nccAdgroupId: 'grp-1',
  name: 'Adgroup',
  adgroupType: 'WEB_SITE',
  status: 'PAUSED',
  userLock: true,
  bidAmt: 100,
  useCntsNetworkBidAmt: true,
  contentsNetworkBidAmt: 350,
  pcChannelId: 'chan-pc',
  mobileChannelId: 'chan-mobile',
  ...changes,
});
const keyword = (changes = {}) => ({
  customerId: 12345,
  nccCampaignId: 'cmp-1',
  nccAdgroupId: 'grp-1',
  nccKeywordId: 'kw-1',
  keyword: 'Keyword',
  status: 'PAUSED',
  userLock: true,
  bidAmt: 100,
  useGroupBidAmt: false,
  resultStatus: null,
  ...changes,
});
const channel = (id = 'chan-pc', changes = {}) => ({
  customerId: 12345,
  nccBusinessChannelId: id,
  name: 'Website',
  channelTp: 'SITE',
  status: 'ELIGIBLE',
  channelKey: 'https://example.test/',
  businessInfo: JSON.stringify({
    site: 'https://fallback.test/',
    siteName: 'Ignored',
  }),
  ...changes,
});
const campaignPayload = { name: 'Campaign', dailyBudget: '1000' };
const budgetPayload = { campaignId: 'cmp-1', dailyBudget: '2000' };
const groupPayload = {
  campaignId: 'cmp-1',
  name: 'Adgroup',
  bidAmt: '100',
  pcChannelId: 'chan-pc',
  mobileChannelId: 'chan-mobile',
};
const groupBidPayload = {
  campaignId: 'cmp-1',
  adgroupId: 'grp-1',
  bidAmt: '200',
};
const keywordPayload = {
  campaignId: 'cmp-1',
  adgroupId: 'grp-1',
  keyword: 'Keyword',
  bidAmt: '100',
};
const keywordBidPayload = {
  campaignId: 'cmp-1',
  adgroupId: 'grp-1',
  keywordId: 'kw-1',
  bidAmt: '200',
};

type Plan = {
  body?: unknown;
  status?: number;
  raw?: Buffer | string;
  error?: boolean;
  responseEvent?: 'error' | 'aborted' | 'close';
  hang?: boolean;
  encoding?: string;
};
type Recorded = { options: https.RequestOptions; body?: Buffer };

describe('NaverAdsManagementApiService', () => {
  let service: NaverAdsManagementApiService;
  let plans: Plan[];
  let requests: Recorded[];
  const enqueue = (...bodies: unknown[]) =>
    plans.push(...bodies.map((body) => ({ body })));
  const writes = () =>
    requests.filter(({ options }) => options.method !== 'GET');
  const expectWrite = (method: string, path: string, body: unknown) => {
    expect(writes()).toHaveLength(1);
    const write = writes()[0];
    expect(write.options).toMatchObject({ method, path });
    expect(JSON.parse(write.body.toString('utf8'))).toEqual(body);
    const headers = write.options.headers as Record<string, unknown>;
    expect(headers['Content-Type']).toBe('application/json; charset=utf-8');
    expect(headers['Content-Length']).toBe(write.body.length);
  };

  beforeEach(() => {
    service = new NaverAdsManagementApiService();
    plans = [];
    requests = [];
    (https.request as jest.Mock)
      .mockReset()
      .mockImplementation((options, callback) => {
        const plan = plans.shift();
        if (!plan) throw new Error('Missing fixture');
        const record: Recorded = { options };
        requests.push(record);
        const request = new EventEmitter() as any;
        request.destroy = jest.fn();
        request.end = (body?: Buffer) => {
          record.body = body;
          void Promise.resolve().then(() => {
            if (plan.error)
              return request.emit('error', new Error(creds.secretKey));
            if (plan.hang) return;
            const response = new EventEmitter() as any;
            response.statusCode = plan.status ?? 200;
            response.headers = plan.encoding
              ? { 'content-encoding': plan.encoding }
              : {};
            response.destroy = jest.fn();
            callback(response);
            if (plan.responseEvent)
              return response.emit(
                plan.responseEvent,
                new Error(creds.secretKey),
              );
            response.emit(
              'data',
              Buffer.from(plan.raw ?? JSON.stringify(plan.body)),
            );
            response.emit('end');
            response.emit('close');
          });
        };
        return request;
      });
  });

  afterEach(() => {
    jest.useRealTimers();
    for (const { options } of requests) {
      expect(options).toMatchObject({
        protocol: 'https:',
        hostname: 'api.searchad.naver.com',
        port: 443,
        rejectUnauthorized: true,
      });
      expect(['GET', 'POST', 'PUT']).toContain(options.method);
      const path = (options.path as string).split('?')[0];
      const headers = options.headers as Record<string, string>;
      expect(headers['X-Signature']).toBe(
        createHmac('sha256', creds.secretKey)
          .update(`${headers['X-Timestamp']}.${options.method}.${path}`, 'utf8')
          .digest('base64'),
      );
      expect(headers['X-API-KEY']).toBe(creds.apiKey);
      expect(headers['X-Customer']).toBe(creds.customerId);
      expect(headers['Accept-Encoding']).toBe('identity');
      expect(options.path).not.toContain(creds.secretKey);
      expect(options.path).not.toContain(creds.apiKey);
    }
  });

  it('creates a paused WEB_SITE campaign and reads it back with a UTF-8 signed POST', async () => {
    const name = '\uac80\uc0c9 Campaign';
    enqueue(campaign({ name }), campaign({ name }));
    const result = await service.execute(creds, 'create_campaign', {
      ...campaignPayload,
      name,
    });
    expect(result).toEqual({
      campaign: {
        id: 'cmp-1',
        name,
        campaignType: 'WEB_SITE',
        status: 'PAUSED',
        userLock: true,
        dailyBudget: '1000',
      },
    });
    expectWrite('POST', '/ncc/campaigns', {
      customerId: 12345,
      campaignTp: 'WEB_SITE',
      name,
      dailyBudget: 1000,
      useDailyBudget: true,
      userLock: true,
    });
    expect(requests.map((r) => r.options.path)).toEqual([
      '/ncc/campaigns',
      '/ncc/campaigns/cmp-1',
    ]);
    expect(writes()[0].body.length).toBeGreaterThan(
      writes()[0].body.toString('utf8').length,
    );
  });

  it('changes only campaign budget with fields=budget and rechecks the target', async () => {
    enqueue(
      campaign(),
      campaign({ dailyBudget: 2000 }),
      campaign({ dailyBudget: 2000 }),
    );
    expect(
      (await service.execute(creds, 'budget_campaign', budgetPayload)).campaign
        .dailyBudget,
    ).toBe('2000');
    expectWrite('PUT', '/ncc/campaigns/cmp-1?fields=budget', {
      nccCampaignId: 'cmp-1',
      deliveryMethod: 'STANDARD',
      dailyBudget: 2000,
      useDailyBudget: true,
      userLock: true,
    });
    expect(requests.map((r) => r.options.method)).toEqual([
      'GET',
      'PUT',
      'GET',
    ]);
  });

  it('validates both account SITE channels and creates one paused WEB_SITE adgroup', async () => {
    enqueue(
      campaign(),
      [channel(), channel('chan-mobile')],
      group(),
      campaign(),
      group(),
    );
    expect(
      (await service.execute(creds, 'create_adgroup', groupPayload)).adgroup.id,
    ).toBe('grp-1');
    expectWrite('POST', '/ncc/adgroups', {
      customerId: 12345,
      nccCampaignId: 'cmp-1',
      adgroupType: 'WEB_SITE',
      name: 'Adgroup',
      pcChannelId: 'chan-pc',
      mobileChannelId: 'chan-mobile',
      bidAmt: 100,
      userLock: true,
    });
    expect(requests[1].options.path).toBe('/ncc/channels?channelTp=SITE');
    expect(requests.slice(-2).map((r) => r.options.path)).toEqual([
      '/ncc/campaigns/cmp-1',
      '/ncc/adgroups/grp-1',
    ]);
  });

  it('changes only adgroup bid with fields=bidAmt and reads both paused levels again', async () => {
    enqueue(
      campaign(),
      group(),
      group({ bidAmt: 200 }),
      campaign(),
      group({ bidAmt: 200 }),
    );
    expect(
      (await service.execute(creds, 'bid_adgroup', groupBidPayload)).adgroup
        .bidAmt,
    ).toBe('200');
    expectWrite('PUT', '/ncc/adgroups/grp-1?fields=bidAmt', {
      nccAdgroupId: 'grp-1',
      useCntsNetworkBidAmt: true,
      contentsNetworkBidAmt: 350,
      bidAmt: 200,
      userLock: true,
    });
  });

  it.each(['STANDARD', 'ACCELERATED'])(
    'preserves campaign delivery method %s in the scoped budget write and read-back',
    async (deliveryMethod) => {
      enqueue(
        campaign({ deliveryMethod }),
        campaign({ dailyBudget: 2000, deliveryMethod }),
        campaign({ dailyBudget: 2000, deliveryMethod }),
      );
      const result = await service.execute(
        creds,
        'budget_campaign',
        budgetPayload,
      );
      expectWrite('PUT', '/ncc/campaigns/cmp-1?fields=budget', {
        nccCampaignId: 'cmp-1',
        deliveryMethod,
        dailyBudget: 2000,
        useDailyBudget: true,
        userLock: true,
      });
      expect(result.campaign).not.toHaveProperty('deliveryMethod');
      expect(requests).toHaveLength(3);
    },
  );

  it.each([true, false])(
    'preserves content-network bid settings (enabled=%s) without exposing private metadata',
    async (useCntsNetworkBidAmt) => {
      const settings = { useCntsNetworkBidAmt, contentsNetworkBidAmt: '730' };
      enqueue(
        campaign(),
        group(settings),
        group({ ...settings, bidAmt: 200 }),
        campaign(),
        group({ ...settings, bidAmt: 200 }),
      );
      const result = await service.execute(
        creds,
        'bid_adgroup',
        groupBidPayload,
      );
      expectWrite('PUT', '/ncc/adgroups/grp-1?fields=bidAmt', {
        nccAdgroupId: 'grp-1',
        bidAmt: 200,
        userLock: true,
        useCntsNetworkBidAmt,
        contentsNetworkBidAmt: 730,
      });
      expect(result.adgroup).not.toHaveProperty('useCntsNetworkBidAmt');
      expect(result.adgroup).not.toHaveProperty('contentsNetworkBidAmt');
      expect(requests).toHaveLength(5);
    },
  );

  it.each([undefined, null, 'UNRECOGNIZED', 0])(
    'rejects unknown delivery method %p before any budget write',
    async (deliveryMethod) => {
      enqueue(campaign({ deliveryMethod }));
      await expect(
        service.execute(creds, 'budget_campaign', budgetPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_RESPONSE',
        definite: true,
      });
      expect(writes()).toHaveLength(0);
    },
  );

  it.each([
    { useCntsNetworkBidAmt: undefined },
    { useCntsNetworkBidAmt: null },
    { useCntsNetworkBidAmt: 'false' },
    { contentsNetworkBidAmt: undefined },
    { contentsNetworkBidAmt: null },
    { contentsNetworkBidAmt: 'not-integer' },
    { contentsNetworkBidAmt: 9007199254740992 },
    { contentsNetworkBidAmt: '9007199254740993' },
    { contentsNetworkBidAmt: 69 },
    { contentsNetworkBidAmt: 100001 },
  ])(
    'rejects incomplete or unsafe content-network snapshot before the group bid write: %p',
    async (settings) => {
      enqueue(campaign(), group(settings));
      await expect(
        service.execute(creds, 'bid_adgroup', groupBidPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_RESPONSE',
        definite: true,
      });
      expect(writes()).toHaveLength(0);
    },
  );

  it.each(['write', 'readback'])(
    'classifies changed campaign delivery method in %s as unknown',
    async (phase) => {
      enqueue(campaign());
      if (phase === 'readback') enqueue(campaign({ dailyBudget: 2000 }));
      enqueue(campaign({ dailyBudget: 2000, deliveryMethod: 'ACCELERATED' }));
      await expect(
        service.execute(creds, 'budget_campaign', budgetPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: false,
      });
      expect(writes()).toHaveLength(1);
      expect(requests).toHaveLength(phase === 'write' ? 2 : 3);
    },
  );

  it.each([
    { phase: 'write', settings: { useCntsNetworkBidAmt: false } },
    { phase: 'readback', settings: { useCntsNetworkBidAmt: false } },
    { phase: 'write', settings: { contentsNetworkBidAmt: 70 } },
    { phase: 'readback', settings: { contentsNetworkBidAmt: 70 } },
    { phase: 'write', settings: { contentsNetworkBidAmt: undefined } },
    { phase: 'readback', settings: { contentsNetworkBidAmt: undefined } },
  ])(
    'classifies changed/missing content-network settings after a write as unknown: %p',
    async ({ phase, settings }) => {
      enqueue(campaign(), group());
      if (phase === 'readback') enqueue(group({ bidAmt: 200 }), campaign());
      enqueue(group({ bidAmt: 200, ...settings }));
      await expect(
        service.execute(creds, 'bid_adgroup', groupBidPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: false,
      });
      expect(writes()).toHaveLength(1);
      expect(requests).toHaveLength(phase === 'write' ? 3 : 5);
    },
  );

  it('creates a single paused keyword with an explicit independent bid', async () => {
    enqueue(campaign(), group(), [keyword()], campaign(), group(), keyword());
    expect(
      (await service.execute(creds, 'create_keyword', keywordPayload)).keyword
        .id,
    ).toBe('kw-1');
    expectWrite('POST', '/ncc/keywords?nccAdgroupId=grp-1', [
      {
        keyword: 'Keyword',
        bidAmt: 100,
        useGroupBidAmt: false,
        userLock: true,
      },
    ]);
    expect(requests.slice(-3).map((r) => r.options.path)).toEqual([
      '/ncc/campaigns/cmp-1',
      '/ncc/adgroups/grp-1',
      '/ncc/keywords/kw-1',
    ]);
  });

  it('updates keyword bid at the collection path with exactly one array item', async () => {
    enqueue(
      campaign(),
      group(),
      keyword({ useGroupBidAmt: true }),
      [keyword({ bidAmt: 200 })],
      campaign(),
      group(),
      keyword({ bidAmt: 200 }),
    );
    expect(
      (await service.execute(creds, 'bid_keyword', keywordBidPayload)).keyword
        .bidAmt,
    ).toBe('200');
    expectWrite('PUT', '/ncc/keywords?fields=bidAmt', [
      {
        nccKeywordId: 'kw-1',
        nccAdgroupId: 'grp-1',
        bidAmt: 200,
        useGroupBidAmt: false,
        userLock: true,
      },
    ]);
    expect(requests.filter((r) => r.options.method === 'PUT')).toHaveLength(1);
  });

  it.each([
    'rename_campaign',
    'rename_adgroup',
    'resume_campaign',
    'delete_keyword',
    'pay',
    'create_ad',
    'toString',
  ])(
    'rejects unsupported action %s without making any request',
    async (action) => {
      await expect(service.execute(creds, action, {})).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_INPUT',
        definite: true,
      });
      expect(https.request).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...campaignPayload, userLock: false },
    { ...campaignPayload, nested: { userLock: false } },
    { ...campaignPayload, campaignTp: 'SHOPPING' },
    { name: 'Campaign' },
    { ...campaignPayload, name: '' },
    { ...campaignPayload, name: 'bad\nname' },
    { ...campaignPayload, name: 'x'.repeat(501) },
  ])(
    'rejects injected, missing, or malformed payload fields: %p',
    async (payload) => {
      await expect(
        service.execute(creds, 'create_campaign', payload),
      ).rejects.toMatchObject({
        definite: true,
        code: 'NAVER_ADS_INVALID_INPUT',
      });
      expect(https.request).not.toHaveBeenCalled();
    },
  );

  it.each([
    '69',
    '1000000001',
    '9007199254740993',
    '1e3',
    '70.0',
    '-70',
    '070',
    ' 70',
    '0',
    70,
    null,
  ])(
    'rejects unsafe or noncanonical campaign budget %p before any request',
    async (dailyBudget) => {
      await expect(
        service.execute(creds, 'create_campaign', {
          ...campaignPayload,
          dailyBudget,
        }),
      ).rejects.toMatchObject({ definite: true });
      expect(https.request).not.toHaveBeenCalled();
    },
  );

  it.each(['69', '71', '100001', '9007199254740993', '100.5', 100])(
    'rejects invalid bid %p',
    async (bidAmt) => {
      await expect(
        service.execute(creds, 'bid_adgroup', { ...groupBidPayload, bidAmt }),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_INPUT',
        definite: true,
      });
      expect(https.request).not.toHaveBeenCalled();
    },
  );

  it.each(['70', '1000000000'])(
    'accepts the campaign budget boundary %s safely as a JSON number',
    async (dailyBudget) => {
      enqueue(campaign({ dailyBudget }), campaign({ dailyBudget }));
      expect(
        (
          await service.execute(creds, 'create_campaign', {
            ...campaignPayload,
            dailyBudget,
          })
        ).campaign.dailyBudget,
      ).toBe(dailyBudget);
      expect(JSON.parse(writes()[0].body.toString()).dailyBudget).toBe(
        Number(dailyBudget),
      );
    },
  );

  it.each(['70', '100000'])('accepts the bid boundary %s', async (bidAmt) => {
    enqueue(
      campaign(),
      group(),
      [keyword({ bidAmt })],
      campaign(),
      group(),
      keyword({ bidAmt }),
    );
    expect(
      (
        await service.execute(creds, 'create_keyword', {
          ...keywordPayload,
          bidAmt,
        })
      ).keyword.bidAmt,
    ).toBe(bidAmt);
  });

  it.each([
    { campaignId: '../cmp-1' },
    { adgroupId: 'grp-1?fields=userLock' },
    { keywordId: 'https://other.test' },
  ])('rejects unsafe target paths: %p', async (changes) => {
    await expect(
      service.execute(creds, 'bid_keyword', {
        ...keywordBidPayload,
        ...changes,
      }),
    ).rejects.toMatchObject({ definite: true });
    expect(https.request).not.toHaveBeenCalled();
  });

  it.each([
    [campaign({ userLock: false }), group(), keyword()],
    [campaign(), group({ userLock: false }), keyword()],
    [campaign(), group(), keyword({ userLock: false })],
    [campaign(), group(), keyword({ status: 'DELETED' })],
  ])(
    'requires explicit paused state on target and every parent',
    async (c, g, k) => {
      enqueue(c, g, k);
      await expect(
        service.execute(creds, 'bid_keyword', keywordBidPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_PAUSED_REQUIRED',
        definite: true,
      });
      expect(writes()).toHaveLength(0);
    },
  );

  it.each([
    [campaign({ campaignTp: 'SHOPPING' }), group(), keyword()],
    [campaign(), group({ adgroupType: 'SHOPPING' }), keyword()],
  ])('does not mutate other campaign or adgroup types', async (c, g, k) => {
    enqueue(c, g, k);
    await expect(
      service.execute(creds, 'bid_keyword', keywordBidPayload),
    ).rejects.toMatchObject({
      code: 'NAVER_ADS_UNSUPPORTED_TYPE',
      definite: true,
    });
    expect(writes()).toHaveLength(0);
  });

  it('rejects shared-budget-backed campaign budget changes before writing', async () => {
    enqueue(campaign({ sharedBudgetId: 'shared-1' }));
    await expect(
      service.execute(creds, 'budget_campaign', budgetPayload),
    ).rejects.toMatchObject({
      code: 'NAVER_ADS_UNSUPPORTED_TYPE',
      definite: true,
    });
    expect(writes()).toHaveLength(0);
  });

  it.each([undefined, null, 'true', 1])(
    'never infers userLock from status when lock is %p',
    async (userLock) => {
      enqueue(campaign({ status: 'PAUSED', userLock }));
      await expect(
        service.execute(creds, 'budget_campaign', budgetPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_RESPONSE',
        definite: true,
      });
      expect(writes()).toHaveLength(0);
    },
  );

  it.each([
    [campaign({ customerId: 999 })],
    [campaign(), group({ customerId: 999 })],
    [campaign(), group(), keyword({ customerId: 999 })],
    [campaign({ customerId: undefined })],
    [campaign(), group({ nccCampaignId: 'cmp-other' })],
    [campaign(), group(), keyword({ nccCampaignId: 'cmp-other' })],
    [campaign(), group(), keyword({ nccAdgroupId: 'grp-other' })],
    [campaign(), group(), keyword({ nccKeywordId: 'kw-other' })],
  ])(
    'fails closed on preflight customer, identity, or parent mismatch',
    async (...bodies) => {
      enqueue(...bodies);
      await expect(
        service.execute(creds, 'bid_keyword', keywordBidPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_RESPONSE',
        definite: true,
      });
      expect(writes()).toHaveLength(0);
    },
  );

  it.each(
    [[], [channel()], [channel('chan-mobile')]].map((channels) => ({
      channels,
    })),
  )(
    'requires both supplied channel IDs in the SITE account list',
    async ({ channels }) => {
      enqueue(campaign(), channels);
      await expect(
        service.execute(creds, 'create_adgroup', groupPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_CHANNEL_REQUIRED',
        definite: true,
      });
      expect(writes()).toHaveLength(0);
    },
  );

  it.each(
    [
      [channel(), channel('chan-mobile', { customerId: 999 })],
      [channel(), channel('chan-mobile', { channelTp: 'MALL' })],
      [channel(), channel()],
    ].map((channels) => ({ channels })),
  )(
    'rejects foreign, wrong-type, or duplicate channels before writing',
    async ({ channels }) => {
      enqueue(campaign(), channels);
      await expect(
        service.execute(creds, 'create_adgroup', groupPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_RESPONSE',
        definite: true,
      });
      expect(writes()).toHaveLength(0);
    },
  );

  it.each([400, 401, 403, 404, 429, 500, 503])(
    'marks preflight HTTP %s definite because no write occurred',
    async (status) => {
      plans.push({ status, body: { message: creds.secretKey } });
      await expect(
        service.execute(creds, 'budget_campaign', budgetPayload),
      ).rejects.toMatchObject({ definite: true });
      expect(writes()).toHaveLength(0);
      expect(requests).toHaveLength(1);
    },
  );

  it('marks a preflight network failure definite without retrying', async () => {
    plans.push({ error: true });
    await expect(
      service.execute(creds, 'bid_keyword', keywordBidPayload),
    ).rejects.toMatchObject({ code: 'NAVER_ADS_UNAVAILABLE', definite: true });
    expect(requests).toHaveLength(1);
    expect(writes()).toHaveLength(0);
  });

  it.each([400, 401, 403, 404])(
    'treats explicit mutation HTTP %s as a definite rejection',
    async (status) => {
      plans.push({ status, body: { message: creds.secretKey } });
      await expect(
        service.execute(creds, 'create_campaign', campaignPayload),
      ).rejects.toMatchObject({ code: 'NAVER_ADS_REJECTED', definite: true });
      expect(writes()).toHaveLength(1);
      expect(requests).toHaveLength(1);
    },
  );

  it.each([301, 302, 307, 308, 409, 429, 500, 503])(
    'does not retry or follow redirects after ambiguous mutation HTTP %s',
    async (status) => {
      plans.push({ status, body: { message: creds.secretKey } });
      await expect(
        service.execute(creds, 'create_campaign', campaignPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: false,
      });
      expect(requests).toHaveLength(1);
    },
  );

  it.each([
    { error: true },
    { raw: '{not json' },
    { body: {} },
    { responseEvent: 'error' },
    { responseEvent: 'aborted' },
    { responseEvent: 'close' },
  ] as Plan[])(
    'classifies write transport/invalid-success failure as unknown: %p',
    async (plan) => {
      plans.push(plan);
      await expect(
        service.execute(creds, 'create_campaign', campaignPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: false,
      });
      expect(requests).toHaveLength(1);
    },
  );

  it.each([
    campaign({ userLock: false }),
    campaign({ dailyBudget: 999 }),
    campaign({ name: 'Unexpected' }),
    campaign({ campaignTp: 'SHOPPING' }),
    campaign({ customerId: 999 }),
    campaign({ useDailyBudget: false }),
  ])(
    'requires requested data, ownership, type and lock in the write response',
    async (response) => {
      enqueue(response);
      await expect(
        service.execute(creds, 'create_campaign', campaignPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: false,
      });
      expect(writes()).toHaveLength(1);
    },
  );

  it('requires update response identity to match the requested target', async () => {
    enqueue(
      campaign(),
      campaign({ nccCampaignId: 'cmp-other', dailyBudget: 2000 }),
    );
    await expect(
      service.execute(creds, 'budget_campaign', budgetPayload),
    ).rejects.toMatchObject({
      code: 'NAVER_ADS_OPERATION_UNKNOWN',
      definite: false,
    });
    expect(requests).toHaveLength(2);
  });

  it.each([
    [],
    [keyword(), keyword()],
    keyword(),
    [keyword({ resultStatus: { code: 1100, message: creds.secretKey } })],
    [keyword({ nccCampaignId: 'cmp-other' })],
    [keyword({ nccAdgroupId: 'grp-other' })],
    [keyword({ useGroupBidAmt: true })],
  ])(
    'treats partial, malformed or inconsistent keyword creation as unknown',
    async (response) => {
      enqueue(campaign(), group(), response);
      await expect(
        service.execute(creds, 'create_keyword', keywordPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: false,
      });
      expect(writes()).toHaveLength(1);
      expect(requests).toHaveLength(3);
    },
  );

  it.each([400, 401, 403, 404, 429, 500])(
    'treats postwrite read-back HTTP %s as unknown, never definite',
    async (status) => {
      enqueue(campaign());
      plans.push({ status, body: { message: creds.secretKey } });
      await expect(
        service.execute(creds, 'create_campaign', campaignPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: false,
      });
      expect(writes()).toHaveLength(1);
      expect(requests).toHaveLength(2);
    },
  );

  it.each([
    campaign({ userLock: false }),
    campaign({ dailyBudget: 999 }),
    campaign({ nccCampaignId: 'cmp-other' }),
    campaign({ customerId: 999 }),
    campaign({ campaignTp: 'SHOPPING' }),
    campaign({ sharedBudgetId: 'shared-1' }),
  ])(
    'treats inconsistent fresh campaign read-back as unknown',
    async (readback) => {
      enqueue(campaign(), readback);
      await expect(
        service.execute(creds, 'create_campaign', campaignPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: false,
      });
      expect(writes()).toHaveLength(1);
    },
  );

  it.each([
    [campaign({ userLock: false }), group(), keyword({ bidAmt: 200 })],
    [campaign(), group({ userLock: false }), keyword({ bidAmt: 200 })],
    [campaign(), group(), keyword({ userLock: false, bidAmt: 200 })],
    [campaign(), group(), keyword({ nccCampaignId: 'cmp-other', bidAmt: 200 })],
    [campaign(), group(), keyword({ nccAdgroupId: 'grp-other', bidAmt: 200 })],
    [campaign(), group(), keyword({ useGroupBidAmt: true, bidAmt: 200 })],
    [campaign(), group(), keyword({ bidAmt: 100 })],
  ])(
    'rechecks keyword data and both paused parents after the only write',
    async (c, g, k) => {
      enqueue(
        campaign(),
        group(),
        keyword(),
        [keyword({ bidAmt: 200 })],
        c,
        g,
        k,
      );
      await expect(
        service.execute(creds, 'bid_keyword', keywordBidPayload),
      ).rejects.toMatchObject({
        code: 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: false,
      });
      expect(writes()).toHaveLength(1);
      expect(requests.slice(-3).map((r) => r.options.method)).toEqual([
        'GET',
        'GET',
        'GET',
      ]);
    },
  );

  it('sanitizes error message, serialization, and stack without leaking provider messages', async () => {
    plans.push({
      status: 403,
      body: { message: `${creds.apiKey} ${creds.secretKey}` },
    });
    try {
      await service.execute(creds, 'create_campaign', campaignPayload);
      throw new Error('Expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(NaverManagementApiError);
      const serialized = `${JSON.stringify(error)} ${error.message} ${
        error.stack
      }`;
      expect(serialized).not.toContain(creds.secretKey);
      expect(serialized).not.toContain(creds.apiKey);
      expect(error.code).toMatch(/^NAVER_ADS_/);
    }
  });

  it('displays all campaign types without inferring paused state or exposing raw fields', async () => {
    enqueue([
      campaign({
        campaignTp: 'SHOPPING',
        userLock: false,
        useDailyBudget: false,
        secret: creds.secretKey,
      }),
    ]);
    expect(await service.campaigns(creds)).toEqual([
      {
        id: 'cmp-1',
        name: 'Campaign',
        status: 'PAUSED',
        campaignType: 'SHOPPING',
        userLock: false,
        dailyBudget: null,
      },
    ]);
    expect(requests[0].options.path).toBe(
      '/ncc/campaigns?recordSize=100&selector=NEXT',
    );
    expect(writes()).toHaveLength(0);
  });

  it('pages campaigns using a path-only signed cursor with no type filter', async () => {
    enqueue(
      Array.from({ length: 100 }, (_, i) =>
        campaign({ nccCampaignId: `cmp-${i}` }),
      ),
      [],
    );
    expect(await service.campaigns(creds)).toHaveLength(100);
    expect(requests[1].options.path).toBe(
      '/ncc/campaigns?recordSize=100&selector=NEXT&baseSearchId=cmp-99',
    );
  });

  it('accepts exactly 1000 rows only after an empty terminating page', async () => {
    for (let page = 0; page < 10; page++)
      enqueue(
        Array.from({ length: 100 }, (_, i) =>
          campaign({ nccCampaignId: `cmp-${page * 100 + i}` }),
        ),
      );
    enqueue([]);
    expect(await service.campaigns(creds)).toHaveLength(1000);
    expect(requests).toHaveLength(11);
  });

  it('fails closed beyond 1000 rows', async () => {
    for (let page = 0; page < 10; page++)
      enqueue(
        Array.from({ length: 100 }, (_, i) =>
          campaign({ nccCampaignId: `cmp-${page * 100 + i}` }),
        ),
      );
    enqueue([campaign({ nccCampaignId: 'cmp-1000' })]);
    await expect(service.campaigns(creds)).rejects.toMatchObject({
      code: 'NAVER_ADS_INVALID_RESPONSE',
      definite: false,
    });
    expect(requests).toHaveLength(11);
  });

  it.each(['same-page', 'cursor-loop', 'oversized-page'])(
    'rejects pagination anomaly %s',
    async (anomaly) => {
      const page = Array.from({ length: 100 }, (_, i) =>
        campaign({ nccCampaignId: `cmp-${i}` }),
      );
      if (anomaly === 'same-page') enqueue([campaign(), campaign()]);
      if (anomaly === 'cursor-loop') enqueue(page, page);
      if (anomaly === 'oversized-page')
        enqueue([...page, campaign({ nccCampaignId: 'cmp-100' })]);
      await expect(service.campaigns(creds)).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_RESPONSE',
      });
      expect(requests.length).toBeLessThanOrEqual(2);
    },
  );

  it('pages adgroups with a verified parent and requested campaign filter', async () => {
    enqueue(
      campaign(),
      Array.from({ length: 100 }, (_, i) =>
        group({ nccAdgroupId: `grp-${i}` }),
      ),
      [],
    );
    expect(await service.adgroups(creds, 'cmp-1')).toHaveLength(100);
    expect(requests[2].options.path).toBe(
      '/ncc/adgroups?nccCampaignId=cmp-1&recordSize=100&selector=NEXT&baseSearchId=grp-99',
    );
  });

  it('pages keywords with verified campaign/adgroup parents', async () => {
    enqueue(
      group(),
      campaign(),
      Array.from({ length: 100 }, (_, i) =>
        keyword({ nccKeywordId: `kw-${i}` }),
      ),
      [],
    );
    expect(await service.keywords(creds, 'grp-1')).toHaveLength(100);
    expect(requests[3].options.path).toBe(
      '/ncc/keywords?nccAdgroupId=grp-1&recordSize=100&selector=NEXT&baseSearchId=kw-99',
    );
  });

  it('rejects an adgroup listing with a foreign parent', async () => {
    enqueue(campaign(), [group({ nccCampaignId: 'cmp-other' })]);
    await expect(service.adgroups(creds, 'cmp-1')).rejects.toMatchObject({
      code: 'NAVER_ADS_INVALID_RESPONSE',
    });
  });

  it.each([
    { nccCampaignId: 'cmp-other' },
    { nccAdgroupId: 'grp-other' },
    { customerId: 999 },
  ])(
    'rejects keyword listing ownership/parent mismatch %p',
    async (changes) => {
      enqueue(group(), campaign(), [keyword(changes)]);
      await expect(service.keywords(creds, 'grp-1')).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_RESPONSE',
      });
    },
  );

  it('validates individual keyword parents and returns only normalized fields', async () => {
    enqueue(keyword(), group(), campaign());
    expect(await service.keyword(creds, 'kw-1')).toEqual({
      id: 'kw-1',
      campaignId: 'cmp-1',
      adgroupId: 'grp-1',
      keyword: 'Keyword',
      status: 'PAUSED',
      userLock: true,
      bidAmt: '100',
      useGroupBidAmt: false,
    });
  });

  it('rejects a single keyword whose campaign differs from its adgroup parent', async () => {
    enqueue(keyword({ nccCampaignId: 'cmp-other' }), group(), campaign());
    await expect(service.keyword(creds, 'kw-1')).rejects.toMatchObject({
      code: 'NAVER_ADS_INVALID_RESPONSE',
    });
  });

  it.each([
    campaign({ customerId: undefined }),
    campaign({ customerId: 999 }),
    campaign({ dailyBudget: 9007199254740992 }),
    campaign({ nccCampaignId: 'cmp-other' }),
  ])(
    'rejects incomplete or mismatched single campaign response',
    async (body) => {
      enqueue(body);
      await expect(service.campaign(creds, 'cmp-1')).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_RESPONSE',
        definite: false,
      });
    },
  );

  it('parses SITE businessInfo JSON and safely falls back from channelKey to site URL', async () => {
    enqueue([
      channel(),
      channel('chan-mobile', { channelKey: 'javascript:bad' }),
    ]);
    expect(await service.channels(creds)).toEqual([
      {
        id: 'chan-pc',
        name: 'Website',
        type: 'SITE',
        url: 'https://example.test/',
        status: 'ELIGIBLE',
      },
      {
        id: 'chan-mobile',
        name: 'Website',
        type: 'SITE',
        url: 'https://fallback.test/',
        status: 'ELIGIBLE',
      },
    ]);
  });

  it.each([
    'javascript:alert(1)',
    'https://user:password@example.test',
    'https://example.test/\n',
    'not a URL',
  ])('never exposes unsafe URL %p', async (url) => {
    enqueue([
      channel('chan-pc', {
        channelKey: url,
        businessInfo: JSON.stringify({ site: url }),
      }),
    ]);
    expect((await service.channels(creds))[0].url).toBeNull();
  });

  it.each(['{not JSON', '[]', 'null', '"text"'])(
    'rejects malformed SITE businessInfo %s',
    async (businessInfo) => {
      enqueue([channel('chan-pc', { businessInfo })]);
      await expect(service.channels(creds)).rejects.toMatchObject({
        code: 'NAVER_ADS_INVALID_RESPONSE',
      });
    },
  );

  it('accepts an empty existing SITE channel list without any write', async () => {
    enqueue([]);
    expect(await service.channels(creds)).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(writes()).toHaveLength(0);
  });

  it.each([400, 401, 403, 404, 429, 500])(
    'classifies discovery HTTP %s without forwarding raw provider messages',
    async (status) => {
      plans.push({ status, body: { message: creds.secretKey } });
      await expect(service.campaigns(creds)).rejects.toMatchObject({
        definite: [400, 401, 403, 404].includes(status),
      });
      expect(requests).toHaveLength(1);
    },
  );

  it('enforces a 2 MiB response limit', async () => {
    plans.push({ raw: Buffer.alloc(2 * 1024 * 1024 + 1, ' ') });
    await expect(service.campaigns(creds)).rejects.toMatchObject({
      code: 'NAVER_ADS_INVALID_RESPONSE',
      definite: false,
    });
    expect(requests).toHaveLength(1);
  });

  it('rejects compressed success data instead of decompressing unbounded payloads', async () => {
    plans.push({ body: [], encoding: 'gzip' });
    await expect(service.campaigns(creds)).rejects.toMatchObject({
      code: 'NAVER_ADS_INVALID_RESPONSE',
    });
  });

  it.each(['preflight', 'write', 'readback'])(
    'enforces a 15 second absolute timeout during %s with correct certainty',
    async (phase) => {
      jest.useFakeTimers();
      if (phase === 'readback') enqueue(campaign());
      plans.push({ hang: true });
      const promise =
        phase === 'preflight'
          ? service.execute(creds, 'budget_campaign', budgetPayload)
          : service.execute(creds, 'create_campaign', campaignPayload);
      const rejected = expect(promise).rejects.toMatchObject({
        code:
          phase === 'preflight'
            ? 'NAVER_ADS_UNAVAILABLE'
            : 'NAVER_ADS_OPERATION_UNKNOWN',
        definite: phase === 'preflight',
      });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      jest.advanceTimersByTime(14_999);
      expect(jest.getTimerCount()).toBe(1);
      jest.advanceTimersByTime(1);
      await rejected;
      expect(jest.getTimerCount()).toBe(0);
      expect(writes()).toHaveLength(phase === 'preflight' ? 0 : 1);
    },
  );

  it('rejects invalid credentials before any network request', async () => {
    await expect(
      service.execute(
        { ...creds, customerId: 'invalid' },
        'create_campaign',
        campaignPayload,
      ),
    ).rejects.toMatchObject({
      code: 'NAVER_ADS_INVALID_INPUT',
      definite: true,
    });
    expect(https.request).not.toHaveBeenCalled();
  });
});
