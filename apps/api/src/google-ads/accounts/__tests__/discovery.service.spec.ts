import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleAdsOAuthService } from '../../auth/oauth.service';
import { GoogleAdsClient } from '../../client/google-ads.client';
import { GoogleAdsHttpError } from '../../client/http.service';
import { GoogleAdsHttpService } from '../../client/http.service';
import { GoogleAdsAccountDiscoveryService } from '../discovery.service';

describe('GoogleAdsAccountDiscoveryService', () => {
  const originalEnv = process.env;
  const configService = {
    get: jest.fn((name: string, fallback?: string) => {
      if (name === 'GOOGLE_ADS_API_VERSION') return 'v25';
      return fallback;
    }),
  } as unknown as ConfigService;
  const httpService = {
    get: jest.fn(),
    postJson: jest.fn(),
  } as unknown as jest.Mocked<GoogleAdsHttpService>;
  const oauthService = {
    getAccessToken: jest.fn(),
    markReauthorizationRequired: jest.fn(),
  } as unknown as jest.Mocked<GoogleAdsOAuthService>;

  let service: GoogleAdsAccountDiscoveryService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GoogleAdsAccountDiscoveryService(
      new GoogleAdsClient(configService, httpService),
      oauthService,
    );
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  it('includes Google sandbox children in manager discovery only with local opt-in', async () => {
    process.env = {
      ...process.env,
      NODE_ENV: 'development',
      GOOGLE_ADS_ALLOW_TEST_ACCOUNTS: 'true',
    };
    oauthService.getAccessToken.mockResolvedValue('access-token');
    httpService.get.mockResolvedValue({
      resourceNames: ['customers/1234567890'],
    });
    httpService.postJson
      .mockResolvedValueOnce({
        results: [
          {
            customer: {
              id: '1234567890',
              manager: true,
              testAccount: true,
              status: 'CLOSED',
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            customerClient: {
              id: '9876543210',
              manager: false,
              testAccount: true,
              status: 'CLOSED',
              currencyCode: 'KRW',
              timeZone: 'Asia/Seoul',
              level: '1',
            },
          },
        ],
      });
    const result = await service.listAccessibleAccounts('20', '30');
    expect(result).toContainEqual(
      expect.objectContaining({
        customerId: '9876543210',
        testAccount: true,
        status: 'CLOSED',
        loginCustomerId: '1234567890',
      }),
    );
    expect(httpService.postJson).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        query: expect.stringContaining('FROM customer_client'),
      }),
      expect.anything(),
    );
    const hierarchyQuery = httpService.postJson.mock.calls[1][1] as {
      query: string;
    };
    expect(hierarchyQuery.query).not.toMatch(/\bOR\b|\bWHERE\b/);
  });

  it('discovers direct and manager child accounts with the login customer ID', async () => {
    oauthService.getAccessToken.mockResolvedValue('access-token');
    httpService.get.mockResolvedValue({
      resourceNames: ['customers/1234567890'],
    });
    httpService.postJson
      .mockResolvedValueOnce({
        results: [
          {
            customer: {
              id: '1234567890',
              descriptiveName: 'Main manager',
              manager: true,
              status: 'ENABLED',
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            customerClient: {
              id: '1234567890',
              descriptiveName: 'Main manager',
              manager: true,
              status: 'ENABLED',
              level: '0',
            },
          },
          {
            customerClient: {
              id: '9876543210',
              descriptiveName: 'Advertiser',
              manager: false,
              currencyCode: 'KRW',
              timeZone: 'Asia/Seoul',
              status: 'ENABLED',
              level: '1',
            },
          },
        ],
      });

    const result = await service.listAccessibleAccounts('20', '30');

    expect(result).toEqual([
      expect.objectContaining({
        customerId: '1234567890',
        manager: true,
      }),
      expect.objectContaining({
        customerId: '9876543210',
        manager: false,
        loginCustomerId: '1234567890',
      }),
    ]);
    expect(httpService.postJson).toHaveBeenLastCalledWith(
      expect.stringContaining('/customers/1234567890/googleAds:search'),
      expect.objectContaining({
        query: expect.stringContaining('customer_client'),
      }),
      expect.objectContaining({
        Authorization: 'Bearer access-token',
        'login-customer-id': '1234567890',
      }),
    );
    expect(httpService.get).toHaveBeenCalledWith(
      expect.stringContaining('/customers:listAccessibleCustomers'),
      { Authorization: 'Bearer access-token' },
    );
    for (const [, , headers] of httpService.postJson.mock.calls) {
      expect(headers).not.toHaveProperty('developer-token');
    }
  });

  const disabledAccountError = () =>
    new GoogleAdsHttpError(403, {
      error: {
        details: [
          {
            errors: [
              { errorCode: { authorizationError: 'CUSTOMER_NOT_ENABLED' } },
            ],
          },
        ],
      },
    });

  it('reports an actionable error when every accessible account is disabled', async () => {
    oauthService.getAccessToken.mockResolvedValue('access-token');
    httpService.get.mockResolvedValue({
      resourceNames: ['customers/1234567890'],
    });
    httpService.postJson.mockRejectedValueOnce(disabledAccountError());
    try {
      await service.listAccessibleAccounts('20', '30');
      throw new Error('Expected a disabled account error');
    } catch (error) {
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual(
        expect.objectContaining({ code: 'GOOGLE_ADS_CUSTOMER_NOT_ENABLED' }),
      );
    }
    expect(oauthService.markReauthorizationRequired).not.toHaveBeenCalled();
  });

  it('keeps enabled accounts available when another direct account is disabled', async () => {
    oauthService.getAccessToken.mockResolvedValue('access-token');
    httpService.get.mockResolvedValue({
      resourceNames: ['customers/1234567890', 'customers/9876543210'],
    });
    httpService.postJson
      .mockRejectedValueOnce(disabledAccountError())
      .mockResolvedValueOnce({
        results: [
          {
            customer: {
              id: '9876543210',
              descriptiveName: 'Enabled account',
              status: 'ENABLED',
              currencyCode: 'KRW',
              timeZone: 'Asia/Seoul',
            },
          },
        ],
      });
    await expect(service.listAccessibleAccounts('20', '30')).resolves.toEqual([
      expect.objectContaining({ customerId: '9876543210', status: 'ENABLED' }),
    ]);
  });
});
