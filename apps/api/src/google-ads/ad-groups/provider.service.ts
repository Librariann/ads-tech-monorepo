import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import {
  GoogleAdsCampaignProviderService,
  TestCampaignContext,
} from '../campaigns/provider.service';
import { SearchAdInput } from '../campaigns/search-ad-input';
import { pausedSearchAdOperations } from '../campaigns/search-ad-operations';
import { GoogleAdsClient } from '../client/google-ads.client';

type CampaignRow = {
  customer?: { id?: string; manager?: boolean };
  campaign?: {
    id?: string;
    resourceName?: string;
    name?: string;
    status?: string;
    advertisingChannelType?: string;
    campaignBudget?: string;
    biddingStrategyType?: string;
    biddingStrategy?: string;
  };
  campaignBudget?: { resourceName?: string; amountMicros?: string };
};

const numericId = /^[1-9]\d{0,18}$/;
const matches = (pattern: RegExp, value: unknown): value is string =>
  typeof value === 'string' && pattern.exec(value)?.[0] === value;
const unavailable = () =>
  new BadGatewayException({ code: 'GOOGLE_ADS_SEARCH_AD_DETAILS_UNAVAILABLE' });
const resultUnknown = () =>
  new BadGatewayException({ code: 'GOOGLE_ADS_AD_GROUP_RESULT_UNKNOWN' });

@Injectable()
export class GoogleAdsAdGroupProviderService {
  constructor(
    private readonly client: GoogleAdsClient,
    private readonly campaigns: GoogleAdsCampaignProviderService,
  ) {}

  async inspect(
    context: TestCampaignContext,
    campaignId: string,
  ): Promise<{
    campaignId: string;
    name: string;
    status: string;
    channel: string;
    budgetResourceName: string;
    budgetMicros: string;
    version: string;
  }> {
    if (!matches(numericId, campaignId)) throw new BadRequestException();
    const customer = context.account.externalAccountId;
    if (
      !matches(/^\d{10}$/, customer) ||
      (context.account.loginCustomerId &&
        !matches(/^\d{10}$/, context.account.loginCustomerId))
    )
      throw new BadGatewayException({ code: 'GOOGLE_ADS_INVALID_ACCOUNT' });
    const resourceName = `customers/${customer}/campaigns/${campaignId}`;
    const rows = await this.campaigns.search<CampaignRow>(
      context,
      `SELECT customer.id, customer.manager, campaign.id, campaign.resource_name, campaign.name, campaign.status, campaign.advertising_channel_type, campaign.campaign_budget, campaign.bidding_strategy_type, campaign.bidding_strategy, campaign_budget.resource_name, campaign_budget.amount_micros FROM campaign WHERE campaign.id = ${campaignId}`,
    );
    if (!Array.isArray(rows)) throw unavailable();
    if (!rows.length)
      throw new NotFoundException('Google Ads campaign not found');
    const { campaign, campaignBudget: budget, customer: owner } = rows[0] ?? {};
    if (
      rows.length !== 1 ||
      owner?.id !== customer ||
      typeof owner.manager !== 'boolean' ||
      campaign?.id !== campaignId ||
      campaign.resourceName !== resourceName ||
      typeof campaign.name !== 'string' ||
      !campaign.name ||
      typeof campaign.status !== 'string' ||
      !campaign.status ||
      typeof campaign.advertisingChannelType !== 'string' ||
      !campaign.advertisingChannelType ||
      typeof campaign.campaignBudget !== 'string' ||
      !matches(
        new RegExp(`^customers/${customer}/campaignBudgets/[1-9]\\d{0,18}$`),
        campaign.campaignBudget,
      ) ||
      budget?.resourceName !== campaign.campaignBudget ||
      typeof budget.amountMicros !== 'string' ||
      !matches(/^\d+$/, budget.amountMicros) ||
      (campaign.biddingStrategyType !== undefined &&
        typeof campaign.biddingStrategyType !== 'string') ||
      (campaign.biddingStrategy !== undefined &&
        typeof campaign.biddingStrategy !== 'string')
    )
      throw unavailable();
    if (owner.manager || campaign.advertisingChannelType !== 'SEARCH')
      throw new ConflictException({
        code: 'GOOGLE_ADS_CAMPAIGN_TYPE_UNSUPPORTED',
      });
    if (campaign.status !== 'PAUSED')
      throw new ConflictException({ code: 'GOOGLE_ADS_PAUSED_REQUIRED' });

    // search owns pagination; do not replace this with a first-page/stream read.
    const groups = await this.campaigns.search(
      context,
      `SELECT ad_group.resource_name, ad_group.campaign, ad_group.status FROM ad_group WHERE campaign.id = ${campaignId} AND ad_group.status != 'REMOVED'`,
    );
    if (!Array.isArray(groups)) throw unavailable();
    if (groups.length)
      throw new ConflictException({ code: 'GOOGLE_ADS_CAMPAIGN_NOT_EMPTY' });

    const details = {
      campaignId,
      name: campaign.name,
      status: campaign.status,
      channel: campaign.advertisingChannelType,
      budgetResourceName: budget.resourceName,
      budgetMicros: budget.amountMicros,
    };
    const version = createHash('sha256')
      .update(
        JSON.stringify({
          ...details,
          resourceName,
          biddingStrategyType: campaign.biddingStrategyType ?? null,
          biddingStrategy: campaign.biddingStrategy ?? null,
        }),
      )
      .digest('hex');
    return { ...details, version };
  }

