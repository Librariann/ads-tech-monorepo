import { BadRequestException } from '@nestjs/common';
import { reportPeriod } from '../report-period';

describe('Advertising report period', () => {
  it.each([
    ['America/Los_Angeles', '2026-10-03', '2026-11-01'],
    ['Asia/Seoul', '2026-10-04', '2026-11-02'],
  ])(
    'defaults to exactly 30 inclusive account-local days in %s',
    (zone, dateFrom, dateTo) => {
      const period = reportPeriod(
        {},
        { timeZone: zone, now: new Date('2026-11-02T00:30:00.000Z') },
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
      reportPeriod({ dateFrom: '2024-02-28', dateTo: '2024-03-01' }).dates,
    ).toEqual(['2024-02-28', '2024-02-29', '2024-03-01']);
    const period = reportPeriod(
      { dateFrom: '2026-03-07', dateTo: '2026-03-09' },
      { timeZone: 'America/Los_Angeles' },
    );
    expect(period.dates).toEqual(['2026-03-07', '2026-03-08', '2026-03-09']);
  });

  it('accepts a single day and the inclusive 92-day limit', () => {
    expect(
      reportPeriod({ dateFrom: '2026-01-01', dateTo: '2026-01-01' }).dates,
    ).toEqual(['2026-01-01']);
    expect(
      reportPeriod({ dateFrom: '2026-01-01', dateTo: '2026-04-02' }).dates,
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
    expect(() => reportPeriod(query)).toThrow(BadRequestException);
  });
});
