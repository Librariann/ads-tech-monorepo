import { AdAccount } from '../../../database/entities/advertising.entity';
import { GoogleAdsCampaignCreation } from '../../../database/entities/google-ads-campaign-creation.entity';
import { GoogleAdsClient } from '../../client/google-ads.client';
import { GoogleAdsCampaignProviderService } from '../provider.service';

describe('atomic paused search ad tree', () => {
  const env = { ...process.env };
  const searchAd = {
    adGroupName: 'Group',
    cpcBidMicros: '100000000',
    finalUrl: 'https://example.com/',
    headlines: ['First headline', 'Second headline', 'Third headline'],
    descriptions: ['First description', 'Second description'],
    keywords: ['one', 'two'],
    keywordMatchType: 'EXACT' as const,
  };
  const adResourceName = 'customers/1234567890/adGroupAds/30~40';
  const keywordResourceNames = [
    'customers/1234567890/adGroupCriteria/30~50',
    'customers/1234567890/adGroupCriteria/30~51',
  ];
  const context = {
    account: {
      externalAccountId: '1234567890',
      loginCustomerId: '9876543210',
    } as AdAccount,
    token: 'offline-secret',
    currency: 'KRW',
  };
  const row = {
    requestId: '43e24589-933c-4d87-92ee-76da4479e834',
    name: 'Test',
    dailyBudgetMicros: '1000000000',
    searchAd,
    campaignId: '20',
    adGroupId: '30',
    adResourceName,
    keywordResourceNames,
  } as GoogleAdsCampaignCreation;
  const http = { postJson: jest.fn() };
  let service: GoogleAdsCampaignProviderService;
  const response = () => ({
    mutateOperationResponses: [
      {
        campaignBudgetResult: {
          resourceName: 'customers/1234567890/campaignBudgets/10',
        },
      },
      { campaignResult: { resourceName: 'customers/1234567890/campaigns/20' } },
      { adGroupResult: { resourceName: 'customers/1234567890/adGroups/30' } },
      ...keywordResourceNames.map((resourceName) => ({
        adGroupCriterionResult: { resourceName },
      })),
      { adGroupAdResult: { resourceName: adResourceName } },
    ],
  });
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.GOOGLE_ADS_ALLOW_TEST_ACCOUNTS = 'true';
    jest.resetAllMocks();
    service = new GoogleAdsCampaignProviderService(
      new GoogleAdsClient(
        { get: (_k, fallback) => fallback } as never,
        http as never,
      ),
      {} as never,
    );
  });
  afterAll(() => {
    process.env = env;
  });
  it('atomically creates all dependencies with PAUSED at every level and exact bid/copy', async () => {
    http.postJson.mockResolvedValue(response());
    expect(await service.create(context, row)).toMatchObject({
      campaignId: '20',
      adGroupId: '30',
      adResourceName,
      keywordResourceNames,
    });
    const [url, body] = http.postJson.mock.calls[0];
    expect(url).toContain('/customers/1234567890/googleAds:mutate');
    expect(body.partialFailure).toBe(false);
    expect(body.mutateOperations).toHaveLength(6);
    const creates = body.mutateOperations.map(
      (operation) =>
        (Object.values(operation)[0] as { create: Record<string, unknown> })
          .create,
    );
    expect(creates[1]).toMatchObject({
      resourceName: 'customers/1234567890/campaigns/-2',
      status: 'PAUSED',
    });
    expect(creates[2]).toMatchObject({
      campaign: 'customers/1234567890/campaigns/-2',
      resourceName: 'customers/1234567890/adGroups/-3',
      cpcBidMicros: searchAd.cpcBidMicros,
      status: 'PAUSED',
    });
    for (const create of creates.slice(3))
      expect(create).toMatchObject({
        adGroup: 'customers/1234567890/adGroups/-3',
        status: 'PAUSED',
      });
    expect(creates[5]).toMatchObject({
      ad: {
        finalUrls: [searchAd.finalUrl],
        responsiveSearchAd: {
          headlines: searchAd.headlines.map((text) => ({ text })),
          descriptions: searchAd.descriptions.map((text) => ({ text })),
        },
      },
    });
    expect(JSON.stringify(body)).not.toContain('ENABLED');
  });
  it.each(['missing-ad', 'other-group', 'duplicate-keywords', 'partial'])(
    'never claims success for %s response',
    async (kind) => {
      const body = response();
      if (kind === 'missing-ad') body.mutateOperationResponses.pop();
      if (kind === 'other-group')
        body.mutateOperationResponses[2] = {
          adGroupResult: { resourceName: 'customers/1234567890/adGroups/99' },
        };
      if (kind === 'duplicate-keywords')
        body.mutateOperationResponses[4] = body.mutateOperationResponses[3];
      http.postJson.mockResolvedValue(
        kind === 'partial'
          ? { ...body, partialFailureError: { code: 3 } }
          : body,
      );
      await expect(service.create(context, row)).rejects.toThrow();
    },
  );
  it('reads real scoped metadata and copy instead of echoing the request', async () => {
    http.postJson.mockResolvedValueOnce({
      results: [
        {
          adGroup: {
            id: '30',
            name: 'Group',
            campaign: 'customers/1234567890/campaigns/20',
            status: 'PAUSED',
            cpcBidMicros: searchAd.cpcBidMicros,
          },
          campaign: { status: 'PAUSED' },
        },
      ],
    });
    http.postJson.mockResolvedValueOnce({
      results: [
        {
          adGroupAd: {
            resourceName: adResourceName,
            status: 'PAUSED',
            ad: {
              finalUrls: [searchAd.finalUrl],
              responsiveSearchAd: {
                headlines: searchAd.headlines.map((text) => ({ text })),
                descriptions: searchAd.descriptions.map((text) => ({ text })),
              },
            },
          },
        },
      ],
    });
    http.postJson.mockResolvedValueOnce({
      results: keywordResourceNames.map((resourceName, i) => ({
        adGroupCriterion: {
          resourceName,
          status: 'PAUSED',
          keyword: { text: searchAd.keywords[i], matchType: 'EXACT' },
        },
      })),
    });
    const result = await service.details(context, row);
    expect(result).toMatchObject({
      adGroupStatus: 'PAUSED',
      adStatus: 'PAUSED',
      headlines: searchAd.headlines,
      descriptions: searchAd.descriptions,
    });
    expect(result.keywords.map((item) => item.status)).toEqual([
      'PAUSED',
      'PAUSED',
    ]);
    expect(http.postJson.mock.calls[1][1].query).toContain(
      'ad_group_ad.ad.id = 40',
    );
  });
  it('rejects corrupt journal identifiers before sending a query', async () => {
    await expect(
      service.details(context, { ...row, adGroupId: '30 OR 1=1' }),
    ).rejects.toThrow();
    expect(http.postJson).not.toHaveBeenCalled();
  });
  it('rejects repeated page tokens instead of showing a partial result', async () => {
    http.postJson.mockResolvedValue({
      results: [],
      nextPageToken: 'unexpected',
    });
    await expect(service.details(context, row)).rejects.toThrow();
  });
  it('paginates all query rows, accepts a valid empty result, and never sets pageSize', async () => {
    http.postJson
      .mockResolvedValueOnce({ results: [{ id: '1' }], nextPageToken: 'next' })
      .mockResolvedValueOnce({ results: [{ id: '2' }] });
    expect(
      await service.search(context, 'SELECT ad_group.id FROM ad_group'),
    ).toEqual([{ id: '1' }, { id: '2' }]);
    expect(http.postJson.mock.calls[1][1]).toEqual({
      query: 'SELECT ad_group.id FROM ad_group',
      pageToken: 'next',
    });
    expect(http.postJson.mock.calls[0][1]).not.toHaveProperty('pageSize');
    http.postJson.mockResolvedValueOnce({});
    expect(
      await service.search(context, 'SELECT ad_group.id FROM ad_group'),
    ).toEqual([]);
    http.postJson.mockResolvedValueOnce({ results: 'bad' });
    await expect(
      service.search(context, 'SELECT ad_group.id FROM ad_group'),
    ).rejects.toThrow();
  });
});
