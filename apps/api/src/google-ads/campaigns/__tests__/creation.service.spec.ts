import { ConflictException, NotFoundException } from '@nestjs/common';
import { AdAccount } from '../../../database/entities/advertising.entity';
import { AdAccountStatus, AdPlatform } from '../../../database/entities/enums';
import { GoogleAdsCampaignCreation } from '../../../database/entities/google-ads-campaign-creation.entity';
import { Workspace } from '../../../database/entities/workspace.entity';
import {
  campaignRequestHash,
  GoogleAdsCampaignCreationService,
} from '../creation.service';
import { createHash } from 'crypto';
import { GoogleAdsHttpError } from '../../client/http.service';

describe('durable paused campaign creation', () => {
  const searchAd = {
    adGroupName: 'Group',
    cpcBidMicros: '100000000',
    finalUrl: 'https://example.com/',
    headlines: ['First headline', 'Second headline', 'Third headline'],
    descriptions: ['First description', 'Second description'],
    keywords: ['one', 'two'],
    keywordMatchType: 'EXACT' as const,
  };
  const input = {
    requestId: '43e24589-933c-4d87-92ee-76da4479e834',
    accountId: '3',
    name: 'Test',
    dailyBudgetMicros: '1000000000',
  };
  let rows: GoogleAdsCampaignCreation[];
  let transactionTail: Promise<unknown>;
  let inTransaction: boolean;
  let failUpdate: boolean;
  let account: AdAccount;
  const repository = {
    findOne: jest.fn(
      async ({ where }) =>
        rows.find(
          (row) =>
            (!where.workspaceId || where.workspaceId === row.workspaceId) &&
            (!where.id || where.id === row.id) &&
            (!where.requestId || where.requestId === row.requestId) &&
            (!where.accountId || where.accountId === row.accountId) &&
            (!where.status || where.status.value.includes(row.status)),
        ) ?? null,
    ),
    findOneOrFail: jest.fn(async (options) => {
      const row = await repository.findOne(options);
      if (!row) throw new Error('Missing row');
      return row;
    }),
    create: jest.fn((value) => value),
    save: jest.fn(async (row) => {
      const saved = {
        ...row,
        id: String(rows.length + 1),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(saved);
      return saved;
    }),
    update: jest.fn(async ({ id }, changes) => {
      if (failUpdate) throw new Error('DB unavailable');
      Object.assign(
        rows.find((row) => row.id === id),
        changes,
      );
      return { affected: 1 };
    }),
  };
  const accounts = {
    findOne: jest.fn(async ({ where }) =>
      where.workspaceId === account.workspaceId && where.id === account.id
        ? account
        : null,
    ),
  };
  const manager = {
    findOne: jest.fn(async (entity, options) =>
      entity === Workspace
        ? { id: options.where.id }
        : accounts.findOne(options),
    ),
    getRepository: jest.fn(() => repository),
  };
  const source = {
    transaction: jest.fn((callback) => {
      const running = transactionTail.then(async () => {
        inTransaction = true;
        try {
          return await callback(manager);
        } finally {
          inTransaction = false;
        }
      });
      transactionTail = running.catch(() => undefined);
      return running;
    }),
  };
  const entitlement = { check: jest.fn() };
  const provider = {
    assertEnabled: jest.fn(),
    prepare: jest.fn(),
    create: jest.fn(),
  };
  let service: GoogleAdsCampaignCreationService;
  beforeEach(() => {
    jest.clearAllMocks();
    rows = [];
    transactionTail = Promise.resolve();
    inTransaction = false;
    failUpdate = false;
    account = {
      id: '3',
      workspaceId: '1',
      externalAccountId: '1234567890',
      connectionId: '6',
      currency: 'KRW',
    } as AdAccount;
    entitlement.check.mockReset().mockResolvedValue({});
    provider.assertEnabled.mockReset();
    provider.prepare.mockReset().mockImplementation(async () => ({
      account,
      currency: 'KRW',
      token: 'private',
    }));
    provider.create.mockReset().mockImplementation(async () => {
      expect(inTransaction).toBe(false);
      expect(rows[0].status).toBe('creating');
      return {
        campaignId: '20',
        budgetResourceName: 'customers/1234567890/campaignBudgets/10',
      };
    });
    service = new GoogleAdsCampaignCreationService(
      source as never,
      entitlement as never,
      provider as never,
      accounts as never,
      repository as never,
    );
  });
  it('reserves then writes once outside DB transaction and redacts journal internals', async () => {
    const result = await service.create('1', '2', input);
    expect(result).toMatchObject({
      status: 'created',
      campaignId: '20',
      dailyBudgetMicros: input.dailyBudgetMicros,
    });
    expect(result).not.toHaveProperty('requestHash');
    expect(result).not.toHaveProperty('token');
    expect(manager.findOne).toHaveBeenCalledWith(
      Workspace,
      expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
    );
    expect(manager.findOne).toHaveBeenCalledWith(
      AdAccount,
      expect.objectContaining({
        lock: { mode: 'pessimistic_write' },
        where: {
          id: '3',
          workspaceId: '1',
          status: AdAccountStatus.ACTIVE,
          platform: AdPlatform.GOOGLE_ADS,
        },
      }),
    );
  });

  it('preserves the legacy request hash and includes every new asset in the new hash', () => {
    const hash = createHash('sha256')
      .update(
        JSON.stringify({
          accountId: input.accountId,
          name: input.name,
          dailyBudgetMicros: input.dailyBudgetMicros,
        }),
      )
      .digest('hex');
    expect(campaignRequestHash(input)).toBe(hash);
    expect(campaignRequestHash({ ...input, searchAd })).not.toBe(hash);
    expect(campaignRequestHash({ ...input, searchAd })).not.toBe(
      campaignRequestHash({
        ...input,
        searchAd: { ...searchAd, keywords: ['different'] },
      }),
    );
  });
  it('reserves the complete input durably and refuses modified assets on replay', async () => {
    const result = await service.create('1', '2', { ...input, searchAd });
    expect(result.searchAd).toEqual(searchAd);
    expect(rows[0].searchAd).toEqual(searchAd);
    await expect(
      service.create('1', '2', {
        ...input,
        searchAd: { ...searchAd, finalUrl: 'https://other.example.com/' },
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(provider.create).toHaveBeenCalledTimes(1);
  });
  it('rejects invalid nested content before any account or provider work', async () => {
    await expect(
      service.create('1', '2', {
        ...input,
        searchAd: { ...searchAd, headlines: ['only one'] },
      }),
    ).rejects.toThrow();
    expect(provider.prepare).not.toHaveBeenCalled();
    expect(provider.create).not.toHaveBeenCalled();
  });
  it('returns the same result for concurrent identical requests without duplicate mutation', async () => {
    await Promise.all(
      Array.from({ length: 8 }, () => service.create('1', '2', input)),
    );
    expect(rows).toHaveLength(1);
    expect(provider.create).toHaveBeenCalledTimes(1);
    const replay = await service.create('1', '2', input);
    expect(replay.status).toBe('created');
    expect(provider.create).toHaveBeenCalledTimes(1);
  });
  it('rejects the same request ID reused for a different budget or account', async () => {
    await service.create('1', '2', input);
    await expect(
      service.create('1', '2', { ...input, dailyBudgetMicros: '2000000000' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.create('1', '2', { ...input, accountId: '4' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(provider.create).toHaveBeenCalledTimes(1);
  });
  it('does not retry an ambiguous timeout and blocks new keys for that account', async () => {
    provider.create.mockRejectedValueOnce(new Error('upstream-secret-timeout'));
    expect(await service.create('1', '2', input)).toMatchObject({
      status: 'unknown',
      errorCode: 'GOOGLE_ADS_CAMPAIGN_RESULT_UNKNOWN',
    });
    expect((await service.create('1', '2', input)).status).toBe('unknown');
    await expect(
      service.create('1', '2', {
        ...input,
        requestId: 'e359c804-5ddf-4e3b-ae45-aa0722863ab2',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(provider.create).toHaveBeenCalledTimes(1);
  });
  it('leaves a blocking durable reservation when the success response cannot be persisted', async () => {
    failUpdate = true;
    expect(await service.create('1', '2', input)).toMatchObject({
      status: 'unknown',
      campaignId: '20',
    });
    expect(rows[0].status).toBe('creating');
    await service.create('1', '2', input);
    expect(provider.create).toHaveBeenCalledTimes(1);
  });
  it('keeps known rejection failed and replayable, without leaking Google error details', async () => {
    provider.create.mockRejectedValueOnce(
      new GoogleAdsHttpError(400, { privateToken: 'never expose' }),
    );
    const result = await service.create('1', '2', input);
    expect(result).toMatchObject({
      status: 'failed',
      errorCode: 'GOOGLE_ADS_CAMPAIGN_REJECTED',
    });
    expect(JSON.stringify(result)).not.toContain('never expose');
    await service.create('1', '2', input);
    expect(provider.create).toHaveBeenCalledTimes(1);
  });
  it('checks current subscription before any external write and reserves nothing on preflight rejection', async () => {
    entitlement.check.mockRejectedValueOnce(new Error('inactive subscription'));
    await expect(service.create('1', '2', input)).rejects.toThrow();
    expect(provider.prepare).not.toHaveBeenCalled();
    expect(provider.create).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);
  });
  it('never permits an account from another workspace and scopes request lookups', async () => {
    await expect(service.create('9', '2', input)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(provider.prepare).not.toHaveBeenCalled();
    await service.create('1', '2', input);
    await expect(service.get('9', input.requestId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
