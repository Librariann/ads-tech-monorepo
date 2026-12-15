import {
  BadGatewayException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdAccount } from '../database/entities/advertising.entity';
import { GoogleAdsCampaignCreation } from '../database/entities/google-ads-campaign-creation.entity';
import { GoogleAdsHttpService } from './google-ads-http.service';
import { GoogleAdsOAuthService } from './google-ads-oauth.service';
import { allowLocalGoogleAdsTestAccounts } from './google-ads-account-policy';
import { normalizeSearchAd } from './google-ads-search-ad-input';

export type CampaignAdTarget = Pick<
  GoogleAdsCampaignCreation,
  'campaignId' | 'adGroupId' | 'adResourceName' | 'keywordResourceNames'
>;
export type AdTextAsset = { text: string; pinnedField?: string | null };

export type TestCampaignContext = {
  account: AdAccount;
  token: string;
  currency: string;
};

@Injectable()
export class GoogleAdsCampaignProviderService {
  constructor(
    private readonly config: ConfigService,
    private readonly http: GoogleAdsHttpService,
    private readonly oauth: GoogleAdsOAuthService,
  ) {}

  assertEnabled() {
    if (!allowLocalGoogleAdsTestAccounts())
      throw new ServiceUnavailableException({
        code: 'TEST_CAMPAIGNS_DISABLED',
        message: 'Test campaign creation is disabled in this environment',
      });
  }

  async prepare(account: AdAccount): Promise<TestCampaignContext> {
    this.assertEnabled();
    return this.prepareContext(account, true);
  }

  async prepareRead(account: AdAccount): Promise<TestCampaignContext> {
    return this.prepareContext(account, false);
  }

  private async prepareContext(
    account: AdAccount,
    writing: boolean,
  ): Promise<TestCampaignContext> {
    if (
      !/^\d{10}$/.test(account.externalAccountId) ||
      (account.loginCustomerId && !/^\d{10}$/.test(account.loginCustomerId))
    ) {
      throw new BadGatewayException({ code: 'GOOGLE_ADS_INVALID_ACCOUNT' });
    }
    const token = await this.oauth.getAccessToken(
      account.workspaceId,
      account.connectionId,
    );
    const response = await this.http.postJson<{
      results?: {
        customer?: {
          id?: string;
          testAccount?: boolean;
          manager?: boolean;
          currencyCode?: string;
        };
      }[];
    }>(
      `${this.baseUrl()}/customers/${
        account.externalAccountId
      }/googleAds:search`,
      {
        query:
          'SELECT customer.id, customer.test_account, customer.manager, customer.currency_code FROM customer',
      },
      this.headers(account, token),
    );
    const customer = response?.results?.[0]?.customer;
    // Never trust locally cached metadata or a testAccount flag supplied by a client.
    if (
      !customer ||
      String(customer.id) !== account.externalAccountId ||
      (writing && customer.testAccount !== true) ||
      customer.manager !== false
    ) {
      throw new ForbiddenException({
        code: 'GOOGLE_ADS_TEST_ACCOUNT_REQUIRED',
        message:
          'Only a verified Google Ads test advertiser account is allowed',
      });
    }
    if (
      !/^[A-Z]{3}$/.test(customer.currencyCode ?? '') ||
      customer.currencyCode !== account.currency
    ) {
      throw new BadGatewayException({
        code: 'GOOGLE_ADS_ACCOUNT_CURRENCY_CHANGED',
      });
    }
    return { account, token, currency: customer.currencyCode };
  }

