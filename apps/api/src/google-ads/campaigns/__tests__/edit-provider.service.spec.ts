import { AdAccount } from '../../../database/entities/advertising.entity';
import { GoogleAdsCampaignCreation } from '../../../database/entities/google-ads-campaign-creation.entity';
import { GoogleAdsClient } from '../../client/google-ads.client';
import {
  GoogleAdsCampaignEditProviderService,
  campaignSnapshotVersion,
  pausedForEditing,
  removedKeywords,
  LiveCampaignDetails,
} from '../edit-provider.service';

describe('paused campaign edits', () => {
  const root = 'customers/1234567890';
  const input = {
    adGroupName: 'Updated group',
    cpcBidMicros: '120000000',
    finalUrl: 'https://example.com/new',
    headlines: ['Updated title', 'Second title', 'Third title'],
    descriptions: ['First description', 'Second description'],
    keywords: ['one', 'two', 'three'],
    keywordMatchType: 'EXACT' as const,
  };
  const binding = {
    campaignId: '20',
    adGroupId: '30',
    adResourceName: `${root}/adGroupAds/30~40`,
  } as GoogleAdsCampaignCreation;
  const live: LiveCampaignDetails = {
    campaignId: '20',
    campaignStatus: 'PAUSED',
    adGroupId: '30',
    adGroupName: 'Old group',
    adGroupStatus: 'PAUSED',
    adStatus: 'PAUSED',
    adResourceName: binding.adResourceName,
    finalUrls: ['https://example.com/'],
    headlines: ['First title', 'Second title', 'Third title'],
    descriptions: input.descriptions,
    cpcBidMicros: '100000000',
    keywords: ['one', 'two'].map((text, i) => ({
      text,
      matchType: 'EXACT',
      status: 'PAUSED',
      resourceName: `${root}/adGroupCriteria/30~${50 + i}`,
    })),
    fetchedAt: new Date().toISOString(),
  };
  const http = { postJson: jest.fn() };
  const campaigns = { assertEnabled: jest.fn() };
  const service = new GoogleAdsCampaignEditProviderService(
    new GoogleAdsClient(
      { get: (_key, fallback) => fallback } as never,
      http as never,
    ),
    campaigns as never,
  );
  const context = {
    account: {
      externalAccountId: '1234567890',
      loginCustomerId: '9876543210',
    } as AdAccount,
    token: 'private-offline',
    currency: 'KRW',
  };
  beforeEach(() => {
    jest.resetAllMocks();
  });
  const expected = [
    { campaignResult: { resourceName: `${root}/campaigns/20` } },
    { adGroupResult: { resourceName: `${root}/adGroups/30` } },
    { adGroupAdResult: { resourceName: binding.adResourceName } },
    { adResult: { resourceName: `${root}/ads/40` } },
  ];

  it('updates allowed fields atomically while preserving all pause statuses and existing keyword IDs', async () => {
    http.postJson.mockResolvedValue({
      mutateOperationResponses: [
        ...expected,
        {
          adGroupCriterionResult: {
            resourceName: `${root}/adGroupCriteria/30~52`,
          },
        },
      ],
    });
    expect(await service.apply(context, binding, live, input, false)).toEqual({
      keywordResourceNames: [
        `${root}/adGroupCriteria/30~50`,
        `${root}/adGroupCriteria/30~51`,
        `${root}/adGroupCriteria/30~52`,
      ],
    });
    const [url, body, headers] = http.postJson.mock.calls[0];
    expect(url).toContain('/googleAds:mutate');
    expect(body.partialFailure).toBe(false);
    expect(headers).toEqual({
      Authorization: 'Bearer private-offline',
      'login-customer-id': '9876543210',
    });
    expect(body.mutateOperations).toHaveLength(5);
    expect(body.mutateOperations[1].adGroupOperation).toMatchObject({
      update: {
        name: input.adGroupName,
        cpcBidMicros: input.cpcBidMicros,
        status: 'PAUSED',
      },
      updateMask: 'name,cpcBidMicros,status',
    });
    expect(body.mutateOperations[3].adOperation.updateMask).toBe(
      'finalUrls,responsiveSearchAd.headlines,responsiveSearchAd.descriptions',
    );
    expect(
      body.mutateOperations[4].adGroupCriterionOperation.create,
    ).toMatchObject({
      adGroup: `${root}/adGroups/30`,
      status: 'PAUSED',
      keyword: { text: 'three', matchType: 'EXACT' },
    });
    expect(JSON.stringify(body)).not.toMatch(
      /ENABLED|campaignBudgetOperation|amountMicros|billing|remove/,
    );
  });
  it('requires specific consent before any irreversible keyword replacement', async () => {
    const replacement = { ...input, keywords: ['three'] };
    expect(removedKeywords(live, replacement)).toHaveLength(2);
    await expect(
      service.apply(context, binding, live, replacement, false),
    ).rejects.toThrow();
    expect(http.postJson).not.toHaveBeenCalled();
    http.postJson.mockResolvedValue({
      mutateOperationResponses: [
        ...expected,
        ...live.keywords.map((item) => ({
          adGroupCriterionResult: { resourceName: item.resourceName },
        })),
        {
          adGroupCriterionResult: {
            resourceName: `${root}/adGroupCriteria/30~52`,
          },
        },
      ],
    });
    await service.apply(context, binding, live, replacement, true);
    const operations = http.postJson.mock.calls[0][1].mutateOperations;
    expect(operations[4]).toEqual({
      adGroupCriterionOperation: { remove: live.keywords[0].resourceName },
    });
    expect(operations[5]).toEqual({
      adGroupCriterionOperation: { remove: live.keywords[1].resourceName },
    });
  });
  it('keeps headline pins on the same slots and refuses destructive pinned-asset count changes', async () => {
    const pinned = {
      ...live,
      headlineAssets: live.headlines.map((text, i) => ({
        text,
        ...(i === 0 ? { pinnedField: 'HEADLINE_1' } : {}),
      })),
    };
    http.postJson.mockResolvedValue({
      mutateOperationResponses: [
        ...expected,
        {
          adGroupCriterionResult: {
            resourceName: `${root}/adGroupCriteria/30~52`,
          },
        },
      ],
    });
    await service.apply(context, binding, pinned, input, false);
    expect(
      http.postJson.mock.calls[0][1].mutateOperations[3].adOperation.update
        .responsiveSearchAd.headlines[0],
    ).toEqual({ text: input.headlines[0], pinnedField: 'HEADLINE_1' });
    http.postJson.mockClear();
    await expect(
      service.apply(
        context,
        binding,
        pinned,
        { ...input, headlines: [...input.headlines, 'Fourth'] },
        false,
      ),
    ).rejects.toThrow();
    expect(http.postJson).not.toHaveBeenCalled();
    await expect(
      service.apply(
        context,
        binding,
        { ...live, readonlyReason: 'Unsupported mixed keyword types' },
        input,
        false,
      ),
    ).rejects.toThrow();
    expect(http.postJson).not.toHaveBeenCalled();
  });
  it.each(['campaignStatus', 'adGroupStatus', 'adStatus'] as const)(
    'refuses edits when %s is no longer paused',
    async (key) => {
      await expect(
        service.apply(
          context,
          binding,
          { ...live, [key]: 'ENABLED' },
          input,
          false,
        ),
      ).rejects.toThrow();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );
  it('also refuses active keywords and invalid journal resource ownership', async () => {
    expect(
      pausedForEditing({
        ...live,
        keywords: [{ ...live.keywords[0], status: 'ENABLED' }],
      }),
    ).toBe(false);
    await expect(
      service.apply(
        context,
        { ...binding, adResourceName: 'customers/9999999999/adGroupAds/30~40' },
        live,
        input,
        false,
      ),
    ).rejects.toThrow();
    expect(http.postJson).not.toHaveBeenCalled();
  });
  it.each([
    { mutateOperationResponses: [] },
    { mutateOperationResponses: expected },
    { partialFailureError: { code: 3 }, mutateOperationResponses: expected },
  ])(
    'never treats incomplete or partial responses as successful',
    async (response) => {
      http.postJson.mockResolvedValue(response);
      await expect(
        service.apply(context, binding, live, input, false),
      ).rejects.toThrow();
    },
  );
  it('version excludes timestamps and keyword response ordering, includes every mutable field and local revision', () => {
    expect(campaignSnapshotVersion(live)).toBe(
      campaignSnapshotVersion({
        ...live,
        fetchedAt: new Date(0).toISOString(),
        keywords: [...live.keywords].reverse(),
      }),
    );
    for (const change of [
      { adGroupName: 'changed' },
      { headlines: ['changed'] },
      { adStatus: 'ENABLED' },
      { finalUrls: ['https://different.com/'] },
      { cpcBidMicros: '200000000' },
    ]) {
      expect(campaignSnapshotVersion({ ...live, ...change })).not.toBe(
        campaignSnapshotVersion(live),
      );
    }
    expect(campaignSnapshotVersion(live, 1)).not.toBe(
      campaignSnapshotVersion(live, 0),
    );
  });
});
