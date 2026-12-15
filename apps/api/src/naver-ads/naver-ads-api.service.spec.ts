import { createHmac } from 'crypto';
import { EventEmitter } from 'events';
import * as https from 'https';
import { NaverAdsApiService } from './naver-ads-api.service';

jest.mock('https', () => ({ request: jest.fn() }));
const credentials = {
  customerId: '12345',
  apiKey: 'fixture-license',
  secretKey: 'fixture-secret',
};
const campaign = (id = 'cmp-a', changes = {}) => ({
  nccCampaignId: id,
  customerId: 12345,
  name: id,
  status: 'PAUSED',
  campaignTp: 'WEB_SITE',
  useDailyBudget: true,
  dailyBudget: 1000,
  ...changes,
});

describe('NaverAdsApiService', () => {
  let service: NaverAdsApiService;
  let plans: {
    body?: unknown;
    status?: number;
    raw?: string;
    error?: boolean;
    hang?: boolean;
  }[];
  let requests: https.RequestOptions[];
  beforeEach(() => {
    service = new NaverAdsApiService();
    plans = [];
    requests = [];
    (https.request as jest.Mock)
      .mockReset()
      .mockImplementation((options, callback) => {
        requests.push(options);
        const plan = plans.shift();
        if (!plan) throw new Error('No fixture response');
        const request = new EventEmitter() as any;
        request.destroy = jest.fn();
        request.end = () => {
          void Promise.resolve().then(() => {
            if (plan.error)
              return request.emit('error', new Error(credentials.secretKey));
            if (plan.hang) return;
            const response = new EventEmitter() as any;
            response.statusCode = plan.status ?? 200;
            response.destroy = jest.fn();
            response.resume = jest.fn();
            callback(response);
            response.emit(
              'data',
              Buffer.from(plan.raw ?? JSON.stringify(plan.body)),
            );
            response.emit('end');
          });
        };
        return request;
      });
  });

  it('authenticates an empty account using only fixed-host GET and a path-only HMAC', async () => {
    plans.push({ body: [] });
    expect(await service.campaigns(credentials)).toEqual([]);
    const request = requests[0];
    expect(request).toMatchObject({
      hostname: 'api.searchad.naver.com',
      method: 'GET',
      rejectUnauthorized: true,
    });
    const headers = request.headers as Record<string, string>;
    expect(headers['X-Signature']).toBe(
      createHmac('sha256', credentials.secretKey)
        .update(`${headers['X-Timestamp']}.GET./ncc/campaigns`)
        .digest('base64'),
    );
    expect(headers['X-API-KEY']).toBe(credentials.apiKey);
    expect(headers['X-Customer']).toBe(credentials.customerId);
    expect(request.path).not.toContain(credentials.apiKey);
    expect(request.path).not.toContain(credentials.secretKey);
  });

  it('paginates through campaigns regardless of status or delivery', async () => {
    plans.push(
      { body: Array.from({ length: 100 }, (_, i) => campaign(`cmp-${i}`)) },
      { body: [campaign('last')] },
    );
    const rows = await service.campaigns(credentials);
    expect(rows).toHaveLength(101);
    expect(
      new URL(
        requests[1].path as string,
        'https://example.test',
      ).searchParams.get('baseSearchId'),
    ).toBe('cmp-99');
    expect(rows[0]).toMatchObject({ status: 'PAUSED', dailyBudget: '1000' });
  });

  it.each([
    [campaign(), campaign()],
    [campaign('cmp', { customerId: 999 })],
    [campaign('cmp', { dailyBudget: Number.MAX_SAFE_INTEGER + 1 })],
    [campaign('cmp', { name: undefined })],
  ])(
    'rejects duplicates, account mismatches and unsafe numbers',
    async (...rows) => {
      plans.push({ body: rows });
      await expect(service.campaigns(credentials)).rejects.toMatchObject({
        status: 502,
      });
    },
  );

  it('does not display an unused daily budget as a spending limit', async () => {
    plans.push({
      body: [campaign('cmp', { useDailyBudget: false, dailyBudget: 1000 })],
    });
    expect((await service.campaigns(credentials))[0].dailyBudget).toBeNull();
  });

  it('uses allDays, explicit dates, 50-ID batches and preserves exact integer cost', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `cmp-${i}`);
    plans.push(
      {
        body: {
          data: [
            { id: ids[0], impCnt: 2, clkCnt: 1, salesAmt: '9007199254740993' },
          ],
        },
      },
      { body: { data: [] } },
    );
    const metrics = await service.metrics(
      credentials,
      ids,
      '2026-11-01',
      '2026-11-02',
    );
    expect(requests).toHaveLength(2);
    const query = new URL(requests[0].path as string, 'https://example.test')
      .searchParams;
    expect(query.get('ids')?.split(',')).toHaveLength(50);
    expect(query.get('timeIncrement')).toBe('allDays');
    expect(JSON.parse(query.get('timeRange'))).toEqual({
      since: '2026-11-01',
      until: '2026-11-02',
    });
    expect(metrics.get(ids[0]).cost).toBe('9007199254740993');
    expect(metrics.has(ids[1])).toBe(false);
  });

  it.each([401, 403, 429, 500, 302])(
    'returns sanitized errors for HTTP %i without following redirects',
    async (status) => {
      plans.push({ body: { message: credentials.secretKey }, status });
      try {
        await service.campaigns(credentials);
        throw new Error('Expected failure');
      } catch (error) {
        expect(JSON.stringify(error)).not.toContain(credentials.secretKey);
        expect(error.response.code).toMatch(/^NAVER_ADS_/);
      }
      expect(requests).toHaveLength(1);
    },
  );

  it('sanitizes network errors and malformed or oversized JSON', async () => {
    for (const plan of [
      { error: true },
      { raw: '{invalid' },
      { raw: 'x'.repeat(2 * 1024 * 1024 + 1) },
    ]) {
      plans.push(plan);
      await expect(service.campaigns(credentials)).rejects.toMatchObject({
        response: { code: 'NAVER_ADS_UNAVAILABLE' },
      });
    }
  });

  it('bounds hung responses by an absolute deadline', async () => {
    jest.useFakeTimers();
    try {
      plans.push({ hang: true });
      const request = expect(
        service.campaigns(credentials),
      ).rejects.toMatchObject({ status: 502 });
      jest.advanceTimersByTime(15_000);
      await request;
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects unknown stats IDs, duplicate rows, missing fields, and unsafe numbers', async () => {
    for (const data of [
      [{ id: 'other', impCnt: 0, clkCnt: 0, salesAmt: 0 }],
      Array(2).fill({ id: 'cmp', impCnt: 0, clkCnt: 0, salesAmt: 0 }),
      [{ id: 'cmp', impCnt: 0, clkCnt: 0 }],
      [
        {
          id: 'cmp',
          impCnt: 0,
          clkCnt: 0,
          salesAmt: Number.MAX_SAFE_INTEGER + 1,
        },
      ],
    ]) {
      plans.push({ body: { data } });
      await expect(
        service.metrics(credentials, ['cmp'], '2026-11-01', '2026-11-02'),
      ).rejects.toMatchObject({ status: 502 });
    }
  });
});