  async create(context: TestCampaignContext, row: GoogleAdsCampaignCreation) {
    this.assertEnabled();
    const customerId = context.account.externalAccountId;
    const budget = `customers/${customerId}/campaignBudgets/-1`;
    const campaign = `customers/${customerId}/campaigns/-2`;
    const group = `customers/${customerId}/adGroups/-3`;
    const searchAd = row.searchAd;
    const extraOperations: Record<string, unknown>[] = searchAd
      ? [
          {
            adGroupOperation: {
              create: {
                resourceName: group,
                name: searchAd.adGroupName,
                campaign,
                type: 'SEARCH_STANDARD',
                status: 'PAUSED',
                cpcBidMicros: searchAd.cpcBidMicros,
              },
            },
          },
          ...searchAd.keywords.map((text) => ({
            adGroupCriterionOperation: {
              create: {
                adGroup: group,
                status: 'PAUSED',
                keyword: { text, matchType: searchAd.keywordMatchType },
              },
            },
          })),
          {
            adGroupAdOperation: {
              create: {
                adGroup: group,
                status: 'PAUSED',
                ad: {
                  finalUrls: [searchAd.finalUrl],
                  responsiveSearchAd: {
                    headlines: searchAd.headlines.map((text) => ({ text })),
                    descriptions: searchAd.descriptions.map((text) => ({
                      text,
                    })),
                  },
                },
              },
            },
          },
        ]
      : [];
    // One atomic provider mutation: a rejected campaign cannot leave an orphan budget.
    const response = await this.http.postJson<{
      partialFailureError?: unknown;
      mutateOperationResponses?: {
        campaignBudgetResult?: { resourceName?: string };
        campaignResult?: { resourceName?: string };
        adGroupResult?: { resourceName?: string };
        adGroupAdResult?: { resourceName?: string };
        adGroupCriterionResult?: { resourceName?: string };
      }[];
    }>(
      `${this.baseUrl()}/customers/${customerId}/googleAds:mutate`,
      {
        partialFailure: false,
        mutateOperations: [
          {
            campaignBudgetOperation: {
              create: {
                resourceName: budget,
                name: `GrowdoAds test budget ${row.requestId}`,
                amountMicros: row.dailyBudgetMicros,
                deliveryMethod: 'STANDARD',
                explicitlyShared: false,
              },
            },
          },
          {
            campaignOperation: {
              create: {
                ...(searchAd ? { resourceName: campaign } : {}),
                name: row.name,
                status: 'PAUSED',
                advertisingChannelType: 'SEARCH',
                campaignBudget: budget,
                manualCpc: {},
                containsEuPoliticalAdvertising:
                  'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
                networkSettings: {
                  targetGoogleSearch: true,
                  targetSearchNetwork: false,
                  targetContentNetwork: false,
                  targetPartnerSearchNetwork: false,
                },
              },
            },
          },
          ...extraOperations,
        ],
      },
      this.headers(context.account, context.token),
    );
    const responses = response?.mutateOperationResponses;
    const budgetResourceName =
      responses?.[0]?.campaignBudgetResult?.resourceName;
    const campaignResource = responses?.[1]?.campaignResult?.resourceName;
    const match = new RegExp(
      `^customers/${customerId}/campaigns/([1-9]\\d*)$`,
    ).exec(campaignResource ?? '');
    if (
      response?.partialFailureError ||
      responses?.length !== (searchAd ? 4 + searchAd.keywords.length : 2) ||
      !match ||
      !new RegExp(`^customers/${customerId}/campaignBudgets/[1-9]\\d*$`).test(
        budgetResourceName ?? '',
      )
    ) {
      throw new BadGatewayException({
        code: 'GOOGLE_ADS_CAMPAIGN_RESULT_UNKNOWN',
      });
    }
    if (!searchAd) return { campaignId: match[1], budgetResourceName };
    const groupMatch = new RegExp(
      `^customers/${customerId}/adGroups/([1-9]\\d*)$`,
    ).exec(responses[2]?.adGroupResult?.resourceName ?? '');
    const adResourceName =
      responses[responses.length - 1]?.adGroupAdResult?.resourceName;
    const keywordResourceNames = responses
      .slice(3, -1)
      .map((item) => item.adGroupCriterionResult?.resourceName);
    if (
      !groupMatch ||
      !new RegExp(
        `^customers/${customerId}/adGroupAds/${groupMatch[1]}~[1-9]\\d*$`,
      ).test(adResourceName ?? '') ||
      keywordResourceNames.some(
        (value) =>
          !new RegExp(
            `^customers/${customerId}/adGroupCriteria/${groupMatch[1]}~[1-9]\\d*$`,
          ).test(value ?? ''),
      ) ||
      new Set(keywordResourceNames).size !== searchAd.keywords.length
    ) {
      throw new BadGatewayException({
        code: 'GOOGLE_ADS_CAMPAIGN_RESULT_UNKNOWN',
      });
    }
    return {
      campaignId: match[1],
      budgetResourceName,
      adGroupId: groupMatch[1],
      adResourceName,
      keywordResourceNames,
    };
  }

