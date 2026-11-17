import { BadRequestException } from '@nestjs/common';
import {
  addGoogleAdsMetrics,
  googleAdsMetrics,
  googleAdsReportPeriod,
  reportInteger,
  summarizeGoogleAdsAccounts,
} from './google-ads-report-metrics';
import { GoogleAdsAccountReport } from './types/google-ads-report.type';

describe('Google Ads report metrics', () => {
  const first = () =>
    googleAdsMetrics({
      impressions: '100',
      clicks: '10',
      costMicros: '10000000',
      conversions: 2.5,
      conversionsValue: 30,
    });
  const second = () =>
    googleAdsMetrics({
      impressions: '900',
      clicks: '9',
      costMicros: '90000000',
      conversions: 7.5,
      conversionsValue: 170,
    });
  const account = (
    accountId: string,
    currency: string,
    totals = first(),
    status: GoogleAdsAccountReport['status'] = 'ok',
  ): GoogleAdsAccountReport => ({
    accountId,
    currency,
    totals,
    status,
    customerId: '1234567890',
    name: 'Offline advertiser',
    timeZone: 'Asia/Seoul',
    testAccount: true,
    fetchedAt: status === 'ok' ? '2026-11-02T00:00:00.000Z' : null,
    error:
      status === 'ok'
        ? null
        : { code: 'GOOGLE_ADS_REPORT_FAILED', message: 'Unavailable' },
    campaigns: [],
    daily: [{ date: '2026-11-01', ...totals }],
  });

  it('keeps cost micros exact beyond MAX_SAFE_INTEGER through repeated aggregation and JSON', () => {
    const a = googleAdsMetrics({ costMicros: '9007199254740993' });
    const b = googleAdsMetrics({ costMicros: '9007199254740995' });
    const totals = addGoogleAdsMetrics(
      addGoogleAdsMetrics(a, b),
      googleAdsMetrics({ costMicros: '7' }),
    );
    expect(reportInteger(a.costMicros)).toBe(BigInt('9007199254740993'));
    expect(totals.costMicros).toBe('18014398509481995');
    expect(JSON.parse(JSON.stringify(totals)).costMicros).toBe(
      '18014398509481995',
    );
  });

  it('derives CTR, CPC, CPA and ROAS from aggregate numerators and denominators, not means', () => {
    const total = addGoogleAdsMetrics(first(), second());
    expect(total).toMatchObject({
      impressions: 1000,
      clicks: 19,
      costMicros: '100000000',
      conversions: 10,
      conversionValue: 200,
    });
    expect(total.ctr).toBeCloseTo(19 / 1000, 12);
    expect(total.averageCpc).toBeCloseTo(100 / 19, 12);
    expect(total.costPerConversion).toBeCloseTo(10, 12);
    expect(total.roas).toBeCloseTo(2, 12);
    for (const key of [
      'ctr',
      'averageCpc',
      'costPerConversion',
      'roas',
    ] as const) {
      expect(total[key]).not.toBeCloseTo((first()[key] + second()[key]) / 2, 8);
    }
  });

  it('preserves fractional conversions and conversion values', () => {
    const total = addGoogleAdsMetrics(
      googleAdsMetrics({
        conversions: 0.125,
        conversionsValue: 0.25,
        costMicros: '1000000',
      }),
      googleAdsMetrics({
        conversions: 0.375,
        conversionsValue: 1.5,
        costMicros: '2000000',
      }),
    );
    expect(total).toMatchObject({
      conversions: 0.5,
      conversionValue: 1.75,
      costPerConversion: 6,
    });
    expect(total.roas).toBeCloseTo(1.75 / 3, 12);
  });

  it('returns null for every zero denominator, not NaN or Infinity', () => {
    expect(googleAdsMetrics()).toEqual({
      impressions: 0,
      clicks: 0,
      costMicros: '0',
      conversions: 0,
      conversionValue: 0,
      ctr: null,
      averageCpc: null,
      costPerConversion: null,
      roas: null,
    });
    expect(
      googleAdsMetrics({ costMicros: '1000000', conversionsValue: 2 }),
    ).toMatchObject({
      ctr: null,
      averageCpc: null,
      costPerConversion: null,
      roas: 2,
    });
    expect(
      googleAdsMetrics({ impressions: '10', clicks: '1', conversions: 0.5 }),
    ).toMatchObject({
      ctr: 0.1,
      averageCpc: 0,
      costPerConversion: 0,
      roas: null,
    });
  });

  it.each([
    '-1',
    '1.1',
    '1e3',
    'NaN',
    'Infinity',
    '',
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid or already imprecise provider integers %s', (value) => {
    expect(() => reportInteger(value)).toThrow();
  });

  it.each(['impressions', 'clicks'] as const)(
    'rejects unsafe %s counts and count sum overflow',
    (key) => {
      expect(() => googleAdsMetrics({ [key]: '9007199254740992' })).toThrow();
      expect(() =>
        addGoogleAdsMetrics(
          googleAdsMetrics({ [key]: String(Number.MAX_SAFE_INTEGER) }),
          googleAdsMetrics({ [key]: '1' }),
        ),
      ).toThrow();
    },
  );

  it.each([NaN, Infinity, -Infinity])(
    'rejects nonfinite conversion metrics %s',
    (value) => {
      expect(() => googleAdsMetrics({ conversions: value })).toThrow();
      expect(() => googleAdsMetrics({ conversionsValue: value })).toThrow();
    },
  );

  it('separates currencies and excludes failed accounts from totals and daily series', () => {
    const accounts = [
      account('1', 'USD'),
      account('2', 'USD', second()),
      account('3', 'KRW', googleAdsMetrics({ costMicros: '9007199254740993' })),
      account(
        '4',
        'USD',
        googleAdsMetrics({ costMicros: '999999999999999999' }),
        'error',
      ),
      {
        ...account('5', 'EUR'),
        status: 'error' as const,
        totals: null,
        daily: [],
      },
    ];
    const snapshot = JSON.stringify(accounts);
    const summary = summarizeGoogleAdsAccounts(accounts);
    expect(
      summary.map(({ currency, accountIds }) => ({ currency, accountIds })),
    ).toEqual([
      { currency: 'KRW', accountIds: ['3'] },
      { currency: 'USD', accountIds: ['1', '2'] },
    ]);
    expect(summary[0].totals.costMicros).toBe('9007199254740993');
    expect(summary[1].totals).toEqual(addGoogleAdsMetrics(first(), second()));
    expect(summary[1].daily).toEqual([
      { date: '2026-11-01', ...summary[1].totals },
    ]);
    expect(JSON.stringify(accounts)).toBe(snapshot);
  });

  it('does not fabricate a zero currency summary when all accounts failed', () => {
    expect(
      summarizeGoogleAdsAccounts([
        { ...account('1', 'USD'), status: 'error', totals: null, daily: [] },
      ]),
    ).toEqual([]);
    expect(summarizeGoogleAdsAccounts([])).toEqual([]);
  });
});