  async create(
    context: TestCampaignContext,
    campaignId: string,
    searchAd: SearchAdInput,
    version: string,
  ): Promise<{
    adGroupId: string;
    adResourceName: string;
    keywordResourceNames: string[];
  }> {
    this.campaigns.assertEnabled();
    if (!matches(numericId, campaignId)) throw new BadRequestException();
    const customer = context.account.externalAccountId;
    const operations = pausedSearchAdOperations(
      `customers/${customer}/campaigns/${campaignId}`,
      `customers/${customer}/adGroups/-1`,
      searchAd,
    );
    const send = this.client.prepareMutation(context, operations);
    // The caller prepares a verified test context; this fresh read stays outside
    // its journal transaction and immediately precedes the only external write.
    const current = await this.inspect(context, campaignId);
    if (current.version !== version)
      throw new ConflictException({ code: 'GOOGLE_ADS_CAMPAIGN_CHANGED' });
    const response = await send();
    const results = response?.mutateOperationResponses;
    const expectedKeys = [
      'adGroupResult',
      ...searchAd.keywords.map(() => 'adGroupCriterionResult'),
      'adGroupAdResult',
    ];
    if (
      response?.partialFailureError != null ||
      !Array.isArray(results) ||
      results.length !== expectedKeys.length ||
      expectedKeys.some((key, index) => {
        const item = results[index];
        return (
          !item ||
          typeof item !== 'object' ||
          Object.keys(item).length !== 1 ||
          typeof item[key]?.resourceName !== 'string'
        );
      })
    )
      throw resultUnknown();
    const groupMatch = new RegExp(
      `^customers/${customer}/adGroups/([1-9]\\d{0,18})$`,
    ).exec(results[0].adGroupResult.resourceName);
    if (!groupMatch || groupMatch[0] !== results[0].adGroupResult.resourceName)
      throw resultUnknown();
    const adGroupId = groupMatch[1];
    const adResourceName =
      results[results.length - 1].adGroupAdResult.resourceName;
    const keywordResourceNames = results
      .slice(1, -1)
      .map((item) => item.adGroupCriterionResult.resourceName);
    if (
      !matches(
        new RegExp(
          `^customers/${customer}/adGroupAds/${adGroupId}~[1-9]\\d{0,18}$`,
        ),
        adResourceName,
      ) ||
      keywordResourceNames.some(
        (resource) =>
          !matches(
            new RegExp(
              `^customers/${customer}/adGroupCriteria/${adGroupId}~[1-9]\\d{0,18}$`,
            ),
            resource,
          ),
      ) ||
      new Set(keywordResourceNames).size !== keywordResourceNames.length
    )
      throw resultUnknown();
    return { adGroupId, adResourceName, keywordResourceNames };
  }
}
