import { ConfigService } from '@nestjs/config';
import {
  AdPlatform,
  AdPlatformConnectionStatus,
  UserStatus,
} from '../database/entities/enums';
import { GoogleAdsAccountProviderService } from './google-ads-account-provider.service';
import { GoogleAdsHttpError } from './google-ads-http.service';
const creationInput = {
  name: 'Advertiser',
  currencyCode: 'KRW',
  timeZone: 'Asia/Seoul',
  invitationEmail: 'admin@example.com',
};

describe('Google Ads operator account provider', () => {
  let config: Record<string, string>;
  const http = { postJson: jest.fn() };
  const oauth = { getAccessToken: jest.fn() };
  const connections = { findOne: jest.fn() };
  const service = new GoogleAdsAccountProviderService(
    { get: (name, fallback) => config[name] ?? fallback } as ConfigService,
    http as never,
    oauth as never,
    connections as never,
  );
  const operatorConnection = () => ({
    id: '70',
    workspaceId: '60',
    platform: AdPlatform.GOOGLE_ADS,
    status: AdPlatformConnectionStatus.ACTIVE,
    scopes: ['https://www.googleapis.com/auth/adwords'],
    createdBy: { id: '80', isPlatformAdmin: true, status: UserStatus.ACTIVE },
  });
  const manager = {
    results: [
      { customer: { id: '1111111111', manager: true, status: 'ENABLED' } },
    ],
  };

  beforeEach(() => {
    jest.resetAllMocks();
    config = {
      GOOGLE_ADS_MANAGER_WORKSPACE_ID: '60',
      GOOGLE_ADS_MANAGER_CONNECTION_ID: '70',
      GOOGLE_ADS_MANAGER_CUSTOMER_ID: '1111111111',
      GOOGLE_ADS_API_VERSION: 'v25',
    };
    connections.findOne.mockResolvedValue(operatorConnection());
    oauth.getAccessToken.mockResolvedValue('operator-secret');
    http.postJson.mockResolvedValue(manager);
  });

  it('uses only configured, scoped, platform-admin-created operator credentials and validates exact manager', async () => {
    await service.prepare();
    expect(connections.findOne).toHaveBeenCalledWith({
      where: {
        id: '70',
        workspaceId: '60',
        platform: AdPlatform.GOOGLE_ADS,
        status: AdPlatformConnectionStatus.ACTIVE,
      },
      relations: { createdBy: true },
    });
    expect(oauth.getAccessToken).toHaveBeenCalledWith('60', '70');
    expect(http.postJson.mock.calls[0]).toEqual([
      'https://googleads.googleapis.com/v25/customers/1111111111/googleAds:search',
      { query: expect.stringContaining('WHERE customer.id = 1111111111') },
      {
        Authorization: 'Bearer operator-secret',
        'login-customer-id': '1111111111',
      },
    ]);
    expect(http.postJson.mock.calls[1][1]).toEqual({
      customerClient: {
        descriptiveName: 'Account eligibility validation',
        currencyCode: 'KRW',
        timeZone: 'Asia/Seoul',
      },
      validateOnly: true,
    });
  });

  it.each(['', 'bad', '0', 'https://attacker.example'])(
    'rejects missing/invalid manager config %s before token or HTTP use',
    async (value) => {
      config.GOOGLE_ADS_MANAGER_WORKSPACE_ID = value;
      await expect(service.prepare()).rejects.toMatchObject({
        code: 'GOOGLE_ADS_ACCOUNT_CREATION_NOT_CONFIGURED',
      });
      expect(oauth.getAccessToken).not.toHaveBeenCalled();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid API version', async () => {
    config.GOOGLE_ADS_API_VERSION = '../v25';
    await expect(service.prepare()).rejects.toMatchObject({
      availability: 'not_configured',
    });
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...operatorConnection(), workspaceId: '20' },
    { ...operatorConnection(), platform: AdPlatform.NAVER_ADS },
    { ...operatorConnection(), status: AdPlatformConnectionStatus.REVOKED },
    { ...operatorConnection(), scopes: [] },
    {
      ...operatorConnection(),
      createdBy: { isPlatformAdmin: false, status: UserStatus.ACTIVE },
    },
    {
      ...operatorConnection(),
      createdBy: { isPlatformAdmin: true, status: UserStatus.SUSPENDED },
    },
  ])(
    'fails closed for untrusted operator connection %#',
    async (connection) => {
      connections.findOne.mockResolvedValue(connection);
      await expect(service.prepare()).rejects.toMatchObject({
        code: 'GOOGLE_ADS_MANAGER_ACCESS_REQUIRED',
      });
      expect(oauth.getAccessToken).not.toHaveBeenCalled();
    },
  );

  it.each([
    { id: '2222222222', manager: true, status: 'ENABLED' },
    { id: '1111111111', manager: false, status: 'ENABLED' },
    { id: '1111111111', manager: true, status: 'CANCELED' },
  ])(
    'does not report available for a wrong, inactive, or non-manager customer %j',
    async (customer) => {
      http.postJson.mockResolvedValue({ results: [{ customer }] });
      await expect(service.prepare()).rejects.toMatchObject({
        availability: 'manager_access_required',
      });
      expect(http.postJson).toHaveBeenCalledTimes(1);
    },
  );

  it('creates only allowed customer fields, then sends a separate ADMIN email invitation under the parent MCC', async () => {
    const context = await service.prepare();
    http.postJson.mockResolvedValueOnce({
      resourceName: 'customers/2222222222',
    });
    expect(await service.create(context, creationInput)).toBe('2222222222');
    expect(http.postJson.mock.calls[2]).toEqual([
      'https://googleads.googleapis.com/v25/customers/1111111111:createCustomerClient',
      {
        customerClient: {
          descriptiveName: 'Advertiser',
          currencyCode: 'KRW',
          timeZone: 'Asia/Seoul',
        },
      },
      {
        Authorization: 'Bearer operator-secret',
        'login-customer-id': '1111111111',
      },
    ]);
    http.postJson.mockResolvedValueOnce({
      result: {
        resourceName: 'customers/2222222222/customerUserAccessInvitations/1',
      },
    });
    await service.invite(context, '2222222222', creationInput.invitationEmail);
    expect(http.postJson.mock.calls[3]).toEqual([
      'https://googleads.googleapis.com/v25/customers/2222222222/customerUserAccessInvitations:mutate',
      {
        operation: {
          create: { emailAddress: 'admin@example.com', accessRole: 'ADMIN' },
        },
      },
      context.headers,
    ]);
  });

  it.each([
    'CREATION_DENIED_INELIGIBLE_MCC',
    'CREATION_DENIED_FOR_POLICY_VIOLATION',
  ])(
    'maps exact eligibility code %s during validate-only, without writes',
    async (code) => {
      http.postJson.mockResolvedValueOnce(manager).mockRejectedValueOnce(
        new GoogleAdsHttpError(403, {
          error: {
            message: 'operator-secret private manager id',
            details: [{ errors: [{ errorCode: { customerError: code } }] }],
          },
        }),
      );
      await expect(service.prepare()).rejects.toMatchObject({
        code: 'GOOGLE_ADS_ACCOUNT_CREATION_NOT_ELIGIBLE',
        availability: 'not_eligible',
        uncertain: false,
      });
      expect(http.postJson.mock.calls[1][1].validateOnly).toBe(true);
    },
  );

  it.each([
    'DEVELOPER_TOKEN_NOT_APPROVED',
    'CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION',
  ])(
    'reports API access approval, not OAuth reauthorization, for %s',
    async (code) => {
      http.postJson.mockResolvedValueOnce(manager).mockRejectedValueOnce(
        new GoogleAdsHttpError(403, {
          error: {
            details: [
              { errors: [{ errorCode: { authorizationError: code } }] },
            ],
          },
        }),
      );
      await expect(service.prepare()).rejects.toMatchObject({
        code: 'GOOGLE_ADS_ACCOUNT_CREATION_API_ACCESS_REQUIRED',
        availability: 'not_eligible',
        uncertain: false,
      });
      expect(http.postJson.mock.calls[1][1].validateOnly).toBe(true);
    },
  );

  it.each([429, 500, 408])(
    'classifies HTTP %i without exposing upstream errors',
    (status) => {
      const error = service.classify(
        new GoogleAdsHttpError(status, {
          error: { message: 'operator-secret' },
        }),
      );
      expect(error.uncertain).toBe(status !== 429);
      expect(JSON.stringify(error)).not.toContain('operator-secret');
    },
  );

  it('treats network or malformed success responses as uncertain and never retries', async () => {
    const context = await service.prepare();
    http.postJson.mockRejectedValueOnce(
      new Error('operator-secret network timeout'),
    );
    await expect(service.create(context, creationInput)).rejects.toMatchObject({
      uncertain: true,
    });
    http.postJson.mockResolvedValueOnce({});
    await expect(service.create(context, creationInput)).rejects.toMatchObject({
      uncertain: true,
    });
    expect(http.postJson).toHaveBeenCalledTimes(4);
  });
});