describe('Google Ads report period', () => {
  it.each([
    ['America/Los_Angeles', '2026-10-03', '2026-11-01'],
    ['Asia/Seoul', '2026-10-04', '2026-11-02'],
  ])(
    'defaults to exactly 30 inclusive account-local days in %s',
    (zone, dateFrom, dateTo) => {
      const period = googleAdsReportPeriod(
        {},
        zone,
        new Date('2026-11-02T00:30:00.000Z'),
      );
      expect(period).toMatchObject({ dateFrom, dateTo });
      expect(period.dates).toHaveLength(30);
      expect(period.dates[0]).toBe(dateFrom);
      expect(period.dates[29]).toBe(dateTo);
      expect(new Set(period.dates).size).toBe(30);
    },
  );

  it('enumerates leap day and DST periods as calendar days', () => {
    expect(
      googleAdsReportPeriod({ dateFrom: '2024-02-28', dateTo: '2024-03-01' })
        .dates,
    ).toEqual(['2024-02-28', '2024-02-29', '2024-03-01']);
    const period = googleAdsReportPeriod(
      { dateFrom: '2026-03-07', dateTo: '2026-03-09' },
      'America/Los_Angeles',
    );
    expect(period.dates).toEqual(['2026-03-07', '2026-03-08', '2026-03-09']);
  });

  it('accepts a single day and the inclusive 92-day limit', () => {
    expect(
      googleAdsReportPeriod({ dateFrom: '2026-01-01', dateTo: '2026-01-01' })
        .dates,
    ).toEqual(['2026-01-01']);
    expect(
      googleAdsReportPeriod({ dateFrom: '2026-01-01', dateTo: '2026-04-02' })
        .dates,
    ).toHaveLength(92);
  });

  it.each([
    { dateFrom: '2026-11-01' },
    { dateTo: '2026-11-01' },
    { dateFrom: '2026-11-02', dateTo: '2026-11-01' },
    { dateFrom: '2026-01-01', dateTo: '2026-04-03' },
    { dateFrom: '2026-02-29', dateTo: '2026-03-01' },
    { dateFrom: '2026-04-31', dateTo: '2026-05-01' },
    { dateFrom: '2026-13-01', dateTo: '2026-13-02' },
    { dateFrom: '2026-1-01', dateTo: '2026-01-02' },
    { dateFrom: 'invalid', dateTo: '2026-11-01' },
    { dateFrom: "2026-11-01' OR 1=1 --", dateTo: '2026-11-02' },
    { dateFrom: '2026-11-01', dateTo: "2026-11-02' OR 1=1 --" },
  ])('rejects unsafe or invalid ranges %j', (query) => {
    expect(() => googleAdsReportPeriod(query)).toThrow(BadRequestException);
  });
});
