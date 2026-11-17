import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { FindOperator } from 'typeorm';
import { AdAccount } from '../database/entities/advertising.entity';
import { AdAccountStatus, AdPlatform } from '../database/entities/enums';
import { GoogleAdsCampaignCreation } from '../database/entities/google-ads-campaign-creation.entity';
import { GoogleAdsCampaignUpdate } from '../database/entities/google-ads-campaign-update.entity';
import { GoogleAdsManagedAd } from '../database/entities/google-ads-managed-ad.entity';
import { Workspace } from '../database/entities/workspace.entity';
import { UpdateGoogleAdsCampaignDto } from './dto/update-google-ads-campaign.dto';
import { LiveCampaignDetails } from './google-ads-campaign-edit-provider.service';
import { GoogleAdsCampaignManagementService } from './google-ads-campaign-management.service';
import { GoogleAdsHttpError } from './google-ads-http.service';

describe('durable managed Google Ads bindings and updates', () => {
  const searchAd = {
    adGroupName: 'Group',
    cpcBidMicros: '100000000',
    finalUrl: 'https://example.com/',
    headlines: ['First headline', 'Second headline', 'Third headline'],
    descriptions: ['First description', 'Second description'],
    keywords: ['one'],
    keywordMatchType: 'EXACT' as const,
  };
  const creationRequestId = '43e24589-933c-4d87-92ee-76da4479e834';
  const requestId = 'e359c804-5ddf-4e3b-ae45-aa0722863ab2';
  let account: AdAccount;
  let creations: GoogleAdsCampaignCreation[];
  let managedAds: GoogleAdsManagedAd[];
  let updates: GoogleAdsCampaignUpdate[];
  let live: LiveCampaignDetails;
  const transactionState = new AsyncLocalStorage<boolean>();
  let tail: Promise<unknown>;
  let failFinalization: boolean;
  let service: GoogleAdsCampaignManagementService;

  const rows = (entity: unknown): any[] =>
    entity === AdAccount
      ? [account]
      : entity === GoogleAdsCampaignCreation
      ? creations
      : entity === GoogleAdsManagedAd
      ? managedAds
      : updates;
  const matchesValue = (value: unknown, expected: unknown): boolean => {
    if (expected instanceof FindOperator) {
      if (expected.type === 'in') return expected.value.includes(value);
      if (expected.type === 'isNull') return value == null;
      if (expected.type === 'not')
        return !matchesValue(value, expected.child ?? expected.value);
      throw new Error(`Unsupported test operator: ${expected.type}`);
    }
    return value === expected;
  };
  const matches = (row: any, where: any): boolean =>
    Array.isArray(where)
      ? where.some((item) => matches(row, item))
      : Object.entries(where).every(([key, value]) => {
          if (key === 'account')
            return row.accountId === account.id && matches(account, value);
          if (key === 'creation') {
            const creation = creations.find(
              (item) => item.id === row.creationId,
            );
            return !!creation && matches(creation, value);
          }
          return matchesValue(row[key], value);
        });
  const repository = (entity: unknown) => {
    const repo = {
      find: jest.fn(async ({ where }) =>
        rows(entity)
          .filter((row) => matches(row, where))
          .map((row) => ({ ...row })),
      ),
      findOne: jest.fn(async ({ where }) => {
        const row = rows(entity).find((item) => matches(item, where));
        return row ? { ...row } : null;
      }),
      findOneOrFail: jest.fn(async (options) => {
        const row = await repo.findOne(options);
        if (!row) throw new Error('Missing fixture row');
        return row;
      }),
      create: jest.fn((value) => ({ ...value })),
      save: jest.fn(async (value) => {
        const row = {
          ...value,
          id: String(rows(entity).length + 1),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        rows(entity).push(row);
        return { ...row };
      }),
      update: jest.fn(async (where, changes) => {
        const row = rows(entity).find((item) => matches(item, where));
        if (!row) return { affected: 0 };
        Object.assign(row, changes);
        return { affected: 1 };
      }),
    };
    return repo;
  };
  const accountsRepo = repository(AdAccount);
  const creationsRepo = repository(GoogleAdsCampaignCreation);
  const managedRepo = repository(GoogleAdsManagedAd);
  const updatesRepo = repository(GoogleAdsCampaignUpdate);
  const getRepository = (entity: unknown) =>
    entity === AdAccount
      ? accountsRepo
      : entity === GoogleAdsCampaignCreation
      ? creationsRepo
      : entity === GoogleAdsManagedAd
      ? managedRepo
      : updatesRepo;
  const manager = {
    getRepository: jest.fn(getRepository),
    findOne: jest.fn((entity, options) =>
      getRepository(entity).findOne(options),
    ),
    findOneOrFail: jest.fn((entity, options) =>
      entity === Workspace
        ? Promise.resolve({ id: options.where.id })
        : getRepository(entity).findOneOrFail(options),
    ),
    update: jest.fn((entity, where, changes) => {
      if (failFinalization) throw new Error('DB unavailable');
      return getRepository(entity).update(where, changes);
    }),
  };
  const source = {
    transaction: jest.fn((callback) => {
      const running = tail.then(() =>
        transactionState.run(true, async () => {
          const snapshot = [creations, managedAds, updates].map((table) =>
            table.map((row) => ({ ...row })),
          );
          try {
            return await callback(manager);
          } catch (error) {
            [creations, managedAds, updates] = snapshot as [
              GoogleAdsCampaignCreation[],
              GoogleAdsManagedAd[],
              GoogleAdsCampaignUpdate[],
            ];
            throw error;
          }
        }),
      );
      tail = running.catch(() => undefined);
      return running;
    }),
  };
  const entitlement = { check: jest.fn() };
  const provider = {
    assertEnabled: jest.fn(),
    prepare: jest.fn(),
    prepareRead: jest.fn(),
    details: jest.fn(),
  };
  const editor = { apply: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    tail = Promise.resolve();
    failFinalization = false;
    account = {
      id: '3',
      workspaceId: '1',
      platform: AdPlatform.GOOGLE_ADS,
      status: AdAccountStatus.ACTIVE,
      externalAccountId: '1234567890',
      connectionId: '6',
      currency: 'KRW',
    } as AdAccount;
    creations = [
      {
        id: '1',
        workspaceId: '1',
        accountId: '3',
        customerId: account.externalAccountId,
        requestId: creationRequestId,
        status: 'created',
        name: 'Campaign',
        currency: 'KRW',
        campaignId: '20',
        adGroupId: '500',
        adResourceName: 'customers/1234567890/adGroupAds/500~600',
        searchAd,
        keywordResourceNames: ['customers/1234567890/adGroupCriteria/500~999'],
        currentKeywordResourceNames: [
          'customers/1234567890/adGroupCriteria/500~998',
        ],
        managementRevision: 0,
      } as GoogleAdsCampaignCreation,
    ];
    managedAds = [];
    updates = [];
    live = {
      campaignId: '20',
      adGroupId: '500',
      adGroupName: 'Group',
      campaignStatus: 'PAUSED',
      adGroupStatus: 'PAUSED',
      adStatus: 'PAUSED',
      adResourceName: creations[0].adResourceName,
      finalUrls: [searchAd.finalUrl],
      headlines: searchAd.headlines,
      descriptions: searchAd.descriptions,
      cpcBidMicros: searchAd.cpcBidMicros,
      keywords: [
        {
          text: 'one',
          matchType: 'EXACT',
          status: 'PAUSED',
          resourceName: 'customers/1234567890/adGroupCriteria/500~700',
        },
      ],
      fetchedAt: '2026-11-02T00:00:00Z',
    };
    const prepare = async (selected: AdAccount) => {
      expect(transactionState.getStore()).not.toBe(true);
      return { account: selected, currency: 'KRW', token: 'private-token' };
    };
    provider.assertEnabled.mockReset();
    provider.prepare.mockReset().mockImplementation(prepare);
    provider.prepareRead.mockReset().mockImplementation(prepare);
    provider.details
      .mockReset()
      .mockImplementation(async (_context, target) => {
        expect(transactionState.getStore()).not.toBe(true);
        return {
          ...live,
          campaignId: target.campaignId,
          adGroupId: target.adGroupId,
          adResourceName: target.adResourceName,
        };
      });
    entitlement.check.mockReset().mockResolvedValue({});
    editor.apply
      .mockReset()
      .mockImplementation(async (_context, _target, _before, desired) => {
        expect(transactionState.getStore()).not.toBe(true);
        expect(updates.some((row) => row.status === 'applying')).toBe(true);
        live = { ...live, adGroupName: desired.adGroupName };
        return {
          keywordResourceNames: live.keywords.map((item) => item.resourceName),
        };
      });
    service = new GoogleAdsCampaignManagementService(
      source as never,
      entitlement as never,
      provider as never,
      editor as never,
      accountsRepo as never,
      creationsRepo as never,
      updatesRepo as never,
      managedRepo as never,
    );
  });

  const register = (ad = '601', group = '500') =>
    service.registerExternal(
      '1',
      { ...account },
      '20',
      'External',
      group,
      `customers/${account.externalAccountId}/adGroupAds/${group}~${ad}`,
    );
  const inputFor = async (
    id = creationRequestId,
  ): Promise<UpdateGoogleAdsCampaignDto> => ({
    requestId,
    version: (await service.get('1', id)).version,
    keywordRemovalConsent: false,
    searchAd: { ...searchAd, adGroupName: 'Edited group' },
  });

  it('reuses an exactly matching completed search-ad creation without fabricating creation rows', async () => {
    const result = await register('600');
    expect(result).toEqual({
      creationRequestId,
      accountId: '3',
      customerId: account.externalAccountId,
      campaignId: '20',
      adGroupId: '500',
      name: 'Campaign',
      currency: 'KRW',
    });
    expect(managedAds).toHaveLength(0);
    expect(creationsRepo.save).not.toHaveBeenCalled();
    expect(provider.prepareRead).not.toHaveBeenCalled();
    expect(provider.prepare).not.toHaveBeenCalled();
  });

  it.each([
    { accountId: '8' },
    { customerId: '9999999999' },
    { campaignId: '21' },
    { adGroupId: '501' },
    { adResourceName: 'customers/1234567890/adGroupAds/500~602' },
    { workspaceId: '9' },
    { status: 'unknown' },
    { searchAd: null },
  ])(
    'does not reuse a creation with a different binding component: %p',
    async (change) => {
      Object.assign(creations[0], change);
      const result = await register('600');
      expect(result.creationRequestId).not.toBe(creationRequestId);
      expect(managedAds).toHaveLength(1);
      expect(creations).toHaveLength(1);
    },
  );

  it('returns one stable UUIDv4 binding for concurrent discoveries and preserves its revision', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () => register()),
    );
    expect(new Set(results.map((row) => row.creationRequestId)).size).toBe(1);
    expect(results[0].creationRequestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(managedAds).toHaveLength(1);
    managedAds[0].managementRevision = 4;
    expect(await register()).toEqual(results[0]);
    expect(managedAds[0].managementRevision).toBe(4);
    expect(creations).toHaveLength(1);
    expect(manager.findOneOrFail).toHaveBeenCalledWith(
      Workspace,
      expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
    );
  });

  it('rejects mismatched customer/group resources before persisting a binding', async () => {
    await expect(
      service.registerExternal(
        '1',
        account,
        '20',
        'Name',
        '501',
        'customers/1234567890/adGroupAds/500~601',
      ),
    ).rejects.toThrow();
    expect(source.transaction).not.toHaveBeenCalled();
  });

  it('rejects foreign workspace registration and a stale account after hierarchy validation', async () => {
    await expect(
      service.registerExternal(
        '9',
        account,
        '20',
        'Name',
        '500',
        'customers/1234567890/adGroupAds/500~601',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    const validated = { ...account };
    account.externalAccountId = '9999999999';
    await expect(
      service.registerExternal(
        '1',
        validated,
        '20',
        'Name',
        '500',
        'customers/1234567890/adGroupAds/500~601',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(managedAds).toHaveLength(0);
  });

  it('lists both binding types using the existing managed-campaign response shape', async () => {
    const external = await register();
    const result = await service.list('1');
    expect(result.items).toHaveLength(2);
    expect(result.items).toContainEqual(external);
    expect(result.items[0].creationRequestId).toBe(creationRequestId);
    expect((await service.list('9')).items).toEqual([]);
  });

  it('reads externally created ads through prepareRead with no historical keyword dependencies', async () => {
    const external = await register();
    const result = await service.get('1', external.creationRequestId);
    expect(result.canEdit).toBe(true);
    expect(result.details.keywords).toEqual(live.keywords);
    expect(provider.prepareRead).toHaveBeenCalledTimes(1);
    expect(provider.prepare).not.toHaveBeenCalled();
    expect(provider.details).toHaveBeenCalledWith(expect.anything(), {
      campaignId: '20',
      adGroupId: '500',
      adResourceName: managedAds[0].adResourceName,
      keywordResourceNames: [],
    });
    expect(JSON.stringify(result)).not.toContain('private-token');
    await service.get('1', creationRequestId);
    expect(provider.details.mock.calls[1][1].keywordResourceNames).toEqual([]);
  });

  it.each([
    { workspaceId: '9' },
    { externalAccountId: '9999999999' },
    { status: AdAccountStatus.DISCONNECTED },
    { platform: AdPlatform.META_ADS },
  ])(
    'reauthorizes external GETs on every read after account drift: %p',
    async (change) => {
      const external = await register();
      await service.get('1', external.creationRequestId);
      Object.assign(account, change);
      await expect(
        service.get('1', external.creationRequestId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(provider.prepareRead).toHaveBeenCalledTimes(1);
    },
  );

  it('isolates external bindings and update request lookups by workspace', async () => {
    const external = await register();
    await expect(
      service.get('9', external.creationRequestId),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.update('9', '2', external.creationRequestId, {
        requestId,
        version: '0'.repeat(64),
        searchAd,
        keywordRemovalConsent: false,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    const input = await inputFor(external.creationRequestId);
    await service.update('1', '2', external.creationRequestId, input);
    await expect(
      service.getUpdate('9', input.requestId),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each(['creation', 'external'])(
    'journals %s edits, preserves creation inputs, and replays without Google calls',
    async (kind) => {
      const id =
        kind === 'creation'
          ? creationRequestId
          : (await register()).creationRequestId;
      const immutable = JSON.stringify(creations[0].searchAd);
      const originalKeywords = [...creations[0].keywordResourceNames];
      const input = await inputFor(id);
      expect(await service.update('1', '2', id, input)).toMatchObject({
        status: 'applied',
        creationRequestId: id,
      });
      expect(updates[0]).toMatchObject({
        creationId: kind === 'creation' ? '1' : null,
        managedAdId: kind === 'external' ? '1' : null,
        groupKey: '1:1234567890:500',
      });
      const row = kind === 'creation' ? creations[0] : managedAds[0];
      expect(row.managementRevision).toBe(1);
      expect(JSON.stringify(creations[0].searchAd)).toBe(immutable);
      expect(creations[0].keywordResourceNames).toEqual(originalKeywords);
      expect(provider.prepare).toHaveBeenCalledTimes(2);
      expect(editor.apply).toHaveBeenCalledTimes(1);
      expect(await service.update('1', '2', id, input)).toMatchObject({
        status: 'applied',
      });
      expect(provider.prepare).toHaveBeenCalledTimes(2);
      expect(editor.apply).toHaveBeenCalledTimes(1);
      const result = await service.getUpdate('1', requestId);
      expect(result).not.toHaveProperty('requestHash');
      expect(result).not.toHaveProperty('managedAdId');
    },
  );

  it('retains the write feature gate before replay or any account/provider work', async () => {
    provider.assertEnabled.mockImplementationOnce(() => {
      throw new ForbiddenException();
    });
    await expect(
      service.update('1', '2', creationRequestId, {
        requestId,
        version: '0'.repeat(64),
        searchAd,
        keywordRemovalConsent: false,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(updatesRepo.findOne).not.toHaveBeenCalled();
    expect(provider.prepare).not.toHaveBeenCalled();
  });

  it('rejects writes to live non-test accounts even when GET succeeds', async () => {
    const external = await register();
    const input = await inputFor(external.creationRequestId);
    provider.prepare.mockRejectedValueOnce(
      new ForbiddenException({ code: 'GOOGLE_ADS_TEST_ACCOUNT_REQUIRED' }),
    );
    await expect(
      service.update('1', '2', external.creationRequestId, input),
    ).rejects.toThrow();
    expect(updates).toHaveLength(0);
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it('rechecks test-account eligibility after reservation and fails without writing when it changes', async () => {
    const input = await inputFor();
    provider.prepare
      .mockImplementationOnce(async () => ({ account, currency: 'KRW' }))
      .mockRejectedValueOnce(
        new ForbiddenException({ code: 'GOOGLE_ADS_TEST_ACCOUNT_REQUIRED' }),
      );
    expect(
      await service.update('1', '2', creationRequestId, input),
    ).toMatchObject({
      status: 'failed',
      errorCode: 'GOOGLE_ADS_TEST_ACCOUNT_REQUIRED',
    });
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it('makes unsupported live formats read-only and refuses edits', async () => {
    live = { ...live, readonlyReason: 'Unsupported assets' };
    const input = await inputFor();
    expect(await service.get('1', creationRequestId)).toMatchObject({
      canEdit: false,
      readonlyReason: 'Unsupported assets',
    });
    await expect(
      service.update('1', '2', creationRequestId, input),
    ).rejects.toMatchObject({
      response: { code: 'GOOGLE_ADS_AD_FORMAT_UNSUPPORTED' },
    });
    expect(updates).toHaveLength(0);
  });

  it('rejects format drift on the fresh pre-write read', async () => {
    const input = await inputFor();
    provider.details
      .mockResolvedValueOnce({ ...live })
      .mockResolvedValueOnce({
        ...live,
        readonlyReason: 'Mixed keyword types',
      });
    expect(
      await service.update('1', '2', creationRequestId, input),
    ).toMatchObject({
      status: 'failed',
      errorCode: 'GOOGLE_ADS_AD_FORMAT_UNSUPPORTED',
    });
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it('rejects stale snapshots before reserving and before writing', async () => {
    const input = await inputFor();
    live = { ...live, cpcBidMicros: '200000000' };
    await expect(
      service.update('1', '2', creationRequestId, input),
    ).rejects.toMatchObject({
      response: { code: 'GOOGLE_ADS_AD_UPDATE_CONFLICT' },
    });
    expect(updates).toHaveLength(0);
    const freshInput = await inputFor();
    provider.details
      .mockResolvedValueOnce({ ...live })
      .mockResolvedValueOnce({ ...live, cpcBidMicros: '300000000' });
    expect(
      await service.update('1', '2', creationRequestId, freshInput),
    ).toMatchObject({
      status: 'failed',
      errorCode: 'GOOGLE_ADS_AD_UPDATE_CONFLICT',
    });
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it('requires consent based on the complete current keyword set', async () => {
    live = {
      ...live,
      keywords: [
        ...live.keywords,
        {
          text: 'externally added',
          matchType: 'EXACT',
          status: 'PAUSED',
          resourceName: 'customers/1234567890/adGroupCriteria/500~701',
        },
      ],
    };
    const input = await inputFor();
    await expect(
      service.update('1', '2', creationRequestId, input),
    ).rejects.toMatchObject({
      response: { code: 'GOOGLE_ADS_KEYWORD_REMOVAL_CONSENT_REQUIRED' },
    });
    expect(updates).toHaveLength(0);
    expect(
      await service.update('1', '2', creationRequestId, {
        ...input,
        keywordRemovalConsent: true,
      }),
    ).toMatchObject({ status: 'applied' });
  });

  it('serializes identical concurrent saves and rejects changed hashes or target IDs', async () => {
    const external = await register();
    const input = await inputFor();
    await Promise.all(
      Array.from({ length: 8 }, () =>
        service.update('1', '2', creationRequestId, input),
      ),
    );
    expect(updates).toHaveLength(1);
    expect(editor.apply).toHaveBeenCalledTimes(1);
    for (const changed of [
      { ...input, version: '0'.repeat(64) },
      { ...input, keywordRemovalConsent: true },
      { ...input, searchAd: { ...input.searchAd, adGroupName: 'Other' } },
    ]) {
      await expect(
        service.update('1', '2', creationRequestId, changed),
      ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_CONFLICT' } });
    }
    await expect(
      service.update('1', '2', external.creationRequestId, input),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_CONFLICT' } });
  });

  it.each(['creation', 'external'])(
    'retains unknown %s edits as a shared sibling group lock, without retry',
    async (kind) => {
      const external = await register();
      const id =
        kind === 'creation' ? creationRequestId : external.creationRequestId;
      const sibling =
        kind === 'creation' ? external.creationRequestId : creationRequestId;
      const input = await inputFor(id);
      editor.apply.mockRejectedValueOnce(
        new Error('timeout with private response'),
      );
      expect(await service.update('1', '2', id, input)).toMatchObject({
        status: 'unknown',
        errorCode: 'GOOGLE_ADS_AD_UPDATE_UNKNOWN',
      });
      expect(await service.update('1', '2', id, input)).toMatchObject({
        status: 'unknown',
      });
      expect(await service.get('1', sibling)).toMatchObject({
        canEdit: false,
        pendingUpdate: null,
        readonlyReason:
          '같은 광고그룹의 다른 광고 수정이 처리 중입니다. 잠시 후 다시 조회해 주세요.',
      });
      expect(await service.get('1', id)).toMatchObject({
        pendingUpdate: { requestId, status: 'unknown' },
      });
      const siblingInput = {
        ...(await inputFor(sibling)),
        requestId: '7c705326-06ef-4c83-9c03-dc79122aba2e',
      };
      await expect(
        service.update('1', '2', sibling, siblingInput),
      ).rejects.toMatchObject({
        response: { code: 'GOOGLE_ADS_AD_UPDATE_PENDING' },
      });
      expect(editor.apply).toHaveBeenCalledTimes(1);
      expect(updates).toHaveLength(1);
    },
  );

  it('blocks sibling reservations while an external update is applying', async () => {
    const external = await register();
    const input = await inputFor(external.creationRequestId);
    let release: () => void;
    let entered: () => void;
    const enteredWrite = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const heldWrite = new Promise<void>((resolve) => {
      release = resolve;
    });
    editor.apply.mockImplementationOnce(async () => {
      expect(transactionState.getStore()).not.toBe(true);
      entered();
      await heldWrite;
      return { keywordResourceNames: [] };
    });
    const first = service.update('1', '2', external.creationRequestId, input);
    await enteredWrite;
    try {
      const siblingInput = {
        ...(await inputFor()),
        requestId: '7c705326-06ef-4c83-9c03-dc79122aba2e',
      };
      await expect(
        service.update('1', '2', creationRequestId, siblingInput),
      ).rejects.toMatchObject({
        response: { code: 'GOOGLE_ADS_AD_UPDATE_PENDING' },
      });
    } finally {
      release();
    }
    expect(await first).toMatchObject({ status: 'applied' });
    expect(editor.apply).toHaveBeenCalledTimes(1);
  });

  it('honors legacy NULL group keys through creation identity for sibling GETs and reservations', async () => {
    const external = await register();
    const input = await inputFor();
    editor.apply.mockRejectedValueOnce(new Error('timeout'));
    await service.update('1', '2', creationRequestId, input);
    updates[0].groupKey = null;
    expect(await service.get('1', creationRequestId)).toMatchObject({
      canEdit: false,
      pendingUpdate: { requestId, status: 'unknown' },
    });
    expect(await service.get('1', external.creationRequestId)).toMatchObject({
      canEdit: false,
      pendingUpdate: null,
      readonlyReason:
        '같은 광고그룹의 다른 광고 수정이 처리 중입니다. 잠시 후 다시 조회해 주세요.',
    });
    const siblingInput = {
      ...(await inputFor(external.creationRequestId)),
      requestId: '7c705326-06ef-4c83-9c03-dc79122aba2e',
    };
    await expect(
      service.update('1', '2', external.creationRequestId, siblingInput),
    ).rejects.toMatchObject({
      response: { code: 'GOOGLE_ADS_AD_UPDATE_PENDING' },
    });
    expect(editor.apply).toHaveBeenCalledTimes(1);
    updates[0].workspaceId = '9';
    expect((await service.get('1', external.creationRequestId)).canEdit).toBe(
      true,
    );
  });

  it('keeps a known rejection replayable and does not block future group edits', async () => {
    const input = await inputFor();
    editor.apply.mockRejectedValueOnce(
      new GoogleAdsHttpError(400, { secret: 'never expose' }),
    );
    expect(
      await service.update('1', '2', creationRequestId, input),
    ).toMatchObject({ status: 'failed' });
    expect(
      await service.update('1', '2', creationRequestId, input),
    ).toMatchObject({ status: 'failed' });
    expect(
      await service.update('1', '2', creationRequestId, {
        ...input,
        requestId: '7c705326-06ef-4c83-9c03-dc79122aba2e',
      }),
    ).toMatchObject({ status: 'applied' });
    expect(editor.apply).toHaveBeenCalledTimes(2);
  });

  it('retains the lock when success cannot be durably finalized', async () => {
    const external = await register();
    const input = await inputFor(external.creationRequestId);
    failFinalization = true;
    expect(
      await service.update('1', '2', external.creationRequestId, input),
    ).toMatchObject({ status: 'unknown' });
    expect(managedAds[0].managementRevision).toBe(0);
    expect((await service.get('1', creationRequestId)).canEdit).toBe(false);
    await service.update('1', '2', external.creationRequestId, input);
    expect(editor.apply).toHaveBeenCalledTimes(1);
  });
});
