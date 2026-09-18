export type GoogleAdsOAuthState = {
  userId: string;
  workspaceId: string;
};

export type GoogleAdsTokenResponse = {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  token_type: string;
};

export type AccessibleGoogleAdsAccount = {
  customerId: string;
  name: string;
  currencyCode: string;
  timeZone: string;
  manager: boolean;
  testAccount: boolean;
  status: string;
  loginCustomerId?: string;
};

export type GoogleAdsSearchResponse = {
  results?: Array<{
    customer?: {
      id: string;
      descriptiveName?: string;
      manager?: boolean;
      currencyCode?: string;
      timeZone?: string;
      status?: string;
      testAccount?: boolean;
    };
    customerClient?: {
      id: string;
      descriptiveName?: string;
      manager?: boolean;
      currencyCode?: string;
      timeZone?: string;
      status?: string;
      testAccount?: boolean;
      level?: string;
    };
  }>;
  nextPageToken?: string;
};
