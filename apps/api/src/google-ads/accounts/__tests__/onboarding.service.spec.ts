import {
  BadGatewayException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ActiveSubscriptionRequiredException,
  EntitlementNotConfiguredException,
} from '../../../billing/entitlement-errors';
import { EntitlementService } from '../../../billing/entitlement.service';
import {
  AdAccountStatus,
  AdPlatform,
  AdPlatformConnectionStatus,
  EntitlementResource,
} from '../../../database/entities/enums';
import { GoogleAdsConnectionsService } from '../connections.service';
import { GoogleAdsOnboardingService } from '../onboarding.service';
import { AccessibleGoogleAdsAccount } from '../../types/google-ads.type';

describe('GoogleAdsOnboardingService', () => {
  const originalEnv = process.env;
  const connections = {
    listConnections: jest.fn(),
    listRegisteredAccounts: jest.fn(),
    listAccessibleAccounts: jest.fn(),
  };
  const entitlement = { check: jest.fn() };
  const creations = { find: jest.fn() };
  const service = new GoogleAdsOnboardingService(
    connections as unknown as GoogleAdsConnectionsService,
    entitlement as unknown as EntitlementService,
    creations as never,
  );
  const connection = (
    id = '30',
    status = AdPlatformConnectionStatus.ACTIVE,
    createdAt = new Date('2026-01-01'),
  ) => ({
    id,
    status,
    createdAt,
    platform: AdPlatform.GOOGLE_ADS,
  });
  const advertiser: AccessibleGoogleAdsAccount = {
    customerId: '1234567890',
    name: 'Advertiser',
    currencyCode: 'KRW',
    timeZone: 'Asia/Seoul',
    manager: false,
    testAccount: false,
    status: 'ENABLED',
  };
  const registered = (
    connectionId = '30',
    status = AdAccountStatus.ACTIVE,
  ) => ({
    id: '50',
    connectionId,
    status,
    externalAccountId: advertiser.customerId,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    creations.find.mockResolvedValue([]);
    connections.listConnections.mockResolvedValue([connection()]);
    connections.listRegisteredAccounts.mockResolvedValue([]);
    connections.listAccessibleAccounts.mockResolvedValue([advertiser]);
    entitlement.check.mockResolvedValue({ currentUsage: 0, limit: 2 });
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  it('offers a closed Google sandbox advertiser for local connection without changing its reported status', async () => {
    process.env = {
      ...process.env,
      NODE_ENV: 'development',
      GOOGLE_ADS_ALLOW_TEST_ACCOUNTS: 'true',
    };
    connections.listAccessibleAccounts.mockResolvedValue([
      { ...advertiser, status: 'CLOSED', testAccount: true },
    ]);
    const result = await service.getOnboarding('20');
    expect(result.status).toBe('account_selection_required');
    expect(result.availableAccounts).toEqual([
      { ...advertiser, status: 'CLOSED', testAccount: true },
    ]);
  });

  it('permits an accessible reserved customer at full quota and exposes only this workspace reservations', async () => {
    entitlement.check.mockResolvedValue({ currentUsage: 1, limit: 1 });
    creations.find.mockResolvedValue([
      { status: 'created', customerId: advertiser.customerId },
    ]);
    const result = await service.getOnboarding('20');
    expect(result.status).toBe('account_selection_required');
    expect(result.reservedCustomerIds).toEqual([advertiser.customerId]);
    expect(creations.find).toHaveBeenCalledWith({
      where: {
        workspaceId: '20',
        status: expect.objectContaining({
          value: ['creating', 'created', 'unknown'],
        }),
      },
    });
  });

  it('does not let a different accessible account bypass full quota using a reservation', async () => {
    entitlement.check.mockResolvedValue({ currentUsage: 1, limit: 1 });
    creations.find.mockResolvedValue([
      { status: 'created', customerId: '9999999999' },
    ]);
    expect((await service.getOnboarding('20')).status).toBe(
      'account_limit_reached',
    );
  });

  it('returns the scoped sanitized lists and checks subscription without consumption', async () => {
    const result = await service.getOnboarding('20', '30');
    expect(result).toEqual({
      status: 'account_selection_required',
      connectionId: '30',
      connections: [connection()],
      accounts: [],
      availableAccounts: [advertiser],
      reservedCustomerIds: [],
      entitlement: { currentUsage: 0, limit: 2 },
    });
    expect(connections.listConnections).toHaveBeenCalledWith('20');
    expect(connections.listRegisteredAccounts).toHaveBeenCalledWith('20');
    expect(connections.listAccessibleAccounts).toHaveBeenCalledWith('20', '30');
    expect(entitlement.check).toHaveBeenCalledWith(
      '20',
      EntitlementResource.AD_ACCOUNTS,
      0,
    );
  });

  it('returns subscription_required only for missing active subscription', async () => {
    entitlement.check.mockRejectedValue(
      new ActiveSubscriptionRequiredException(),
    );
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'subscription_required',
      entitlement: null,
      availableAccounts: [],
    });
    expect(connections.listAccessibleAccounts).not.toHaveBeenCalled();
  });

  it('propagates other entitlement failures', async () => {
    const error = new EntitlementNotConfiguredException(
      EntitlementResource.AD_ACCOUNTS,
    );
    entitlement.check.mockRejectedValue(error);
    await expect(service.getOnboarding('20')).rejects.toBe(error);
  });

  it('rejects foreign or absent requested connections, even without subscription', async () => {
    entitlement.check.mockRejectedValue(
      new ActiveSubscriptionRequiredException(),
    );
    await expect(service.getOnboarding('20', '99')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(entitlement.check).not.toHaveBeenCalled();
    expect(connections.listAccessibleAccounts).not.toHaveBeenCalled();
  });

  it('requires authorization when OAuth has never run', async () => {
    connections.listConnections.mockResolvedValue([]);
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'authorization_required',
    });
    expect(connections.listAccessibleAccounts).not.toHaveBeenCalled();
  });

  it.each([
    AdPlatformConnectionStatus.REVOKED,
    AdPlatformConnectionStatus.ERROR,
  ])('does not use a %s connection', async (status) => {
    connections.listConnections.mockResolvedValue([connection('30', status)]);
    expect(await service.getOnboarding('20', '30')).toMatchObject({
      status: 'authorization_required',
    });
    expect(connections.listAccessibleAccounts).not.toHaveBeenCalled();
  });

  it('prefers the newest active connection, then the newest reauth connection', async () => {
    connections.listConnections.mockResolvedValue([
      connection(
        '99',
        AdPlatformConnectionStatus.REAUTH_REQUIRED,
        new Date('2026-03-01'),
      ),
      connection('30'),
      connection(
        '31',
        AdPlatformConnectionStatus.ACTIVE,
        new Date('2026-02-01'),
      ),
    ]);
    expect(await service.getOnboarding('20')).toMatchObject({
      connectionId: '31',
    });
    connections.listConnections.mockResolvedValue([
      connection('30', AdPlatformConnectionStatus.REAUTH_REQUIRED),
      connection(
        '31',
        AdPlatformConnectionStatus.REAUTH_REQUIRED,
        new Date('2026-02-01'),
      ),
    ]);
    expect(await service.getOnboarding('20')).toMatchObject({
      connectionId: '31',
      status: 'reauthorization_required',
    });
  });

  it('honors an explicit reauth connection instead of silently using another active one', async () => {
    connections.listConnections.mockResolvedValue([
      connection(),
      connection('31', AdPlatformConnectionStatus.REAUTH_REQUIRED),
    ]);
    expect(await service.getOnboarding('20', '31')).toMatchObject({
      connectionId: '31',
      status: 'reauthorization_required',
    });
    expect(connections.listAccessibleAccounts).not.toHaveBeenCalled();
  });

  it.each([
    [[], 'no_accounts'],
    [[{ ...advertiser, manager: true }], 'manager_only'],
    [[{ ...advertiser, status: 'CANCELED' }], 'no_enabled_accounts'],
    [
      [
        { ...advertiser, manager: true },
        { ...advertiser, status: 'SUSPENDED' },
      ],
      'no_enabled_accounts',
    ],
  ])('classifies account setup: %s', async (accessible, reason) => {
    connections.listAccessibleAccounts.mockResolvedValue(accessible);
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'account_setup_required',
      reason,
      availableAccounts: [],
    });
  });

  it('maps only the exact disabled-customer conflict', async () => {
    connections.listAccessibleAccounts.mockRejectedValue(
      new ConflictException({ code: 'GOOGLE_ADS_CUSTOMER_NOT_ENABLED' }),
    );
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'account_setup_required',
      reason: 'account_not_enabled',
    });
  });

  it('reloads sanitized connections after the API persists reauthorization', async () => {
    connections.listConnections
      .mockResolvedValueOnce([connection()])
      .mockResolvedValueOnce([
        connection('30', AdPlatformConnectionStatus.REAUTH_REQUIRED),
      ]);
    connections.listAccessibleAccounts.mockRejectedValue(
      new UnauthorizedException({ code: 'GOOGLE_ADS_REAUTH_REQUIRED' }),
    );
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'reauthorization_required',
      connections: [
        connection('30', AdPlatformConnectionStatus.REAUTH_REQUIRED),
      ],
    });
  });

  it.each([
    new BadGatewayException('API failed'),
    new ConflictException({ code: 'OTHER_CONFLICT' }),
    new UnauthorizedException({ code: 'OTHER_UNAUTHORIZED' }),
    new BadGatewayException({ code: 'GOOGLE_ADS_CUSTOMER_NOT_ENABLED' }),
    new Error('network failed'),
  ])('propagates unrelated API failure: %s', async (error) => {
    connections.listAccessibleAccounts.mockRejectedValue(error);
    await expect(service.getOnboarding('20')).rejects.toBe(error);
  });

  it('returns only enabled nonmanager choices, excluding registered accounts', async () => {
    connections.listRegisteredAccounts.mockResolvedValue([registered()]);
    connections.listAccessibleAccounts.mockResolvedValue([
      advertiser,
      { ...advertiser, customerId: '2222222222' },
      { ...advertiser, customerId: '3333333333', manager: true },
      { ...advertiser, customerId: '4444444444', status: 'CANCELED' },
    ]);
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'connected',
      availableAccounts: [{ ...advertiser, customerId: '2222222222' }],
    });
  });

  it('does not call a stale registered account connected when the API has no usable account', async () => {
    connections.listRegisteredAccounts.mockResolvedValue([registered()]);
    connections.listAccessibleAccounts.mockResolvedValue([]);
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'account_setup_required',
      reason: 'no_accounts',
    });
  });

  it('keeps connected separate from quota reached', async () => {
    connections.listRegisteredAccounts.mockResolvedValue([registered()]);
    entitlement.check.mockResolvedValue({ currentUsage: 2, limit: 2 });
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'connected',
      availableAccounts: [],
      entitlement: { currentUsage: 2, limit: 2 },
    });
  });

  it.each([0, 1])(
    'requires quota for new registration at limit %s',
    async (limit) => {
      entitlement.check.mockResolvedValue({ currentUsage: limit, limit });
      expect(await service.getOnboarding('20')).toMatchObject({
        status: 'account_limit_reached',
        availableAccounts: [advertiser],
      });
    },
  );

  it('allows unlimited registration', async () => {
    entitlement.check.mockResolvedValue({ currentUsage: 100, limit: null });
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'account_selection_required',
    });
  });

  it('selects new choices on an explicitly different connection, respecting quota', async () => {
    connections.listConnections.mockResolvedValue([
      connection(),
      connection('31'),
    ]);
    connections.listRegisteredAccounts.mockResolvedValue([registered()]);
    connections.listAccessibleAccounts.mockResolvedValue([
      { ...advertiser, customerId: '2222222222' },
    ]);
    expect(await service.getOnboarding('20', '31')).toMatchObject({
      status: 'account_selection_required',
      connectionId: '31',
    });
    entitlement.check.mockResolvedValue({ currentUsage: 1, limit: 1 });
    expect(await service.getOnboarding('20', '31')).toMatchObject({
      status: 'account_limit_reached',
    });
  });

  it.each([
    AdPlatformConnectionStatus.REAUTH_REQUIRED,
    AdPlatformConnectionStatus.REVOKED,
  ])('offers %s account rebind at full quota', async (status) => {
    connections.listConnections.mockResolvedValue([
      connection('29', status),
      connection(),
    ]);
    connections.listRegisteredAccounts.mockResolvedValue([registered('29')]);
    entitlement.check.mockResolvedValue({ currentUsage: 1, limit: 1 });
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'account_selection_required',
      connectionId: '30',
      availableAccounts: [advertiser],
    });
  });

  it('still enforces quota for disconnected account reactivation', async () => {
    connections.listConnections.mockResolvedValue([
      connection('29', AdPlatformConnectionStatus.REAUTH_REQUIRED),
      connection(),
    ]);
    connections.listRegisteredAccounts.mockResolvedValue([
      registered('29', AdAccountStatus.DISCONNECTED),
    ]);
    entitlement.check.mockResolvedValue({ currentUsage: 1, limit: 1 });
    expect(await service.getOnboarding('20')).toMatchObject({
      status: 'account_limit_reached',
      availableAccounts: [advertiser],
    });
  });

  it('keeps both reconnectable and new choices visible at full quota when a rebind is possible', async () => {
    connections.listConnections.mockResolvedValue([
      connection('29', AdPlatformConnectionStatus.REAUTH_REQUIRED),
      connection(),
    ]);
    connections.listRegisteredAccounts.mockResolvedValue([registered('29')]);
    const newAccount = { ...advertiser, customerId: '2222222222' };
    connections.listAccessibleAccounts.mockResolvedValue([
      advertiser,
      newAccount,
    ]);
    entitlement.check.mockResolvedValue({ currentUsage: 1, limit: 1 });
    expect(await service.getOnboarding('20', '30')).toMatchObject({
      status: 'account_selection_required',
      availableAccounts: [advertiser, newAccount],
      entitlement: { currentUsage: 1, limit: 1 },
    });
  });

  it('does not offer accounts attached to another active connection for rebind', async () => {
    connections.listConnections.mockResolvedValue([
      connection('29'),
      connection(),
    ]);
    connections.listRegisteredAccounts.mockResolvedValue([registered('29')]);
    expect(await service.getOnboarding('20', '30')).toMatchObject({
      status: 'connected',
      availableAccounts: [],
    });
  });
});
