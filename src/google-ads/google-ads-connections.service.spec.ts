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

describe('GoogleAdsConnectionsService', () => {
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
