import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { EntitlementLimitExceededException } from '../../../billing/entitlement-errors';
import {
  AdAccount,
  AdPlatformConnection,
} from '../../../database/entities/advertising.entity';
import {
  AdAccountStatus,
  AdPlatform,
  AdPlatformConnectionStatus,
  EntitlementResource,
} from '../../../database/entities/enums';
import { Workspace } from '../../../database/entities/workspace.entity';
import { MetaAdsConnectionsService } from '../connections.service';

describe('MetaAdsConnectionsService', () => {
  const graph = { getAccount: jest.fn(), listAccounts: jest.fn() };
  const oauth = { withAccessToken: jest.fn() };
  const connections = { find: jest.fn() };
  const accounts = { find: jest.fn() };
  const entitlement = { assertCanConsume: jest.fn(), check: jest.fn() };
  const manager = { findOne: jest.fn(), create: jest.fn(), save: jest.fn() };
  const dataSource = { transaction: jest.fn() };
  const input = { connectionId: '30', externalAccountId: '9007199254740993' };
  const verified = {
    externalAccountId: input.externalAccountId,
    name: 'Verified advertiser',
    currency: 'USD',
    timezone: 'America/Los_Angeles',
    accountStatus: 1,
  };
  let existing: Partial<AdAccount> | null;
  let insideTransaction: boolean;
  let service: MetaAdsConnectionsService;

  beforeEach(() => {
    jest.resetAllMocks();
    existing = null;
    insideTransaction = false;
    oauth.withAccessToken.mockImplementation(
      async (_workspace, _connection, work) => {
        expect(insideTransaction).toBe(false);
        return work('private-access-token');
      },
    );
    graph.getAccount.mockImplementation(async () => {
      expect(insideTransaction).toBe(false);
      return verified;
    });
    manager.findOne.mockImplementation(async (entity) => {
      if (entity === Workspace) return { id: '20' };
      if (entity === AdPlatformConnection) return { id: '30' };
      if (entity === AdAccount) return existing;
      throw new Error('Unexpected entity');
    });
    manager.create.mockImplementation((_entity, value) => ({ ...value }));
    manager.save.mockImplementation(async (value) => ({ id: '50', ...value }));
    dataSource.transaction.mockImplementation(async (work) => {
      insideTransaction = true;
      try {
        return await work(manager);
      } finally {
        insideTransaction = false;
      }
    });
    service = new MetaAdsConnectionsService(
      dataSource as never,
      entitlement as never,
      graph as never,
      oauth as never,
      connections as never,
      accounts as never,
    );
  });

  it('verifies access outside the transaction, then locks the workspace before consuming shared quota', async () => {
    const result = await service.register('20', input);
    expect(oauth.withAccessToken).toHaveBeenCalledWith(
      '20',
      '30',
      expect.any(Function),
    );
    expect(graph.getAccount).toHaveBeenCalledWith(
      'private-access-token',
      input.externalAccountId,
    );
    expect(graph.getAccount.mock.invocationCallOrder[0]).toBeLessThan(
      dataSource.transaction.mock.invocationCallOrder[0],
    );
    expect(manager.findOne).toHaveBeenNthCalledWith(1, Workspace, {
      where: { id: '20' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(manager.findOne).toHaveBeenNthCalledWith(2, AdPlatformConnection, {
      where: {
        id: '30',
        workspaceId: '20',
        platform: AdPlatform.META_ADS,
        status: AdPlatformConnectionStatus.ACTIVE,
      },
      lock: { mode: 'pessimistic_write' },
    });
    expect(manager.findOne).toHaveBeenNthCalledWith(3, AdAccount, {
      where: {
        workspaceId: '20',
        platform: AdPlatform.META_ADS,
        externalAccountId: input.externalAccountId,
      },
    });
    expect(entitlement.assertCanConsume).toHaveBeenCalledWith(
      '20',
      EntitlementResource.AD_ACCOUNTS,
      1,
      manager,
    );
    expect(manager.findOne.mock.invocationCallOrder[2]).toBeLessThan(
      entitlement.assertCanConsume.mock.invocationCallOrder[0],
    );
    expect(
      entitlement.assertCanConsume.mock.invocationCallOrder[0],
    ).toBeLessThan(manager.save.mock.invocationCallOrder[0]);
    expect(result).toEqual({
      id: '50',
      connectionId: '30',
      platform: AdPlatform.META_ADS,
      externalAccountId: input.externalAccountId,
      name: verified.name,
      currency: verified.currency,
      timezone: verified.timezone,
      status: AdAccountStatus.ACTIVE,
    });
  });

  it('uses verified metadata and truncates names to the database limit', async () => {
    graph.getAccount.mockResolvedValue({ ...verified, name: 'x'.repeat(200) });
    const result = await service.register('20', input);
    expect(result.name).toBe('x'.repeat(160));
    expect(result.externalAccountId).toBe(input.externalAccountId);
  });

  it('does not register an account that differs from the requested provider identity', async () => {
    graph.getAccount.mockResolvedValue({
      ...verified,
      externalAccountId: '99',
    });
    await expect(service.register('20', input)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(entitlement.assertCanConsume).not.toHaveBeenCalled();
  });

  it('fails before persistence when token access is unavailable', async () => {
    oauth.withAccessToken.mockRejectedValue(new UnauthorizedException());
    await expect(service.register('20', input)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(graph.getAccount).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it.each([Workspace, AdPlatformConnection])(
    'fails closed if locked %p is unavailable',
    async (missingEntity) => {
      const find = manager.findOne.getMockImplementation();
      manager.findOne.mockImplementation(async (entity) =>
        entity === missingEntity ? null : find(entity),
      );
      await expect(service.register('20', input)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(entitlement.assertCanConsume).not.toHaveBeenCalled();
      expect(manager.save).not.toHaveBeenCalled();
    },
  );

  it.each([AdAccountStatus.ACTIVE, AdAccountStatus.DISABLED])(
    're-registers %s accounts without consuming another quota slot',
    async (status) => {
      existing = {
        id: '51',
        workspaceId: '20',
        externalAccountId: input.externalAccountId,
        connectionId: 'old-connection',
        status,
      };
      const result = await service.register('20', input);
      expect(result).toMatchObject({
        id: '51',
        connectionId: '30',
        status: AdAccountStatus.ACTIVE,
      });
      expect(manager.create).not.toHaveBeenCalled();
      expect(entitlement.assertCanConsume).not.toHaveBeenCalled();
      expect(entitlement.check).toHaveBeenCalledWith(
        '20',
        EntitlementResource.AD_ACCOUNTS,
        0,
        manager,
      );
    },
  );

  it('counts a disconnected account as incremental quota before reactivating', async () => {
    existing = { id: '51', status: AdAccountStatus.DISCONNECTED };
    await service.register('20', input);
    expect(entitlement.assertCanConsume).toHaveBeenCalledWith(
      '20',
      EntitlementResource.AD_ACCOUNTS,
      1,
      manager,
    );
    expect(entitlement.check).not.toHaveBeenCalled();
  });

  it('does not save when the shared cross-platform entitlement is exhausted', async () => {
    const denied = new EntitlementLimitExceededException(
      EntitlementResource.AD_ACCOUNTS,
      1,
      1,
      1,
    );
    entitlement.assertCanConsume.mockRejectedValue(denied);
    await expect(service.register('20', input)).rejects.toBe(denied);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('still requires an active subscription on an idempotent duplicate', async () => {
    existing = { id: '51', status: AdAccountStatus.ACTIVE };
    const denied = new Error('Subscription expired');
    entitlement.check.mockRejectedValue(denied);
    await expect(service.register('20', input)).rejects.toBe(denied);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('serializes simultaneous duplicate registrations at the workspace lock', async () => {
    let tail = Promise.resolve();
    let stored: Partial<AdAccount> = null;
    // Model the workspace row lock, not transaction-wide implicit serialization.
    dataSource.transaction.mockImplementation(async (work) => {
      let release: () => void;
      const transactionManager = {
        ...manager,
        findOne: jest.fn(async (entity, options) => {
          if (entity === Workspace) {
            expect(options.lock).toEqual({ mode: 'pessimistic_write' });
            const previous = tail;
            tail = new Promise<void>((resolve) => {
              release = resolve;
            });
            await previous;
            return { id: '20' };
          }
          if (entity === AdPlatformConnection) return { id: '30' };
          return stored;
        }),
        save: jest.fn(async (value) => {
          stored = { id: '50', ...value };
          return stored;
        }),
      };
      try {
        return await work(transactionManager);
      } finally {
        release?.();
      }
    });
    const [first, second] = await Promise.all([
      service.register('20', input),
      service.register('20', input),
    ]);
    expect(first.id).toBe('50');
    expect(second.id).toBe(first.id);
    expect(manager.create).toHaveBeenCalledTimes(1);
    expect(entitlement.assertCanConsume).toHaveBeenCalledTimes(1);
    expect(entitlement.check).toHaveBeenCalledTimes(1);
  });

  it('scopes connection listings and never returns secret fields even if selected', async () => {
    connections.find.mockResolvedValue([
      {
        id: '30',
        platform: AdPlatform.META_ADS,
        status: AdPlatformConnectionStatus.ACTIVE,
        tokenExpiresAt: null,
        lastErrorCode: null,
        createdAt: new Date('2026-11-03'),
        accessTokenCiphertext: 'private-ciphertext',
        refreshTokenCiphertext: 'private-refresh',
        accessToken: 'private-plaintext',
        externalUserId: 'private-user',
      },
    ]);
    const result = await service.listConnections('20');
    expect(connections.find).toHaveBeenCalledWith({
      where: { workspaceId: '20', platform: AdPlatform.META_ADS },
      order: { createdAt: 'DESC' },
    });
    expect(Object.keys(result[0]).sort()).toEqual([
      'createdAt',
      'id',
      'lastErrorCode',
      'platform',
      'status',
      'tokenExpiresAt',
    ]);
    expect(JSON.stringify(result)).not.toContain('private-');
  });

  it('scopes registered account listings and excludes credential-bearing relations', async () => {
    accounts.find.mockResolvedValue([
      {
        id: '50',
        connectionId: '30',
        platform: AdPlatform.META_ADS,
        ...verified,
        status: AdAccountStatus.ACTIVE,
        connection: { accessTokenCiphertext: 'private-ciphertext' },
        accessToken: 'private-plaintext',
      },
    ]);
    const result = await service.listRegisteredAccounts('20');
    expect(accounts.find).toHaveBeenCalledWith({
      where: { workspaceId: '20', platform: AdPlatform.META_ADS },
      order: { createdAt: 'ASC' },
    });
    expect(Object.keys(result[0]).sort()).toEqual([
      'connectionId',
      'currency',
      'externalAccountId',
      'id',
      'name',
      'platform',
      'status',
      'timezone',
    ]);
    expect(JSON.stringify(result)).not.toContain('private-');
  });

  it('discovers available accounts using only the scoped connection token', async () => {
    graph.listAccounts.mockResolvedValue([verified]);
    await expect(service.listAccessibleAccounts('20', '30')).resolves.toEqual([
      verified,
    ]);
    expect(oauth.withAccessToken).toHaveBeenCalledWith(
      '20',
      '30',
      expect.any(Function),
    );
    expect(graph.listAccounts).toHaveBeenCalledWith('private-access-token');
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });
});
