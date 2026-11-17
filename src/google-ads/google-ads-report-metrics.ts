import { BadRequestException } from '@nestjs/common';
import { GoogleAdsReportQueryDto } from './dto/google-ads-report-query.dto';
import {
  GoogleAdsAccountReport,
  GoogleAdsCurrencySummary,
  GoogleAdsMetrics,
  GoogleAdsReportRow,
} from './types/google-ads-report.type';

const DAY = 86_400_000;

export function googleAdsReportPeriod(
  query: GoogleAdsReportQueryDto,
  timeZone = 'Asia/Seoul',
  now = new Date(),
) {
  if (Boolean(query.dateFrom) !== Boolean(query.dateTo)) {
    throw new BadRequestException(
      'dateFrom and dateTo must be provided together',
    );
  }
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const dateTo = query.dateTo ?? today;
  const end = validDate(dateTo);
  const dateFrom =
    query.dateFrom ?? new Date(end - 29 * DAY).toISOString().slice(0, 10);
  const start = validDate(dateFrom);
  if (start > end || end - start > 91 * DAY) {
    throw new BadRequestException(
      'Report period must be between 1 and 92 days',
    );
  }
  const dates: string[] = [];
  for (let timestamp = start; timestamp <= end; timestamp += DAY) {
    dates.push(new Date(timestamp).toISOString().slice(0, 10));
  }
  return { dateFrom, dateTo, dates };
}

function validDate(value: string) {
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException('Invalid report date');
  }
  return timestamp;
}

export function reportInteger(value: string | number = '0') {
  const text = String(value);
  if (
    !/^\d+$/.test(text) ||
    (typeof value === 'number' && !Number.isSafeInteger(value))
  ) {
    throw new Error('Invalid Google Ads integer');
  }
  return BigInt(text);
}

function reportNumber(value: string | number = 0) {
  const result = Number(value);
  if (!Number.isFinite(result)) throw new Error('Invalid Google Ads metric');
  return result;
}

export function googleAdsMetrics(
  value: GoogleAdsReportRow['metrics'] = {},
): GoogleAdsMetrics {
  const impressions = Number(reportInteger(value.impressions));
  const clicks = Number(reportInteger(value.clicks));
  if (!Number.isSafeInteger(impressions) || !Number.isSafeInteger(clicks)) {
    throw new Error('Google Ads count exceeds safe integer range');
  }
  const costMicros = reportInteger(value.costMicros).toString();
  const cost = Number(costMicros) / 1_000_000;
  if (!Number.isFinite(cost)) throw new Error('Invalid Google Ads cost');
  const conversions = reportNumber(value.conversions);
  const conversionValue = reportNumber(value.conversionsValue);
  return {
    impressions,
    clicks,
    costMicros,
    conversions,
    conversionValue,
    ctr: impressions > 0 ? clicks / impressions : null,
    averageCpc: clicks > 0 ? cost / clicks : null,
    costPerConversion: conversions > 0 ? cost / conversions : null,
    roas: cost > 0 ? conversionValue / cost : null,
  };
}

export function addGoogleAdsMetrics(
  left: GoogleAdsMetrics,
  right: GoogleAdsMetrics,
) {
  return googleAdsMetrics({
    impressions: (
      reportInteger(left.impressions) + reportInteger(right.impressions)
    ).toString(),
    clicks: (
      reportInteger(left.clicks) + reportInteger(right.clicks)
    ).toString(),
    costMicros: (
      reportInteger(left.costMicros) + reportInteger(right.costMicros)
    ).toString(),
    conversions: left.conversions + right.conversions,
    conversionsValue: left.conversionValue + right.conversionValue,
  });
}

export function summarizeGoogleAdsAccounts(accounts: GoogleAdsAccountReport[]) {
  const summaries = new Map<string, GoogleAdsCurrencySummary>();
  for (const account of accounts) {
    if (account.status !== 'ok' || !account.totals) continue;
    const summary = summaries.get(account.currency) ?? {
      currency: account.currency,
      accountIds: [],
      totals: googleAdsMetrics(),
      daily: account.daily.map(({ date }) => ({ date, ...googleAdsMetrics() })),
    };
    summary.accountIds.push(account.accountId);
    summary.totals = addGoogleAdsMetrics(summary.totals, account.totals);
    const byDate = new Map(account.daily.map((day) => [day.date, day]));
    summary.daily = summary.daily.map((day) => ({
      ...addGoogleAdsMetrics(day, byDate.get(day.date) ?? googleAdsMetrics()),
      date: day.date,
    }));
    summaries.set(account.currency, summary);
  }
  return Array.from(summaries.values()).sort((a, b) =>
    a.currency.localeCompare(b.currency),
  );
}
