export interface MetaAccount {
  externalAccountId: string;
  name: string;
  currency: string;
  timezone: string;
  accountStatus: number;
}

export interface MetaCampaign {
  id: string;
  name: string;
  status: string;
  effectiveStatus: string;
  objective: string;
  dailyBudget: string | null;
  lifetimeBudget: string | null;
}

export interface MetaInsight {
  campaignId?: string;
  currency?: string;
  impressions: string;
  clicks: string;
  spend: string;
  reach: string | null;
}

export interface MetaTokenExchange {
  accessToken: string;
  expiresAt: Date;
  externalUserId: string;
  scopes: string[];
}
