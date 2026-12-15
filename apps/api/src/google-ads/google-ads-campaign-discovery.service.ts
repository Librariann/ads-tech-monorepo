import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdAccount } from '../database/entities/advertising.entity';
import { AdAccountStatus, AdPlatform } from '../database/entities/enums';
import { GoogleAdsCampaignManagementService } from './google-ads-campaign-management.service';
import {
  AdTextAsset,
  GoogleAdsCampaignProviderService,
  searchAdReadonlyReason,
} from './google-ads-campaign-provider.service';

type Row = {
  campaign?: { id: string; name: string; status: string };
  adGroup?: {
    id: string;
    name: string;
    status: string;
    type: string;
    campaign: string;
    cpcBidMicros?: string;
  };
  adGroupAd?: {
    resourceName: string;
    status: string;
    ad: {
      id: string;
      type: string;
      finalUrls?: string[];
      responsiveSearchAd?: {
        headlines?: AdTextAsset[];
        descriptions?: AdTextAsset[];
      };
    };
  };
  adGroupCriterion?: {
    resourceName: string;
    status: string;
    negative?: boolean;
    keyword: { text: string; matchType: string };
  };
};
const numericId = /^[1-9]\d{0,18}$/;
const unavailable = () =>
  new BadGatewayException({ code: 'GOOGLE_ADS_SEARCH_AD_DETAILS_UNAVAILABLE' });

@Injectable()
export class GoogleAdsCampaignDiscoveryService {
  constructor(
    @InjectRepository(AdAccount)
    private readonly accounts: Repository<AdAccount>,
    private readonly provider: GoogleAdsCampaignProviderService,
    private readonly management: GoogleAdsCampaignManagementService,
  ) {}

