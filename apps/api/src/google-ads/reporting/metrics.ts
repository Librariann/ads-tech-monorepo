import {
  GoogleAdsAccountReport,
  GoogleAdsCurrencySummary,
  GoogleAdsMetrics,
  GoogleAdsReportRow,
} from './report.type';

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
