import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import { AdAccount } from '../../../database/entities/advertising.entity';
import { AdAccountStatus, AdPlatform } from '../../../database/entities/enums';
import { Workspace } from '../../../database/entities/workspace.entity';
import { GoogleAdsAdGroupCreation } from '../../../database/entities/google-ads-ad-group-creation.entity';
import {
  GoogleAdsAdGroupCreationService,
  adGroupRequestHash,
} from '../creation.service';
import { GoogleAdsHttpError } from '../../client/http.service';

describe('durable paused ad group additions', () => {
  const input = () => ({
    requestId: randomUUID(),
    version: 'a'.repeat(64),
    searchAd: {
      adGroupName: 'New group',
      cpcBidMicros: '100000000',
      finalUrl: 'https://example.com/',
      headlines: ['First headline', 'Second headline', 'Third headline'],
      descriptions: ['First description', 'Second description'],
      keywords: ['one', 'two'],
      keywordMatchType: 'EXACT' as const,
    },
  });
  let rows: GoogleAdsAdGroupCreation[];
  let account: AdAccount;
  let tail: Promise<unknown>;
  const inside = new AsyncLocalStorage<boolean>();
  const matches = (row, where) =>
    Object.entries(where).every(([key, value]) =>
      value instanceof FindOperator
        ? value.value.includes(row[key])
        : row[key] === value,
    );
  const repo = {
    findOne: jest.fn(
      async ({ where }) => rows.find((row) => matches(row, where)) ?? null,
    ),
    findOneOrFail: jest.fn(async ({ where }) => {
      const row = rows.find((row) => matches(row, where));
      if (!row) throw new Error('Missing row');
      return { ...row };
    }),
    create: jest.fn((value) => ({ ...value })),
    save: jest.fn(async (value) => {
      const row = {
        ...value,
        id: String(rows.length + 1),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return { ...row };
    }),
    update: jest.fn(async (where, changes) => {
      const row = rows.find((row) => matches(row, where));
      if (!row) return { affected: 0 };
      Object.assign(row, changes);
      return { affected: 1 };
    }),
  };
  const accounts = {
    findOne: jest.fn(async ({ where }) =>
      matches(account, where) ? { ...account } : null,
    ),
  };
  const manager = {
    getRepository: jest.fn((entity) => {
      expect(entity).toBe(GoogleAdsAdGroupCreation);
      return repo;
    }),
    findOneOrFail: jest.fn(async (entity, options) => {
      expect(entity).toBe(Workspace);
      return { id: options.where.id };
    }),
    findOne: jest.fn(async (entity, options) => {
      expect(entity).toBe(AdAccount);
      return accounts.findOne(options);
    }),
  };
  const source = {
    transaction: jest.fn(async (fn) => {
      const previous = tail;
      let release;
      tail = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await inside.run(true, () => fn(manager));
      } finally {
        release();
      }
    }),
  };
  const entitlement = { check: jest.fn(async () => ({})) };
  const campaigns = {
    assertEnabled: jest.fn(),
    prepare: jest.fn(),
    prepareRead: jest.fn(),
  };
  const provider = { inspect: jest.fn(), create: jest.fn() };
  const management = { registerExternal: jest.fn() };
  let service: GoogleAdsAdGroupCreationService;
  beforeEach(() => {
    jest.clearAllMocks();
    rows = [];
    tail = Promise.resolve();
    account = {
      id: '3',
      workspaceId: '1',
      connectionId: '6',
      externalAccountId: '1234567890',
      currency: 'KRW',
      platform: AdPlatform.GOOGLE_ADS,
      status: AdAccountStatus.ACTIVE,
    } as AdAccount;
    campaigns.assertEnabled.mockImplementation(() => undefined);
    const prepare = async (selected) => {
      expect(inside.getStore()).not.toBe(true);
      return { account: selected, currency: 'KRW', token: 'offline' };
    };
    campaigns.prepare.mockImplementation(prepare);
    campaigns.prepareRead.mockImplementation(prepare);
    provider.inspect.mockImplementation(async () => {
      expect(inside.getStore()).not.toBe(true);
      return { name: 'Existing campaign', version: 'a'.repeat(64) };
    });
    provider.create.mockImplementation(async () => {
      expect(inside.getStore()).not.toBe(true);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('creating');
      return {
        adGroupId: '30',
        adResourceName: 'customers/1234567890/adGroupAds/30~40',
        keywordResourceNames: [
          'customers/1234567890/adGroupCriteria/30~50',
          'customers/1234567890/adGroupCriteria/30~51',
        ],
      };
    });
    management.registerExternal.mockResolvedValue({
      creationRequestId: '12345678-1234-4234-8234-123456789abc',
    });
    repo.update.mockImplementation(async (where, changes) => {
      const row = rows.find((row) => matches(row, where));
      if (!row) return { affected: 0 };
      Object.assign(row, changes);
      return { affected: 1 };
    });
    service = new GoogleAdsAdGroupCreationService(
      source as never,
      entitlement as never,
      campaigns as never,
      provider as never,
      management as never,
      accounts as never,
      repo as never,
    );
  });
  it('prepares read-only scope and journals the exact child-ad intent before one atomic external create', async () => {
    expect(await service.prepare('1', '3', '20')).toMatchObject({
      campaignId: '20',
      campaignName: 'Existing campaign',
      version: 'a'.repeat(64),
    });
    expect(campaigns.prepareRead).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(0);
    const body = input();
    const result = await service.create('1', '2', '3', '20', body);
    expect(result.status).toBe('created');
    expect(result.managementId).toMatch(/^[a-f0-9-]{36}$/);
    expect(result.searchAd).toEqual(body.searchAd);
    expect(result).not.toHaveProperty('dailyBudgetMicros');
    expect(provider.create).toHaveBeenCalledWith(
      expect.anything(),
      '20',
      body.searchAd,
      body.version,
    );
    expect(rows[0]).toMatchObject({
      baseVersion: body.version,
      accountId: '3',
      campaignId: '20',
      status: 'created',
    });
    expect(management.registerExternal).toHaveBeenCalledWith(
      '1',
      expect.objectContaining({ id: '3' }),
      '20',
      'Existing campaign',
      '30',
      result.adResourceName,
    );
    expect(manager.findOneOrFail).toHaveBeenCalledWith(
      Workspace,
      expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
    );
  });
  it('12 duplicate requests share a journal and exactly one provider mutation; identity/payload reuse conflicts', async () => {
    const body = input();
    await Promise.all(
      Array.from({ length: 12 }, () =>
        service.create('1', '2', '3', '20', body),
      ),
    );
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
    for (const [accountId, campaignId, change] of [
      ['3', '21', {}],
      ['4', '20', {}],
      ['3', '20', { searchAd: { ...body.searchAd, adGroupName: 'Other' } }],
    ]) {
      await expect(
        service.create('1', '2', accountId as string, campaignId as string, {
          ...body,
          ...(change as object),
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    }
  });
  it('ambiguous results are durably locked, replay GETs never resend and another key is refused', async () => {
    provider.create.mockRejectedValueOnce(new Error('Connection lost'));
    const body = input();
    expect((await service.create('1', '2', '3', '20', body)).status).toBe(
      'unknown',
    );
    expect((await service.create('1', '2', '3', '20', body)).status).toBe(
      'unknown',
    );
    expect((await service.get('1', body.requestId)).status).toBe('unknown');
    await expect(
      service.create('1', '2', '3', '20', { ...body, requestId: randomUUID() }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(provider.create).toHaveBeenCalledTimes(1);
  });
  it('known Google rejection is failed but never automatically replayed', async () => {
    provider.create.mockRejectedValueOnce(new GoogleAdsHttpError(400, {}));
    const body = input();
    const result = await service.create('1', '2', '3', '20', body);
    expect(result).toMatchObject({
      status: 'failed',
      errorCode: 'GOOGLE_ADS_AD_GROUP_REJECTED',
    });
    expect((await service.create('1', '2', '3', '20', body)).status).toBe(
      'failed',
    );
    expect(provider.create).toHaveBeenCalledTimes(1);
  });
  it('stale, active, nonempty or forbidden preflight states cannot reserve or mutate', async () => {
    await expect(
      service.create('1', '2', '3', '20', {
        ...input(),
        version: 'b'.repeat(64),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    provider.inspect.mockRejectedValueOnce(
      new ConflictException({ code: 'GOOGLE_ADS_CAMPAIGN_NOT_EMPTY' }),
    );
    await expect(
      service.create('1', '2', '3', '20', input()),
    ).rejects.toThrow();
    campaigns.prepare.mockRejectedValueOnce(new ForbiddenException());
    await expect(
      service.create('1', '2', '3', '20', input()),
    ).rejects.toThrow();
    expect(rows).toHaveLength(0);
    expect(provider.create).not.toHaveBeenCalled();
  });
  it('binding or journal failure after a successful provider write remains unknown with known resource IDs', async () => {
    management.registerExternal.mockRejectedValueOnce(
      new Error('DB unavailable'),
    );
    const body = input();
    const result = await service.create('1', '2', '3', '20', body);
    expect(result).toMatchObject({
      status: 'unknown',
      adGroupId: '30',
      managementId: null,
    });
    await service.create('1', '2', '3', '20', body);
    expect(provider.create).toHaveBeenCalledTimes(1);
    rows = [];
    provider.create.mockClear();
    repo.update.mockRejectedValueOnce(new Error('DB unavailable'));
    expect((await service.create('1', '2', '3', '21', input())).status).toBe(
      'unknown',
    );
    expect(rows[0].status).toBe('creating');
  });
  it('workspace/account isolation, valid positive identifiers and the environment gate apply before external work', async () => {
    await expect(service.prepare('2', '3', '20')).rejects.toThrow();
    await expect(
      service.create('1', '2', '3', '20 OR 1=1', input()),
    ).rejects.toThrow();
    await expect(service.get('2', randomUUID())).rejects.toThrow();
    campaigns.assertEnabled.mockImplementationOnce(() => {
      throw new ForbiddenException();
    });
    await expect(
      service.create('1', '2', '3', '20', input()),
    ).rejects.toThrow();
    expect(provider.create).not.toHaveBeenCalled();
  });
  it('hashes normalized content, campaign identity and base snapshot, not client display metadata', () => {
    const body = input();
    expect(adGroupRequestHash('3', '20', body)).toBe(
      adGroupRequestHash('3', '20', {
        ...body,
        searchAd: { ...body.searchAd, adGroupName: ' New group ' },
      }),
    );
    expect(adGroupRequestHash('3', '20', body)).not.toBe(
      adGroupRequestHash('3', '21', body),
    );
    expect(adGroupRequestHash('3', '20', body)).not.toBe(
      adGroupRequestHash('3', '20', { ...body, version: 'b'.repeat(64) }),
    );
  });
});
