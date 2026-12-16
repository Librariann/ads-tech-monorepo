import {
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AdAccount } from '../../../database/entities/advertising.entity';
import { GoogleAdsCampaignProviderService } from '../../campaigns/provider.service';
import { SearchAdInput } from '../../campaigns/search-ad-input';
import { GoogleAdsClient } from '../../client/google-ads.client';
import { GoogleAdsHttpError } from '../../client/http.service';
import { GoogleAdsAdGroupProviderService } from '../provider.service';

describe('GoogleAdsAdGroupProviderService', () => {
  const customer = '1234567890';
  const root = `customers/${customer}`;
  const context = {
    account: {
      externalAccountId: customer,
      loginCustomerId: '9876543210',
    } as AdAccount,
    token: 'offline-test-token',
    currency: 'KRW',
  };
  const input: SearchAdInput = {
    adGroupName: 'New group',
    cpcBidMicros: '100000000',
    finalUrl: 'https://example.com/',
    headlines: ['First headline', 'Second headline', 'Third headline'],
    descriptions: ['First description', 'Second description'],
    keywords: ['one', 'two'],
    keywordMatchType: 'BROAD',
  };
  const metadata = () => ({
    customer: { id: customer, manager: false },
    campaign: {
      id: '20',
      resourceName: `${root}/campaigns/20`,
      name: 'Existing empty campaign',
      status: 'PAUSED',
      advertisingChannelType: 'SEARCH',
      campaignBudget: `${root}/campaignBudgets/10`,
      biddingStrategyType: 'MANUAL_CPC',
      biddingStrategy: '',
    },
    campaignBudget: {
      resourceName: `${root}/campaignBudgets/10`,
      amountMicros: '9007199254740993',
    },
  });
  const response = (): {
    mutateOperationResponses: Record<string, { resourceName: string }>[];
  } => ({
    mutateOperationResponses: [
      { adGroupResult: { resourceName: `${root}/adGroups/30` } },
      {
        adGroupCriterionResult: {
          resourceName: `${root}/adGroupCriteria/30~50`,
        },
      },
      {
        adGroupCriterionResult: {
          resourceName: `${root}/adGroupCriteria/30~51`,
        },
      },
      { adGroupAdResult: { resourceName: `${root}/adGroupAds/30~40` } },
    ],
  });
  const config = { get: jest.fn() };
  const http = { postJson: jest.fn() };
  const campaigns = {
    assertEnabled: jest.fn(),
    search: jest.fn(),
    prepare: jest.fn(),
    prepareRead: jest.fn(),
  };
  let service: GoogleAdsAdGroupProviderService;
  let live: ReturnType<typeof metadata>;
  let groups: unknown[];
  const code = (value: string) => ({ response: { code: value } });

  beforeEach(() => {
    jest.resetAllMocks();
    live = metadata();
    groups = [];
    config.get.mockImplementation((_key, fallback) => fallback);
    campaigns.search.mockImplementation(async (_context, query: string) =>
      query.includes('FROM campaign ') ? [live] : groups,
    );
    http.postJson.mockResolvedValue(response());
    service = new GoogleAdsAdGroupProviderService(
      new GoogleAdsClient(config as never, http as never),
      campaigns as never,
    );
  });

  it('reads scoped live metadata, returns a stable hash, and does not assert the write gate', async () => {
    campaigns.assertEnabled.mockImplementation(() => {
      throw new ServiceUnavailableException();
    });
    const details = await service.inspect(context, '20');
    expect(details).toEqual({
      campaignId: '20',
      name: live.campaign.name,
      status: 'PAUSED',
      channel: 'SEARCH',
      budgetResourceName: `${root}/campaignBudgets/10`,
      budgetMicros: '9007199254740993',
      version: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect((await service.inspect(context, '20')).version).toBe(
      details.version,
    );
    expect(campaigns.search).toHaveBeenNthCalledWith(
      1,
      context,
      expect.stringContaining('FROM campaign WHERE campaign.id = 20'),
    );
    expect(campaigns.search).toHaveBeenNthCalledWith(
      2,
      context,
      expect.stringContaining(
        "FROM ad_group WHERE campaign.id = 20 AND ad_group.status != 'REMOVED'",
      ),
    );
    expect(campaigns.assertEnabled).not.toHaveBeenCalled();
    expect(campaigns.prepare).not.toHaveBeenCalled();
    expect(campaigns.prepareRead).not.toHaveBeenCalled();
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it.each([
    '',
    '0',
    '-1',
    '01',
    '1.2',
    '20 OR 1=1',
    '20\n',
    '1'.repeat(20),
    null,
    20,
  ])(
    'rejects malformed campaign ID %p before any query or mutation',
    async (id) => {
      await expect(
        service.inspect(context, id as string),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        service.create(context, id as string, input, 'old'),
      ).rejects.toMatchObject({ status: 400 });
      expect(campaigns.search).not.toHaveBeenCalled();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it('accepts a positive 19-digit ID without number coercion', async () => {
    const id = '9999999999999999999';
    live.campaign.id = id;
    live.campaign.resourceName = `${root}/campaigns/${id}`;
    expect((await service.inspect(context, id)).campaignId).toBe(id);
  });

  it.each([
    ['enabled', 'GOOGLE_ADS_PAUSED_REQUIRED'],
    ['removed', 'GOOGLE_ADS_PAUSED_REQUIRED'],
    ['nonsearch', 'GOOGLE_ADS_CAMPAIGN_TYPE_UNSUPPORTED'],
    ['manager', 'GOOGLE_ADS_CAMPAIGN_TYPE_UNSUPPORTED'],
    ['nonempty', 'GOOGLE_ADS_CAMPAIGN_NOT_EMPTY'],
  ])('rejects %s live campaigns before mutation', async (kind, expected) => {
    const { version } = await service.inspect(context, '20');
    if (kind === 'enabled') live.campaign.status = 'ENABLED';
    if (kind === 'removed') live.campaign.status = 'REMOVED';
    if (kind === 'nonsearch') live.campaign.advertisingChannelType = 'DISPLAY';
    if (kind === 'manager') live.customer.manager = true;
    if (kind === 'nonempty') groups = [{ adGroup: { status: 'PAUSED' } }];
    await expect(service.inspect(context, '20')).rejects.toMatchObject(
      code(expected),
    );
    await expect(
      service.create(context, '20', input, version),
    ).rejects.toMatchObject(code(expected));
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it.each([
    'owner',
    'campaign-resource',
    'campaign-id',
    'budget-resource',
    'budget-parent',
    'missing-budget',
    'missing-manager',
    'duplicate',
  ])('rejects malformed/foreign %s metadata before mutation', async (kind) => {
    const { version } = await service.inspect(context, '20');
    if (kind === 'owner') live.customer.id = '1111111111';
    if (kind === 'campaign-resource')
      live.campaign.resourceName = 'customers/1111111111/campaigns/20';
    if (kind === 'campaign-id') live.campaign.id = '21';
    if (kind === 'budget-resource')
      live.campaignBudget.resourceName = `${root}/campaignBudgets/11`;
    if (kind === 'budget-parent') {
      live.campaign.campaignBudget = 'customers/1111111111/campaignBudgets/10';
      live.campaignBudget.resourceName = live.campaign.campaignBudget;
    }
    if (kind === 'missing-budget') delete live.campaignBudget.amountMicros;
    if (kind === 'missing-manager') delete live.customer.manager;
    if (kind === 'duplicate') campaigns.search.mockResolvedValue([live, live]);
    await expect(
      service.create(context, '20', input, version),
    ).rejects.toMatchObject(code('GOOGLE_ADS_SEARCH_AD_DETAILS_UNAVAILABLE'));
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it('returns not found when the campaign is absent', async () => {
    campaigns.search.mockResolvedValue([]);
    await expect(service.inspect(context, '20')).rejects.toMatchObject({
      status: 404,
    });
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it.each(['externalAccountId', 'loginCustomerId'])(
    'validates context %s before query interpolation',
    async (field) => {
      const invalid = {
        ...context,
        account: { ...context.account, [field]: '123/invalid' },
      };
      await expect(service.inspect(invalid, '20')).rejects.toMatchObject(
        code('GOOGLE_ADS_INVALID_ACCOUNT'),
      );
      expect(campaigns.search).not.toHaveBeenCalled();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it.each([
    'name',
    'budget',
    'budget-resource',
    'strategy-type',
    'strategy-resource',
  ])('detects a fresh %s snapshot conflict before writing', async (field) => {
    const { version } = await service.inspect(context, '20');
    if (field === 'name') live.campaign.name = 'Renamed';
    if (field === 'budget')
      live.campaignBudget.amountMicros = '9007199254740994';
    if (field === 'budget-resource') {
      live.campaign.campaignBudget = `${root}/campaignBudgets/11`;
      live.campaignBudget.resourceName = live.campaign.campaignBudget;
    }
    if (field === 'strategy-type')
      live.campaign.biddingStrategyType = 'MAXIMIZE_CLICKS';
    if (field === 'strategy-resource')
      live.campaign.biddingStrategy = `${root}/biddingStrategies/60`;
    await expect(
      service.create(context, '20', input, version),
    ).rejects.toMatchObject(code('GOOGLE_ADS_CAMPAIGN_CHANGED'));
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it('excludes timestamps and provider object property order from the version', async () => {
    const { version } = await service.inspect(context, '20');
    const reordered = {
      fetchedAt: '2099-01-01T00:00:00Z',
      campaignBudget: { ...live.campaignBudget },
      campaign: Object.fromEntries(Object.entries(live.campaign).reverse()),
      customer: live.customer,
    };
    campaigns.search.mockImplementation(async (_context, query: string) =>
      query.includes('FROM campaign ') ? [reordered] : [],
    );
    expect((await service.inspect(context, '20')).version).toBe(version);
  });

  it('checks the enabled gate before reading or mutating', async () => {
    campaigns.assertEnabled.mockImplementation(() => {
      throw new ServiceUnavailableException();
    });
    await expect(service.create(context, '20', input, 'old')).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(campaigns.search).not.toHaveBeenCalled();
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it('creates exactly one atomic PAUSED group, keyword set and RSA with no updates or campaign/budget operations', async () => {
    const { version } = await service.inspect(context, '20');
    campaigns.search.mockClear();
    http.postJson.mockImplementation(async () => {
      expect(campaigns.search).toHaveBeenCalledTimes(2);
      return response();
    });
    expect(await service.create(context, '20', input, version)).toEqual({
      adGroupId: '30',
      adResourceName: `${root}/adGroupAds/30~40`,
      keywordResourceNames: [
        `${root}/adGroupCriteria/30~50`,
        `${root}/adGroupCriteria/30~51`,
      ],
    });
    expect(campaigns.assertEnabled).toHaveBeenCalledTimes(1);
    expect(http.postJson).toHaveBeenCalledTimes(1);
    const group = `${root}/adGroups/-1`;
    expect(http.postJson).toHaveBeenCalledWith(
      `https://googleads.googleapis.com/v25/${root}/googleAds:mutate`,
      {
        partialFailure: false,
        mutateOperations: [
          {
            adGroupOperation: {
              create: {
                resourceName: group,
                name: input.adGroupName,
                campaign: `${root}/campaigns/20`,
                type: 'SEARCH_STANDARD',
                status: 'PAUSED',
                cpcBidMicros: input.cpcBidMicros,
              },
            },
          },
          ...input.keywords.map((text) => ({
            adGroupCriterionOperation: {
              create: {
                adGroup: group,
                status: 'PAUSED',
                keyword: { text, matchType: 'BROAD' },
              },
            },
          })),
          {
            adGroupAdOperation: {
              create: {
                adGroup: group,
                status: 'PAUSED',
                ad: {
                  finalUrls: [input.finalUrl],
                  responsiveSearchAd: {
                    headlines: input.headlines.map((text) => ({ text })),
                    descriptions: input.descriptions.map((text) => ({ text })),
                  },
                },
              },
            },
          },
        ],
      },
      {
        Authorization: `Bearer ${context.token}`,
        'login-customer-id': context.account.loginCustomerId,
      },
    );
    const serialized = JSON.stringify(http.postJson.mock.calls[0][1]);
    for (const forbidden of [
      'campaignOperation',
      'campaignBudgetOperation',
      'update',
      'updateMask',
      'remove',
      'ENABLED',
    ])
      expect(serialized).not.toContain(forbidden);
    expect(campaigns.prepare).not.toHaveBeenCalled();
  });

  it('uses the configured version and omits absent login-customer-id', async () => {
    config.get.mockReturnValue('v26');
    const direct = {
      ...context,
      account: { ...context.account, loginCustomerId: null },
    };
    const { version } = await service.inspect(direct, '20');
    await service.create(direct, '20', input, version);
    expect(http.postJson.mock.calls[0][0]).toContain('/v26/');
    expect(http.postJson.mock.calls[0][2]).toEqual({
      Authorization: `Bearer ${context.token}`,
    });
  });

  it.each(['v25/evil', '25', '', undefined])(
    'rejects invalid API version %p without a write',
    async (value) => {
      config.get.mockReturnValue(value);
      await expect(service.create(context, '20', input, 'old')).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it.each([
    'missing',
    'not-array',
    'truncated',
    'extra',
    'partial',
    'null-entry',
    'wrong-type',
    'extra-type',
    'foreign-group',
    'temporary-group',
    'oversized-id',
    'foreign-ad',
    'ad-parent',
    'keyword-parent',
    'foreign-keyword',
    'duplicate-keywords',
  ])('reports unknown outcome for %s mutation response', async (kind) => {
    const { version } = await service.inspect(context, '20');
    const body = response();
    const results = body.mutateOperationResponses;
    if (kind === 'truncated') results.pop();
    if (kind === 'extra') results.push(results[0]);
    if (kind === 'null-entry') results[1] = null;
    if (kind === 'wrong-type') results[1] = results[0];
    if (kind === 'extra-type') results[0] = { ...results[0], ...results[1] };
    if (kind === 'foreign-group')
      results[0].adGroupResult.resourceName =
        'customers/1111111111/adGroups/30';
    if (kind === 'temporary-group')
      results[0].adGroupResult.resourceName = `${root}/adGroups/-1`;
    if (kind === 'oversized-id')
      results[0].adGroupResult.resourceName = `${root}/adGroups/${'1'.repeat(
        20,
      )}`;
    if (kind === 'foreign-ad')
      results[3].adGroupAdResult.resourceName =
        'customers/1111111111/adGroupAds/30~40';
    if (kind === 'ad-parent')
      results[3].adGroupAdResult.resourceName = `${root}/adGroupAds/31~40`;
    if (kind === 'keyword-parent')
      results[1].adGroupCriterionResult.resourceName = `${root}/adGroupCriteria/31~50`;
    if (kind === 'foreign-keyword')
      results[1].adGroupCriterionResult.resourceName =
        'customers/1111111111/adGroupCriteria/30~50';
    if (kind === 'duplicate-keywords') results[2] = results[1];
    http.postJson.mockResolvedValue(
      kind === 'missing'
        ? {}
        : kind === 'not-array'
        ? { mutateOperationResponses: {} }
        : kind === 'partial'
        ? { ...body, partialFailureError: { code: 3 } }
        : body,
    );
    await expect(
      service.create(context, '20', input, version),
    ).rejects.toMatchObject(code('GOOGLE_ADS_AD_GROUP_RESULT_UNKNOWN'));
    expect(http.postJson).toHaveBeenCalledTimes(1);
  });

  it.each([
    new GoogleAdsHttpError(400, { error: 'definitive rejection' }),
    new BadGatewayException({ code: 'GOOGLE_ADS_UPSTREAM_UNAVAILABLE' }),
  ])(
    'preserves upstream failure classification without retries',
    async (error) => {
      const { version } = await service.inspect(context, '20');
      http.postJson.mockRejectedValue(error);
      await expect(service.create(context, '20', input, version)).rejects.toBe(
        error,
      );
      expect(http.postJson).toHaveBeenCalledTimes(1);
    },
  );

  it('finds a nonremoved group on a later page through campaigns.search', async () => {
    const { version } = await service.inspect(context, '20');
    const readHttp = {
      postJson: jest
        .fn()
        .mockResolvedValueOnce({
          results: [live],
          nextPageToken: 'campaign-next',
        })
        .mockResolvedValueOnce({ results: [] })
        .mockResolvedValueOnce({ results: [], nextPageToken: 'groups-next' })
        .mockResolvedValueOnce({
          results: [
            {
              adGroup: {
                resourceName: `${root}/adGroups/99`,
                campaign: `${root}/campaigns/20`,
                status: 'PAUSED',
              },
            },
          ],
        }),
    };
    const paginated = new GoogleAdsCampaignProviderService(
      new GoogleAdsClient(config as never, readHttp as never),
      {} as never,
    );
    campaigns.search.mockImplementation(paginated.search.bind(paginated));
    await expect(
      service.create(context, '20', input, version),
    ).rejects.toMatchObject(code('GOOGLE_ADS_CAMPAIGN_NOT_EMPTY'));
    expect(readHttp.postJson).toHaveBeenCalledTimes(4);
    expect(readHttp.postJson.mock.calls[1][1].pageToken).toBe('campaign-next');
    expect(readHttp.postJson.mock.calls[3][1]).toEqual({
      query: readHttp.postJson.mock.calls[2][1].query,
      pageToken: 'groups-next',
    });
    expect(
      readHttp.postJson.mock.calls.every(([url]) =>
        url.endsWith('/googleAds:search'),
      ),
    ).toBe(true);
    expect(http.postJson).not.toHaveBeenCalled();
  });
});
