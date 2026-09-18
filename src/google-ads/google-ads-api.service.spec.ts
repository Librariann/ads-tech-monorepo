import { ConfigService } from '@nestjs/config';
import { GoogleAdsApiService } from './google-ads-api.service';
import { GoogleAdsHttpService } from './google-ads-http.service';
import { GoogleAdsOAuthService } from './google-ads-oauth.service';

describe('GoogleAdsApiService', () => {
  const configService = {
    get: jest.fn((name: string, fallback?: string) => {
      if (name === 'GOOGLE_ADS_DEVELOPER_TOKEN') return 'developer-token';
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

  let service: GoogleAdsApiService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GoogleAdsApiService(configService, httpService, oauthService);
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
        'developer-token': 'developer-token',
        'login-customer-id': '1234567890',
      }),
    );
  });
});