  async search<T>(context: TestCampaignContext, query: string): Promise<T[]> {
    const rows: T[] = [];
    const tokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const response = await this.http.postJson<{
        results?: T[];
        nextPageToken?: string;
      }>(
        `${this.baseUrl()}/customers/${
          context.account.externalAccountId
        }/googleAds:search`,
        { query, ...(pageToken ? { pageToken } : {}) },
        this.headers(context.account, context.token),
      );
      if (
        !response ||
        (response.results !== undefined && !Array.isArray(response.results)) ||
        (response.nextPageToken !== undefined &&
          typeof response.nextPageToken !== 'string')
      )
        throw new BadGatewayException({
          code: 'GOOGLE_ADS_SEARCH_AD_DETAILS_UNAVAILABLE',
        });
      rows.push(...(response.results ?? []));
      pageToken = response.nextPageToken || undefined;
      if (
        pageToken &&
        (tokens.has(pageToken) || tokens.size >= 100 || rows.length > 100_000)
      )
        throw new BadGatewayException({
          code: 'GOOGLE_ADS_SEARCH_AD_DETAILS_UNAVAILABLE',
        });
      if (pageToken) tokens.add(pageToken);
    } while (pageToken);
    return rows;
  }

  async details(context: TestCampaignContext, row: CampaignAdTarget) {
    const customerId = context.account.externalAccountId;
    const adMatch = new RegExp(
      `^customers/${customerId}/adGroupAds/([1-9]\\d*)~([1-9]\\d*)$`,
    ).exec(row.adResourceName ?? '');
    const unavailable = () =>
      new BadGatewayException({
        code: 'GOOGLE_ADS_SEARCH_AD_DETAILS_UNAVAILABLE',
      });
    if (
      !adMatch ||
      adMatch[1] !== row.adGroupId ||
      !/^[1-9]\d*$/.test(row.campaignId ?? '')
    )
      throw unavailable();
    type Row = {
      campaign?: { status?: string };
      adGroup?: {
        id?: string;
        name?: string;
        campaign?: string;
        status?: string;
        cpcBidMicros?: string;
      };
      adGroupAd?: {
        resourceName?: string;
        status?: string;
        ad?: {
          finalUrls?: string[];
          responsiveSearchAd?: {
            headlines?: AdTextAsset[];
            descriptions?: AdTextAsset[];
          };
        };
      };
      adGroupCriterion?: {
        resourceName?: string;
        status?: string;
        keyword?: { text: string; matchType: string };
      };
    };
    const search = (query: string) => this.search<Row>(context, query);
    const groupRows = await search(
      `SELECT campaign.status, ad_group.id, ad_group.name, ad_group.campaign, ad_group.status, ad_group.cpc_bid_micros FROM ad_group WHERE ad_group.id = ${row.adGroupId}`,
    );
    const adRows = await search(
      `SELECT ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions FROM ad_group_ad WHERE ad_group.id = ${row.adGroupId} AND ad_group_ad.ad.id = ${adMatch[2]}`,
    );
    const keywordRows = await search(
      `SELECT ad_group_criterion.resource_name, ad_group_criterion.status, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type FROM ad_group_criterion WHERE ad_group.id = ${row.adGroupId} AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE AND ad_group_criterion.status != 'REMOVED'`,
    );
    const adGroup = groupRows[0]?.adGroup;
    const ad = adRows[0]?.adGroupAd;
    const rsa = ad?.ad?.responsiveSearchAd;
    const keywords = keywordRows.map((item) => item.adGroupCriterion);
    if (
      groupRows.length !== 1 ||
      adRows.length !== 1 ||
      String(adGroup?.id) !== row.adGroupId ||
      adGroup.campaign !==
        `customers/${customerId}/campaigns/${row.campaignId}` ||
      ad?.resourceName !== row.adResourceName ||
      !adGroup.status ||
      !adGroup.name ||
      !groupRows[0].campaign?.status ||
      !ad.status ||
      !/^\d+$/.test(adGroup.cpcBidMicros ?? '') ||
      !Array.isArray(ad.ad?.finalUrls) ||
      !ad.ad.finalUrls.length ||
      !Array.isArray(rsa?.headlines) ||
      !rsa.headlines.length ||
      !Array.isArray(rsa.descriptions) ||
      !rsa.descriptions.length ||
      [...rsa.headlines, ...rsa.descriptions].some(
        (item) => typeof item.text !== 'string',
      ) ||
      keywords.some(
        (item) =>
          !item?.keyword?.text ||
          !item.keyword.matchType ||
          !item.status ||
          !new RegExp(
            `^customers/${customerId}/adGroupCriteria/${row.adGroupId}~[1-9]\\d*$`,
          ).test(item.resourceName ?? ''),
      ) ||
      (row.keywordResourceNames ?? []).some(
        (resource) => !keywords.some((item) => item.resourceName === resource),
      )
    )
      throw unavailable();
    return {
      campaignId: row.campaignId,
      adGroupId: row.adGroupId,
      adGroupName: adGroup.name,
      campaignStatus: groupRows[0].campaign.status,
      adGroupStatus: adGroup.status,
      adStatus: ad.status,
      adResourceName: ad.resourceName,
      finalUrls: ad.ad.finalUrls,
      headlines: rsa.headlines.map((item) => item.text),
      descriptions: rsa.descriptions.map((item) => item.text),
      headlineAssets: rsa.headlines.map(({ text, pinnedField }) => ({
        text,
        pinnedField: pinnedField ?? null,
      })),
      descriptionAssets: rsa.descriptions.map(({ text, pinnedField }) => ({
        text,
        pinnedField: pinnedField ?? null,
      })),
      cpcBidMicros: adGroup.cpcBidMicros,
      keywords: keywords.map((item) => ({
        text: item.keyword.text,
        matchType: item.keyword.matchType,
        status: item.status,
        resourceName: item.resourceName,
      })),
      readonlyReason: searchAdReadonlyReason({
        adGroupName: adGroup.name,
        cpcBidMicros: adGroup.cpcBidMicros,
        finalUrls: ad.ad.finalUrls,
        headlines: rsa.headlines,
        descriptions: rsa.descriptions,
        keywords: keywords.map((item) => item.keyword),
      }),
      fetchedAt: new Date().toISOString(),
    };
  }

  private headers(account: AdAccount, token: string) {
    return {
      Authorization: `Bearer ${token}`,
      ...(account.loginCustomerId
        ? { 'login-customer-id': account.loginCustomerId }
        : {}),
    };
  }
  private baseUrl() {
    const version = this.config.get<string>('GOOGLE_ADS_API_VERSION', 'v25');
    if (!/^v\d+$/.test(version)) throw new ServiceUnavailableException();
    return `https://googleads.googleapis.com/${version}`;
  }
}

