export type GoogleAdsMetrics = {
  impressions: number;
  clicks: number;
  costMicros: string;
  conversions: number;
  conversionValue: number;
  ctr: number | null;
  averageCpc: number | null;
  costPerConversion: number | null;
  roas: number | null;
};

export type GoogleAdsDailyMetrics = GoogleAdsMetrics & { date: string };

export type GoogleAdsCampaignReport = {
  id: string;
  name: string;
  status: string;
  primaryStatus: string;
  channel: string;
  budgetMicros: string | null;
  budgetPeriod: string | null;
  metrics: GoogleAdsMetrics;
};

export type GoogleAdsAccountReport = {
  accountId: string;
  customerId: string;
  name: string;
  currency: string;
  timeZone: string;
  testAccount: boolean | null;
  status: 'ok' | 'error';
  fetchedAt: string | null;
  error: { code: string; message: string } | null;
  campaigns: GoogleAdsCampaignReport[];
  daily: GoogleAdsDailyMetrics[];
  totals: GoogleAdsMetrics | null;
};

export type GoogleAdsCurrencySummary = {
  currency: string;
  accountIds: string[];
  totals: GoogleAdsMetrics;
  daily: GoogleAdsDailyMetrics[];
};

export type GoogleAdsReport = {
  workspaceId: string;
  dateFrom: string;
  dateTo: string;
  fetchedAt: string;
  status: 'ok' | 'partial' | 'error' | 'no_accounts';
  accounts: GoogleAdsAccountReport[];
  summaries: GoogleAdsCurrencySummary[];
};
