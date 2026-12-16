export type {
  GoogleAdsMetrics,
  GoogleAdsDailyMetrics,
  GoogleAdsCampaignReport,
  GoogleAdsAccountReport,
  GoogleAdsCurrencySummary,
  GoogleAdsReport,
} from '@ads/contracts';

export type GoogleAdsReportRow = {
  customer?: {
    id: string;
    descriptiveName?: string;
    currencyCode?: string;
    timeZone?: string;
    testAccount?: boolean;
    status?: string;
    manager?: boolean;
  };
  campaign?: {
    id: string;
    name?: string;
    status?: string;
    primaryStatus?: string;
    advertisingChannelType?: string;
  };
  campaignBudget?: { amountMicros?: string; period?: string };
  segments?: { date?: string };
  metrics?: {
    impressions?: string | number;
    clicks?: string | number;
    costMicros?: string | number;
    conversions?: number;
    conversionsValue?: number;
  };
};
