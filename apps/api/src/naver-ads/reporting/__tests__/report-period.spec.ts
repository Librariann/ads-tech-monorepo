import { naverReportPeriod } from '../report-period';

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
