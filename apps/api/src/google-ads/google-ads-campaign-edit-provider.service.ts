import {
  BadGatewayException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import {
  CampaignAdTarget,
  AdTextAsset,
  GoogleAdsCampaignProviderService,
  TestCampaignContext,
} from './google-ads-campaign-provider.service';
import { GoogleAdsHttpService } from './google-ads-http.service';
import { SearchAdInput } from './google-ads-search-ad-input';

type ProviderDetails = Awaited<
  ReturnType<GoogleAdsCampaignProviderService['details']>
>;
export type LiveCampaignDetails = Omit<
  ProviderDetails,
  'headlineAssets' | 'descriptionAssets' | 'readonlyReason'
> & {
  headlineAssets?: AdTextAsset[];
  descriptionAssets?: AdTextAsset[];
  readonlyReason?: string | null;
};
export const keywordIdentity = (text: string, matchType: string) =>
  `${matchType}:${text.trim().normalize('NFKC').toLowerCase()}`;
export function campaignSnapshotVersion(
  details: LiveCampaignDetails,
  revision = 0,
) {
  const { keywords, ...rest } = details;
  delete rest.fetchedAt;
  return createHash('sha256')
    .update(
      JSON.stringify({
        ...rest,
        keywords: [...keywords].sort((a, b) =>
          a.resourceName.localeCompare(b.resourceName),
        ),
        revision,
      }),
    )
    .digest('hex');
}
export function pausedForEditing(details: LiveCampaignDetails) {
  return (
    details.campaignStatus === 'PAUSED' &&
    details.adGroupStatus === 'PAUSED' &&
    details.adStatus === 'PAUSED' &&
    details.keywords.every((item) => item.status === 'PAUSED')
  );
}
export function removedKeywords(
  before: LiveCampaignDetails,
  input: SearchAdInput,
) {
  const desired = new Set(
    input.keywords.map((text) => keywordIdentity(text, input.keywordMatchType)),
  );
  return before.keywords.filter(
    (item) => !desired.has(keywordIdentity(item.text, item.matchType)),
  );
}

@Injectable()
export class GoogleAdsCampaignEditProviderService {
  constructor(
    private readonly config: ConfigService,
    private readonly http: GoogleAdsHttpService,
    private readonly campaigns: GoogleAdsCampaignProviderService,
  ) {}

  async apply(
    context: TestCampaignContext,
    row: CampaignAdTarget,
    before: LiveCampaignDetails,
    input: SearchAdInput,
    consent: boolean,
  ) {
    this.campaigns.assertEnabled();
    if (!pausedForEditing(before))
      throw new ConflictException({ code: 'GOOGLE_ADS_PAUSED_REQUIRED' });
    if (before.readonlyReason)
      throw new ConflictException({ code: 'GOOGLE_ADS_AD_FORMAT_UNSUPPORTED' });
    const assets = (texts: string[], original: AdTextAsset[] | undefined) => {
      if (
        original?.some(
          (item) =>
            item.pinnedField &&
            !['UNSPECIFIED', 'UNKNOWN'].includes(item.pinnedField),
        ) &&
        texts.length !== original.length
      )
        throw new ConflictException({
          code: 'GOOGLE_ADS_PINNED_ASSETS_REQUIRED',
        });
      return texts.map((text, index) => ({
        text,
        ...(original?.[index]?.pinnedField
          ? { pinnedField: original[index].pinnedField }
          : {}),
      }));
    };
    const headlines = assets(input.headlines, before.headlineAssets);
    const descriptions = assets(input.descriptions, before.descriptionAssets);
    const removed = removedKeywords(before, input);
    if (removed.length && !consent)
      throw new ConflictException({
        code: 'GOOGLE_ADS_KEYWORD_REMOVAL_CONSENT_REQUIRED',
      });
    const customer = context.account.externalAccountId;
    const adMatch = new RegExp(
      `^customers/${customer}/adGroupAds/([1-9]\\d*)~([1-9]\\d*)$`,
    ).exec(row.adResourceName ?? '');
    if (
      !adMatch ||
      adMatch[1] !== row.adGroupId ||
      before.adResourceName !== row.adResourceName ||
      before.campaignId !== row.campaignId ||
      !/^[1-9]\d*$/.test(row.campaignId)
    )
      throw new ConflictException();
    const group = `customers/${customer}/adGroups/${row.adGroupId}`;
    const ad = `customers/${customer}/ads/${adMatch[2]}`;
    const retained = new Map(
      before.keywords
        .filter((item) => !removed.includes(item))
        .map((item) => [
          keywordIdentity(item.text, item.matchType),
          item.resourceName,
        ]),
    );
    const added = input.keywords.filter(
      (text) => !retained.has(keywordIdentity(text, input.keywordMatchType)),
    );
    const operations: Record<string, unknown>[] = [
      {
        campaignOperation: {
          update: {
            resourceName: `customers/${customer}/campaigns/${row.campaignId}`,
            status: 'PAUSED',
          },
          updateMask: 'status',
        },
      },
      {
        adGroupOperation: {
          update: {
            resourceName: group,
            name: input.adGroupName,
            cpcBidMicros: input.cpcBidMicros,
            status: 'PAUSED',
          },
          updateMask: 'name,cpcBidMicros,status',
        },
      },
      {
        adGroupAdOperation: {
          update: { resourceName: row.adResourceName, status: 'PAUSED' },
          updateMask: 'status',
        },
      },
      {
        adOperation: {
          update: {
            resourceName: ad,
            finalUrls: [input.finalUrl],
            responsiveSearchAd: {
              headlines,
              descriptions,
            },
          },
          updateMask:
            'finalUrls,responsiveSearchAd.headlines,responsiveSearchAd.descriptions',
        },
      },
      ...removed.map((item) => ({
        adGroupCriterionOperation: { remove: item.resourceName },
      })),
      ...added.map((text) => ({
        adGroupCriterionOperation: {
          create: {
            adGroup: group,
            status: 'PAUSED',
            keyword: { text, matchType: input.keywordMatchType },
          },
        },
      })),
    ];
    const version = this.config.get<string>('GOOGLE_ADS_API_VERSION', 'v25');
    if (!/^v\d+$/.test(version)) throw new ServiceUnavailableException();
    const response = await this.http.postJson<{
      partialFailureError?: unknown;
      mutateOperationResponses?: Record<string, { resourceName?: string }>[];
    }>(
      `https://googleads.googleapis.com/${version}/customers/${customer}/googleAds:mutate`,
      { partialFailure: false, mutateOperations: operations },
      {
        Authorization: `Bearer ${context.token}`,
        ...(context.account.loginCustomerId
          ? { 'login-customer-id': context.account.loginCustomerId }
          : {}),
      },
    );
    const results = response?.mutateOperationResponses;
    const expected = [
      ['campaignResult', `customers/${customer}/campaigns/${row.campaignId}`],
      ['adGroupResult', group],
      ['adGroupAdResult', row.adResourceName],
      ['adResult', ad],
      ...removed.map((item) => ['adGroupCriterionResult', item.resourceName]),
    ];
    if (
      response?.partialFailureError ||
      results?.length !== operations.length ||
      expected.some(
        ([key, value], index) => results[index]?.[key]?.resourceName !== value,
      )
    ) {
      throw new BadGatewayException({ code: 'GOOGLE_ADS_AD_UPDATE_UNKNOWN' });
    }
    added.forEach((text, index) => {
      const resource =
        results[expected.length + index]?.adGroupCriterionResult?.resourceName;
      if (
        !new RegExp(
          `^customers/${customer}/adGroupCriteria/${row.adGroupId}~[1-9]\\d*$`,
        ).test(resource ?? '')
      )
        throw new BadGatewayException({ code: 'GOOGLE_ADS_AD_UPDATE_UNKNOWN' });
      retained.set(keywordIdentity(text, input.keywordMatchType), resource);
    });
    const keywordResourceNames = input.keywords.map((text) =>
      retained.get(keywordIdentity(text, input.keywordMatchType)),
    );
    if (new Set(keywordResourceNames).size !== input.keywords.length)
      throw new BadGatewayException({ code: 'GOOGLE_ADS_AD_UPDATE_UNKNOWN' });
    return { keywordResourceNames };
  }
}
