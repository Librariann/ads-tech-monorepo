import { Repository } from 'typeorm';
import { EntitlementService } from '../billing/entitlement.service';
import {
  AdAccount,
  AdPlatformConnection,
} from '../database/entities/advertising.entity';
import {
  AdPlatform,
  AdPlatformConnectionStatus,
  EntitlementResource,
} from '../database/entities/enums';
import { GoogleAdsApiService } from './google-ads-api.service';
import { GoogleAdsConnectionsService } from './google-ads-connections.service';
import { GoogleAdsAccountCreation } from '../database/entities/google-ads-account-creation.entity';

describe('GoogleAdsConnectionsService', () => {
  const originalEnv = process.env;
  const manager = {
    findOne: jest.fn(),
    create: jest.fn((_entity, value) => value),
    save: jest.fn(async (value) => ({ id: '50', ...value })),
  };
  const dataSource = {
    transaction: jest.fn(async (callback) => callback(manager)),
  };
  const entitlementService = {
    assertCanConsume: jest.fn(),
    check: jest.fn(),
  } as unknown as jest.Mocked<EntitlementService>;
  const googleAdsApiService = {
    listAccessibleAccounts: jest.fn(),
  } as unknown as jest.Mocked<GoogleAdsApiService>;
  const connectionsRepository = {} as Repository<AdPlatformConnection>;
  const adAccountsRepository = {} as Repository<AdAccount>;

  let service: GoogleAdsConnectionsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GoogleAdsConnectionsService(
      dataSource as never,
      entitlementService,
      googleAdsApiService,
      connectionsRepository,
      adAccountsRepository,
    );
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  it('registers a Google-verified closed sandbox account under the local opt-in', async () => {
    process.env = {
      ...process.env,
      NODE_ENV: 'development',
      GOOGLE_ADS_ALLOW_TEST_ACCOUNTS: 'true',
    };
    googleAdsApiService.listAccessibleAccounts.mockResolvedValue([
      {
        customerId: '9876543210',
        name: 'Sandbox advertiser',
        manager: false,
        testAccount: true,
        status: 'CLOSED',
        currencyCode: 'KRW',
        timeZone: 'Asia/Seoul',
      },
    ]);
    manager.findOne
      .mockResolvedValueOnce({ id: '20' })
      .mockResolvedValueOnce({ id: '30', workspaceId: '20' })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    const result = await service.registerAccount('20', {
      connectionId: '30',
      customerId: '9876543210',
    });
    expect(result.externalAccountId).toBe('9876543210');
    expect(entitlementService.assertCanConsume).toHaveBeenCalledWith(
      '20',
      EntitlementResource.AD_ACCOUNTS,
      1,
      manager,
    );
  });

  it('still rejects closed live advertisers even when local sandbox support is enabled', async () => {
    process.env = {
      ...process.env,
      NODE_ENV: 'development',
      GOOGLE_ADS_ALLOW_TEST_ACCOUNTS: 'true',
    };
    googleAdsApiService.listAccessibleAccounts.mockResolvedValue([
      {
        customerId: '9876543210',
        name: 'Closed live account',
        manager: false,
        testAccount: false,
        status: 'CLOSED',
        currencyCode: 'KRW',
        timeZone: 'Asia/Seoul',
      },
    ]);
    await expect(
      service.registerAccount('20', {
        connectionId: '30',
        customerId: '9876543210',
      }),
    ).rejects.toThrow('Google Ads account is not enabled');
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('converts a matching workspace creation reservation into a tenant-OAuth account with zero incremental quota', async () => {
    googleAdsApiService.listAccessibleAccounts.mockResolvedValue([
      {
        customerId: '9876543210',
        name: 'Advertiser',
        currencyCode: 'KRW',
        timeZone: 'Asia/Seoul',
        manager: false,
        testAccount: false,
        status: 'ENABLED',
      },
    ]);
    manager.findOne
      .mockResolvedValueOnce({ id: '20' })
      .mockResolvedValueOnce({ id: '30', workspaceId: '20' })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: '60',
        workspaceId: '20',
        customerId: '9876543210',
        status: 'created',
      });
    await service.registerAccount('20', {
      connectionId: '30',
      customerId: '9876543210',
    });
    expect(googleAdsApiService.listAccessibleAccounts).toHaveBeenCalledWith(
      '20',
      '30',
    );
    expect(manager.findOne).toHaveBeenLastCalledWith(GoogleAdsAccountCreation, {
      where: { workspaceId: '20', customerId: '9876543210', status: 'created' },
    });
    expect(entitlementService.assertCanConsume).not.toHaveBeenCalled();
    expect(entitlementService.check).toHaveBeenCalledWith(
      '20',
      EntitlementResource.AD_ACCOUNTS,
      0,
      manager,
    );
    expect(manager.save).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ connectionId: '30', workspaceId: '20' }),
    );
    expect(manager.save).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: '60', status: 'connected' }),
    );
  });

  it('cannot import a created customer without tenant OAuth proving access', async () => {
    googleAdsApiService.listAccessibleAccounts.mockResolvedValue([]);
    await expect(
      service.registerAccount('20', {
        connectionId: '30',
        customerId: '9876543210',
      }),
    ).rejects.toThrow('not found');
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('registers only provider-verified account metadata after the plan check', async () => {
    googleAdsApiService.listAccessibleAccounts.mockResolvedValue([
      {
        customerId: '9876543210',
        name: 'Verified advertiser',
        currencyCode: 'KRW',
        timeZone: 'Asia/Seoul',
        manager: false,
        testAccount: true,
        status: 'ENABLED',
        loginCustomerId: '1234567890',
      },
    ]);
    manager.findOne
      .mockResolvedValueOnce({ id: '20' })
      .mockResolvedValueOnce({
        id: '30',
        status: AdPlatformConnectionStatus.ACTIVE,
      })
      .mockResolvedValueOnce(null);

    const result = await service.registerAccount('20', {
      connectionId: '30',
      customerId: '9876543210',
      loginCustomerId: '1234567890',
    });

    expect(entitlementService.assertCanConsume).toHaveBeenCalledWith(
      '20',
      EntitlementResource.AD_ACCOUNTS,
      1,
      manager,
    );
    expect(manager.create).toHaveBeenCalledWith(
      AdAccount,
      expect.objectContaining({
        workspaceId: '20',
        platform: AdPlatform.GOOGLE_ADS,
        externalAccountId: '9876543210',
        loginCustomerId: '1234567890',
        name: 'Verified advertiser',
      }),
    );
    expect(result).toEqual(expect.objectContaining({ id: '50' }));
  });
});
