import { GoogleAdsCampaignDiscoveryService } from './google-ads-campaign-discovery.service';

describe('live campaign ad discovery', () => {
  const root = 'customers/1234567890';
  const account = {
    id: '3',
    workspaceId: '1',
    externalAccountId: '1234567890',
    currency: 'KRW',
  };
  const accounts = { findOne: jest.fn() };
  const provider = { prepareRead: jest.fn(), search: jest.fn() };
  const management = { registerExternal: jest.fn() };
  const service = new GoogleAdsCampaignDiscoveryService(
    accounts as never,
    provider as never,
    management as never,
  );
  const group = (id: string) => ({
    adGroup: {
      id,
      name: `Group ${id}`,
      status: 'PAUSED',
      type: 'SEARCH_STANDARD',
      campaign: `${root}/campaigns/20`,
      cpcBidMicros: '100000000',
    },
  });
  const ad = (groupId: string, id: string, type = 'RESPONSIVE_SEARCH_AD') => ({
    adGroup: { id: groupId },
    adGroupAd: {
      resourceName: `${root}/adGroupAds/${groupId}~${id}`,
      status: 'PAUSED',
      ad: {
        id,
        type,
        finalUrls: ['https://example.com/'],
        responsiveSearchAd: {
          headlines: ['One', 'Two', 'Three'].map((text) => ({ text })),
          descriptions: ['First description', 'Second description'].map(
            (text) => ({ text }),
          ),
        },
      },
    },
  });
  const keyword = (id: string, negative = false, matchType = 'EXACT') => ({
    adGroup: { id: '30' },
    adGroupCriterion: {
      resourceName: `${root}/adGroupCriteria/30~${id}`,
      status: 'PAUSED',
      negative,
      keyword: { text: negative ? 'Excluded' : 'Keyword', matchType },
    },
  });
  let rows;
  beforeEach(() => {
    jest.resetAllMocks();
    accounts.findOne.mockResolvedValue(account);
    provider.prepareRead.mockResolvedValue({ account, currency: 'KRW' });
    rows = [
      [{ campaign: { id: '20', name: 'External campaign', status: 'PAUSED' } }],
      [group('30'), group('31')],
      [ad('30', '40'), ad('30', '41'), ad('31', '42', 'RESPONSIVE_DISPLAY_AD')],
      [keyword('50'), keyword('51', true)],
    ];
    provider.search.mockImplementation(
      async (_context, query) =>
        rows[
          query.includes('FROM campaign ')
            ? 0
            : query.includes('FROM ad_group ')
            ? 1
            : query.includes('FROM ad_group_ad ')
            ? 2
            : 3
        ],
    );
    management.registerExternal.mockImplementation(
      async (
        _workspace,
        _account,
        campaignId,
        name,
        adGroupId,
        adResourceName,
      ) => ({
        creationRequestId: '12345678-1234-4234-8234-123456789abc',
        accountId: '3',
        customerId: account.externalAccountId,
        campaignId,
        name,
        adGroupId,
        currency: 'KRW',
        adResourceName,
      }),
    );
  });
  it('returns all groups, sibling ads, copy and negative keywords; binds only editable RSA formats', async () => {
    const result = await service.get('1', '3', '20');
    expect(result.adGroups).toHaveLength(2);
    expect(result.adGroups[0].ads).toHaveLength(2);
    expect(result.adGroups[0].keywords).toHaveLength(2);
    expect(result.adGroups[0].keywords[1].negative).toBe(true);
    expect(result.adGroups[0].ads[0].headlines).toEqual([
      'One',
      'Two',
      'Three',
    ]);
    expect(result.adGroups[1].ads[0].management).toBeNull();
    expect(result.adGroups[1].ads[0].unsupportedReason).toContain(
      '반응형 검색광고',
    );
    expect(management.registerExternal).toHaveBeenCalledTimes(2);
    expect(accounts.findOne).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: '3', workspaceId: '1' }),
    });
  });
  it('valid empty groups or campaigns are not provider failures', async () => {
    rows[1] = [];
    rows[2] = [];
    rows[3] = [];
    expect((await service.get('1', '3', '20')).adGroups).toEqual([]);
    rows[1] = [group('30')];
    expect((await service.get('1', '3', '20')).adGroups[0].ads).toEqual([]);
  });
  it('rejects foreign workspace/accounts, injected IDs and mismatched campaign parents before binding', async () => {
    await expect(service.get('1', '3', '20 OR 1=1')).rejects.toThrow();
    expect(provider.search).not.toHaveBeenCalled();
    accounts.findOne.mockResolvedValueOnce(null);
    await expect(service.get('2', '3', '20')).rejects.toThrow();
    rows[1][0].adGroup.campaign = `${root}/campaigns/99`;
    await expect(service.get('1', '3', '20')).rejects.toThrow();
    expect(management.registerExternal).not.toHaveBeenCalled();
  });
  it('does not hide missing parent rows or return a partial provider failure as an empty campaign', async () => {
    rows[2][0].adGroup.id = '999';
    await expect(service.get('1', '3', '20')).rejects.toThrow();
    provider.search.mockRejectedValueOnce(new Error('offline'));
    await expect(service.get('1', '3', '20')).rejects.toThrow('offline');
  });
  it('preserves mixed keywords read-only rather than converting their match types', async () => {
    rows[3].push({
      ...keyword('52', false, 'PHRASE'),
      adGroupCriterion: {
        ...keyword('52', false, 'PHRASE').adGroupCriterion,
        keyword: { text: 'Other', matchType: 'PHRASE' },
      },
    });
    const result = await service.get('1', '3', '20');
    expect(result.adGroups[0].keywords.map((item) => item.matchType)).toEqual([
      'EXACT',
      'EXACT',
      'PHRASE',
    ]);
    expect(result.adGroups[0].ads[0].management).toBeNull();
    expect(result.adGroups[0].ads[0].unsupportedReason).toContain(
      '서로 다른 검색 유형',
    );
    expect(management.registerExternal).not.toHaveBeenCalled();
  });
});
