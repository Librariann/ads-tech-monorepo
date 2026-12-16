import { ConflictException } from '@nestjs/common';
import { EntitlementService } from '../../../billing/entitlement.service';
import {
  ActiveSubscriptionRequiredException,
  EntitlementLimitExceededException,
} from '../../../billing/entitlement-errors';
import { AdPlatformConnection } from '../../../database/entities/advertising.entity';
import {
  AdAccountStatus,
  AdPlatform,
  AdPlatformConnectionStatus,
  EntitlementResource,
} from '../../../database/entities/enums';
import { GoogleAdsAccountDiscoveryService } from '../discovery.service';
import { GoogleAdsConnectionsService } from '../connections.service';

describe('Google Ads account reconnection', () => {
  const manager = {
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(async (value) => value),
  };
  const dataSource = {
    transaction: jest.fn(async (callback) => callback(manager)),
  };
  const entitlement = { check: jest.fn(), assertCanConsume: jest.fn() };
  const api = { listAccessibleAccounts: jest.fn() };
  const service = new GoogleAdsConnectionsService(
    dataSource as never,
    entitlement as unknown as EntitlementService,
    api as unknown as GoogleAdsAccountDiscoveryService,
    {} as never,
    {} as never,
  );
  const registration = { connectionId: '30', customerId: '1234567890' };
  const existing = (status = AdAccountStatus.ACTIVE, connectionId = '29') => ({
    id: '50',
    workspaceId: '20',
    platform: AdPlatform.GOOGLE_ADS,
    connectionId,
    externalAccountId: '1234567890',
    status,
    name: 'Old name',
    loginCustomerId: '9999999999',
  });
  const prepare = (
    oldStatus: AdPlatformConnectionStatus,
    account = existing(),
  ) => {
    manager.findOne
      .mockResolvedValueOnce({ id: '20' })
      .mockResolvedValueOnce({
        id: '30',
        status: AdPlatformConnectionStatus.ACTIVE,
      })
      .mockResolvedValueOnce(account)
      .mockResolvedValueOnce({ id: account.connectionId, status: oldStatus });
  };

  beforeEach(() => {
    jest.clearAllMocks();
    manager.findOne.mockReset();
    entitlement.check.mockReset();
    entitlement.assertCanConsume.mockReset();
    api.listAccessibleAccounts.mockResolvedValue([
      {
        customerId: registration.customerId,
        name: 'Verified name',
        currencyCode: 'KRW',
        timeZone: 'Asia/Seoul',
        manager: false,
        status: 'ENABLED',
        testAccount: false,
      },
    ]);
  });

  it.each([
    AdPlatformConnectionStatus.REAUTH_REQUIRED,
    AdPlatformConnectionStatus.REVOKED,
  ])(
    'rebinds a %s connection preserving the account ID and usage',
    async (status) => {
      prepare(status);
      const result = await service.registerAccount('20', registration);
      expect(result).toMatchObject({
        id: '50',
        connectionId: '30',
        status: AdAccountStatus.ACTIVE,
        name: 'Verified name',
        currency: 'KRW',
        timezone: 'Asia/Seoul',
        loginCustomerId: null,
      });
      expect(entitlement.check).toHaveBeenCalledWith(
        '20',
        EntitlementResource.AD_ACCOUNTS,
        0,
        manager,
      );
      expect(entitlement.assertCanConsume).not.toHaveBeenCalled();
      expect(manager.create).not.toHaveBeenCalled();
      expect(manager.findOne).toHaveBeenNthCalledWith(1, expect.anything(), {
        where: { id: '20' },
        lock: { mode: 'pessimistic_write' },
      });
      expect(manager.findOne).toHaveBeenNthCalledWith(4, AdPlatformConnection, {
        where: { id: '29', workspaceId: '20', platform: AdPlatform.GOOGLE_ADS },
        lock: { mode: 'pessimistic_write' },
      });
    },
  );

  it('checks consumption when reactivating a disconnected account', async () => {
    prepare(
      AdPlatformConnectionStatus.REAUTH_REQUIRED,
      existing(AdAccountStatus.DISCONNECTED),
    );
    await service.registerAccount('20', registration);
    expect(entitlement.assertCanConsume).toHaveBeenCalledWith(
      '20',
      EntitlementResource.AD_ACCOUNTS,
      1,
      manager,
    );
    expect(entitlement.check).not.toHaveBeenCalled();
  });

  it('does not bypass full quota for disconnected account reactivation', async () => {
    prepare(
      AdPlatformConnectionStatus.REAUTH_REQUIRED,
      existing(AdAccountStatus.DISCONNECTED),
    );
    const error = new EntitlementLimitExceededException(
      EntitlementResource.AD_ACCOUNTS,
      1,
      1,
      1,
    );
    entitlement.assertCanConsume.mockRejectedValue(error);
    await expect(service.registerAccount('20', registration)).rejects.toBe(
      error,
    );
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('does not reconnect without a subscription', async () => {
    prepare(AdPlatformConnectionStatus.REAUTH_REQUIRED);
    const error = new ActiveSubscriptionRequiredException();
    entitlement.check.mockRejectedValue(error);
    await expect(service.registerAccount('20', registration)).rejects.toBe(
      error,
    );
    expect(manager.save).not.toHaveBeenCalled();
  });

  it.each([
    AdPlatformConnectionStatus.ACTIVE,
    AdPlatformConnectionStatus.ERROR,
  ])(
    'preserves duplicate conflict for another %s connection',
    async (status) => {
      prepare(status);
      await expect(
        service.registerAccount('20', registration),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(manager.save).not.toHaveBeenCalled();
    },
  );

  it('preserves duplicate conflict for the same active connection', async () => {
    prepare(
      AdPlatformConnectionStatus.ACTIVE,
      existing(AdAccountStatus.ACTIVE, '30'),
    );
    await expect(
      service.registerAccount('20', registration),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(manager.findOne).toHaveBeenCalledTimes(3);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('does not rebind when the old connection cannot be found in the workspace', async () => {
    manager.findOne
      .mockResolvedValueOnce({ id: '20' })
      .mockResolvedValueOnce({
        id: '30',
        status: AdPlatformConnectionStatus.ACTIVE,
      })
      .mockResolvedValueOnce(existing())
      .mockResolvedValueOnce(null);
    await expect(
      service.registerAccount('20', registration),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('still rejects a disabled provider account before writing', async () => {
    api.listAccessibleAccounts.mockResolvedValue([
      {
        customerId: registration.customerId,
        manager: false,
        status: 'CANCELED',
      },
    ]);
    await expect(service.registerAccount('20', registration)).rejects.toThrow(
      'Google Ads account is not enabled',
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('retains consumption enforcement for a new account at full quota', async () => {
    manager.findOne
      .mockResolvedValueOnce({ id: '20' })
      .mockResolvedValueOnce({
        id: '30',
        status: AdPlatformConnectionStatus.ACTIVE,
      })
      .mockResolvedValueOnce(null);
    const error = new EntitlementLimitExceededException(
      EntitlementResource.AD_ACCOUNTS,
      1,
      1,
      1,
    );
    entitlement.assertCanConsume.mockRejectedValue(error);
    await expect(service.registerAccount('20', registration)).rejects.toBe(
      error,
    );
    expect(manager.create).not.toHaveBeenCalled();
    expect(manager.save).not.toHaveBeenCalled();
  });
});