  async get(workspaceId: string, accountId: string, campaignId: string) {
    if (![accountId, campaignId].every((id) => numericId.test(id)))
      throw new BadRequestException();
    const account = await this.accounts.findOne({
      where: {
        id: accountId,
        workspaceId,
        status: AdAccountStatus.ACTIVE,
        platform: AdPlatform.GOOGLE_ADS,
      },
    });
    if (!account)
      throw new NotFoundException('Registered Google Ads account not found');
    const context = await this.provider.prepareRead(account);
    const [campaigns, groups, ads, criteria] = await Promise.all([
      this.provider.search<Row>(
        context,
        `SELECT campaign.id, campaign.name, campaign.status FROM campaign WHERE campaign.id = ${campaignId}`,
      ),
      this.provider.search<Row>(
        context,
        `SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.type, ad_group.campaign, ad_group.cpc_bid_micros FROM ad_group WHERE campaign.id = ${campaignId} AND ad_group.status != 'REMOVED' ORDER BY ad_group.id`,
      ),
      this.provider.search<Row>(
        context,
        `SELECT ad_group.id, ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions FROM ad_group_ad WHERE campaign.id = ${campaignId} AND ad_group.status != 'REMOVED' AND ad_group_ad.status != 'REMOVED' ORDER BY ad_group.id, ad_group_ad.ad.id`,
      ),
      this.provider.search<Row>(
        context,
        `SELECT ad_group.id, ad_group_criterion.resource_name, ad_group_criterion.status, ad_group_criterion.negative, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type FROM ad_group_criterion WHERE campaign.id = ${campaignId} AND ad_group.status != 'REMOVED' AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.status != 'REMOVED' ORDER BY ad_group.id`,
      ),
    ]);
    const campaign = campaigns[0]?.campaign;
    if (!campaigns.length)
      throw new NotFoundException('Google Ads campaign not found');
    if (
      campaigns.length !== 1 ||
      String(campaign?.id) !== campaignId ||
      !campaign.name ||
      !campaign.status
    )
      throw unavailable();
    const root = `customers/${account.externalAccountId}`;
    const groupIds = new Set(groups.map((row) => String(row.adGroup?.id)));
    if (
      groupIds.size !== groups.length ||
      groups.some(
        (row) =>
          !numericId.test(String(row.adGroup?.id)) ||
          row.adGroup.campaign !== `${root}/campaigns/${campaignId}` ||
          !row.adGroup.name ||
          !row.adGroup.status ||
          !row.adGroup.type,
      ) ||
      [...ads, ...criteria].some(
        (row) => !groupIds.has(String(row.adGroup?.id)),
      )
    )
      throw unavailable();
    const seenAds = new Set<string>();
    const seenKeywords = new Set<string>();
    const adGroups = [];
    for (const { adGroup: group } of groups) {
      const id = String(group.id);
      const keywords = criteria
        .filter((row) => String(row.adGroup?.id) === id)
        .map(({ adGroupCriterion: keyword }) => {
          if (
            !keyword ||
            !new RegExp(`^${root}/adGroupCriteria/${id}~[1-9]\\d*$`).test(
              keyword.resourceName,
            ) ||
            !keyword.status ||
            !keyword.keyword?.text ||
            !keyword.keyword.matchType ||
            (keyword.negative !== undefined &&
              typeof keyword.negative !== 'boolean') ||
            seenKeywords.has(keyword.resourceName)
          )
            throw unavailable();
          seenKeywords.add(keyword.resourceName);
          return {
            resourceName: keyword.resourceName,
            status: keyword.status,
            text: keyword.keyword.text,
            matchType: keyword.keyword.matchType,
            negative: keyword.negative ?? false,
          };
        });
      const groupAds = [];
      for (const { adGroupAd: ad } of ads.filter(
        (row) => String(row.adGroup?.id) === id,
      )) {
        const adId = String(ad?.ad?.id);
        if (
          !ad ||
          !numericId.test(adId) ||
          ad.resourceName !== `${root}/adGroupAds/${id}~${adId}` ||
          !ad.status ||
          !ad.ad.type ||
          seenAds.has(ad.resourceName)
        )
          throw unavailable();
        seenAds.add(ad.resourceName);
        const rsa = ad.ad.responsiveSearchAd;
        const headlines = rsa?.headlines ?? [];
        const descriptions = rsa?.descriptions ?? [];
        const finalUrls = ad.ad.finalUrls ?? [];
        if (
          !Array.isArray(finalUrls) ||
          finalUrls.some((url) => typeof url !== 'string') ||
          !Array.isArray(headlines) ||
          !Array.isArray(descriptions) ||
          [...headlines, ...descriptions].some(
            (asset) =>
              typeof asset?.text !== 'string' ||
              (asset.pinnedField !== undefined &&
                typeof asset.pinnedField !== 'string'),
          )
        )
          throw unavailable();
        const unsupportedReason =
          ad.ad.type !== 'RESPONSIVE_SEARCH_AD'
            ? '현재 광고 내용 수정은 반응형 검색광고만 지원합니다.'
            : searchAdReadonlyReason({
                adGroupName: group.name,
                cpcBidMicros: group.cpcBidMicros ?? null,
                headlines,
                descriptions,
                finalUrls,
                keywords: keywords.filter((keyword) => !keyword.negative),
              });
        const management = unsupportedReason
          ? null
          : await this.management.registerExternal(
              workspaceId,
              account,
              campaignId,
              campaign.name,
              id,
              ad.resourceName,
            );
        groupAds.push({
          id: adId,
          resourceName: ad.resourceName,
          type: ad.ad.type,
          status: ad.status,
          finalUrls,
          headlines: headlines.map((asset) => asset.text),
          descriptions: descriptions.map((asset) => asset.text),
          management,
          unsupportedReason,
        });
      }
      adGroups.push({
        id,
        name: group.name,
        status: group.status,
        type: group.type,
        cpcBidMicros: group.cpcBidMicros ?? null,
        keywords,
        ads: groupAds,
      });
    }
    return {
      accountId,
      customerId: account.externalAccountId,
      campaignId,
      campaignName: campaign.name,
      campaignStatus: campaign.status,
      currency: context.currency,
      adGroups,
    };
  }
}
