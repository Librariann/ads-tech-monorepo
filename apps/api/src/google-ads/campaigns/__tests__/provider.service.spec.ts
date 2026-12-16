import { ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AdAccount } from '../../../database/entities/advertising.entity';
import { GoogleAdsCampaignCreation } from '../../../database/entities/google-ads-campaign-creation.entity';
import { GoogleAdsClient } from '../../client/google-ads.client';
import { CreateGoogleAdsCampaignDto } from '../dto/create-campaign.dto';
import { GoogleAdsCampaignProviderService } from '../provider.service';

describe('paused sandbox campaign provider', () => {
  const env = { ...process.env };
  const account = {
    id: '3',
    workspaceId: '1',
    connectionId: '6',
    externalAccountId: '1234567890',
    loginCustomerId: '9876543210',
    currency: 'KRW',
  } as AdAccount;
  const input = {
    requestId: '43e24589-933c-4d87-92ee-76da4479e834',
    accountId: '3',
    name: 'Sandbox campaign',
    dailyBudgetMicros: '1000000000',
  };
  const http = { postJson: jest.fn() };
  const oauth = { getAccessToken: jest.fn() };
  let service: GoogleAdsCampaignProviderService;
  beforeEach(() => {
    jest.resetAllMocks();
    process.env.NODE_ENV = 'test';
    process.env.GOOGLE_ADS_ALLOW_TEST_ACCOUNTS = 'true';
    service = new GoogleAdsCampaignProviderService(
      new GoogleAdsClient(
        { get: (_key, fallback) => fallback } as never,
        http as never,
      ),
      oauth as never,
    );
    oauth.getAccessToken.mockResolvedValue('offline-private-token');
    http.postJson.mockResolvedValue({
      results: [
        {
          customer: {
            id: '1234567890',
            testAccount: true,
            manager: false,
            currencyCode: 'KRW',
          },
        },
      ],
    });
  });
  afterAll(() => {
    process.env = env;
  });

  it('creates budget and PAUSED SEARCH campaign atomically, exact micros, scoped manager header, no execution resources', async () => {
    const context = await service.prepare(account);
    http.postJson.mockResolvedValueOnce({
      mutateOperationResponses: [
        {
          campaignBudgetResult: {
            resourceName: 'customers/1234567890/campaignBudgets/10',
          },
        },
        {
          campaignResult: { resourceName: 'customers/1234567890/campaigns/20' },
        },
      ],
    });
    expect(
      await service.create(context, input as GoogleAdsCampaignCreation),
    ).toEqual({
      campaignId: '20',
      budgetResourceName: 'customers/1234567890/campaignBudgets/10',
    });
    const [url, body, headers] = http.postJson.mock.calls[1];
    expect(url).toBe(
      'https://googleads.googleapis.com/v25/customers/1234567890/googleAds:mutate',
    );
    expect(headers).toEqual({
      Authorization: 'Bearer offline-private-token',
      'login-customer-id': '9876543210',
    });
    expect(body.partialFailure).toBe(false);
    expect(body.mutateOperations).toHaveLength(2);
    expect(
      body.mutateOperations[0].campaignBudgetOperation.create,
    ).toMatchObject({ amountMicros: '1000000000', explicitlyShared: false });
    expect(body.mutateOperations[1].campaignOperation.create).toMatchObject({
      status: 'PAUSED',
      advertisingChannelType: 'SEARCH',
      campaignBudget: 'customers/1234567890/campaignBudgets/-1',
      manualCpc: {},
      containsEuPoliticalAdvertising:
        'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    });
    expect(JSON.stringify(body)).not.toMatch(
      /adGroup|billing|ENABLED|update|remove/,
    );
  });
  it.each([false, undefined, 'true', 1])(
    'rejects unverified/non-test customer flag %s before any mutation',
    async (testAccount) => {
      http.postJson.mockResolvedValue({
        results: [
          {
            customer: {
              id: account.externalAccountId,
              testAccount,
              manager: false,
              currencyCode: 'KRW',
            },
          },
        ],
      });
      await expect(service.prepare(account)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(http.postJson).toHaveBeenCalledTimes(1);
    },
  );
  it('permits live account reads without enabling production writes', async () => {
    http.postJson.mockResolvedValue({
      results: [
        {
          customer: {
            id: account.externalAccountId,
            testAccount: false,
            manager: false,
            currencyCode: 'KRW',
          },
        },
      ],
    });
    process.env.GOOGLE_ADS_ALLOW_TEST_ACCOUNTS = 'false';
    expect((await service.prepareRead(account)).account).toBe(account);
    await expect(service.prepare(account)).rejects.toThrow();
    expect(http.postJson).toHaveBeenCalledTimes(1);
    expect(http.postJson.mock.calls[0][1].query).toContain('FROM customer');
  });
  it.each([{ id: '2222222222' }, { manager: true }, { manager: undefined }])(
    'rejects mismatched and manager accounts %s',
    async (change) => {
      http.postJson.mockResolvedValue({
        results: [
          {
            customer: {
              id: account.externalAccountId,
              testAccount: true,
              manager: false,
              currencyCode: 'KRW',
              ...change,
            },
          },
        ],
      });
      await expect(service.prepare(account)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    },
  );
  it.each(['production', '', 'staging'])(
    'disables writes in %s even with the sandbox switch',
    async (environment) => {
      process.env.NODE_ENV = environment;
      await expect(service.prepare(account)).rejects.toThrow();
      expect(oauth.getAccessToken).not.toHaveBeenCalled();
    },
  );
  it('fails closed without opt-in and if opt-in is removed immediately before mutation', async () => {
    const context = await service.prepare(account);
    process.env.GOOGLE_ADS_ALLOW_TEST_ACCOUNTS = 'false';
    await expect(
      service.create(context, input as GoogleAdsCampaignCreation),
    ).rejects.toThrow();
    expect(http.postJson).toHaveBeenCalledTimes(1);
  });
  it('never assumes a malformed or partial response means successful creation', async () => {
    const context = await service.prepare(account);
    http.postJson.mockResolvedValue({ mutateOperationResponses: [] });
    await expect(
      service.create(context, input as GoogleAdsCampaignCreation),
    ).rejects.toThrow();
  });
  it('detects changed account currency before writes', async () => {
    http.postJson.mockResolvedValue({
      results: [
        {
          customer: {
            id: account.externalAccountId,
            testAccount: true,
            manager: false,
            currencyCode: 'USD',
          },
        },
      ],
    });
    await expect(service.prepare(account)).rejects.toThrow();
  });
  it.each([
    { dailyBudgetMicros: '0' },
    { dailyBudgetMicros: '-1' },
    { dailyBudgetMicros: '01' },
    { dailyBudgetMicros: '1.0' },
    { dailyBudgetMicros: 1000 },
    { dailyBudgetMicros: '1000000000001' },
    { dailyBudgetMicros: '1e9' },
    { accountId: '03' },
    { accountId: 3 },
    { name: '  ' },
    { name: 'x'.repeat(129) },
    { name: 'x\ny' },
    { requestId: 'invalid' },
    { status: 'ENABLED' },
    { testAccount: true },
    { customerId: '2222222222' },
    { currency: 'USD' },
  ])('strictly rejects invalid or override DTO fields %s', async (change) => {
    const errors = await validate(
      plainToInstance(CreateGoogleAdsCampaignDto, { ...input, ...change }),
      { whitelist: true, forbidNonWhitelisted: true },
    );
    expect(errors.length).toBeGreaterThan(0);
  });
  it.each(['1', '1000000000', '1000000000000'])(
    'accepts exact positive micros %s',
    async (dailyBudgetMicros) => {
      expect(
        await validate(
          plainToInstance(CreateGoogleAdsCampaignDto, {
            ...input,
            name: '  Sandbox  ',
            dailyBudgetMicros,
          }),
        ),
      ).toHaveLength(0);
    },
  );
});