export function searchAdReadonlyReason(ad: {
  adGroupName: string;
  cpcBidMicros: string | null;
  finalUrls: string[];
  headlines: AdTextAsset[];
  descriptions: AdTextAsset[];
  keywords: { text: string; matchType: string }[];
}): string | null {
  if (ad.finalUrls.length !== 1)
    return '여러 최종 도착 URL이 설정된 광고는 현재 조회만 가능합니다.';
  if (
    new Set(ad.keywords.map((item) => item.matchType)).size > 1 ||
    ad.keywords.some(
      (item) => !['EXACT', 'PHRASE', 'BROAD'].includes(item.matchType),
    )
  )
    return '서로 다른 검색 유형의 키워드가 있는 광고그룹은 현재 조회만 가능합니다.';
  if (
    [...ad.headlines, ...ad.descriptions].some(
      (item) =>
        item.pinnedField &&
        ![
          'UNSPECIFIED',
          'UNKNOWN',
          'HEADLINE_1',
          'HEADLINE_2',
          'HEADLINE_3',
          'DESCRIPTION_1',
          'DESCRIPTION_2',
        ].includes(item.pinnedField),
    )
  )
    return '현재 편집기가 지원하지 않는 고정 위치가 있어 조회만 가능합니다.';
  return normalizeSearchAd({
    adGroupName: ad.adGroupName,
    cpcBidMicros: ad.cpcBidMicros,
    finalUrl: ad.finalUrls[0],
    headlines: ad.headlines.map((item) => item.text),
    descriptions: ad.descriptions.map((item) => item.text),
    keywords: ad.keywords.length
      ? ad.keywords.map((item) => item.text)
      : ['validation-placeholder'],
    keywordMatchType: ad.keywords[0]?.matchType ?? 'EXACT',
  })
    ? null
    : '현재 편집기의 입력 범위를 벗어난 광고 설정이 있어 조회만 가능합니다.';
}
