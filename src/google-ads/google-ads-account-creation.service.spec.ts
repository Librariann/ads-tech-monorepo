import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import {
  ActiveSubscriptionRequiredException,
  EntitlementLimitExceededException,
} from '../billing/entitlement-errors';
import { EntitlementResource } from '../database/entities/enums';
import {
  GoogleAdsAccountCreation,
  RESERVED_CREATION_STATUSES,
} from '../database/entities/google-ads-account-creation.entity';
import { Workspace } from '../database/entities/workspace.entity';
import { GoogleAdsAccountCreationService } from './google-ads-account-creation.service';
import { GoogleAdsCreationError } from './google-ads-account-provider.service';

describe('Google Ads durable account creation journal', () => {
  const input = {
    requestId: '51e6be80-f058-46fe-a281-c9444ec9be38',
    name: 'Advertiser',
    currencyCode: 'KRW',
    timeZone: 'Asia/Seoul',
    invitationEmail: 'admin@example.com',
    invitationConsent: true as const,
  };
  const context = {
    customerId: '1111111111',
    headers: { Authorization: 'Bearer operator-secret' },
  };
  let rows: Map<string, GoogleAdsAccountCreation>;
  let tail: Promise<unknown>;
  let limit: number;
  let registered: number;
  let failSave: (row: GoogleAdsAccountCreation) => boolean;
  let inTransaction: boolean;
  const repository = {
    findOne: jest.fn(async ({ where }) => {
      const match = [...rows.values()].find(
        (row) =>
          row.workspaceId === where.workspaceId &&
          (!where.id || row.id === where.id) &&
          (!where.requestId || row.requestId === where.requestId) &&
          (!where.status || where.status.value.includes(row.status)),
      );
      return match ? { ...match } : null;
    }),
    findOneOrFail: jest.fn(async (options) => {
      const row = await repository.findOne(options);
      if (!row) throw new Error('Missing row');
      return row;
    }),
    create: jest.fn((value) => value),
    save: jest.fn(async (row) => {
      if (failSave(row)) throw new Error('Database unavailable');
      const result = {
        createdAt: new Date(),
        ...row,
        id: row.id ?? String(rows.size + 1),
        updatedAt: new Date(),
      };
      rows.set(result.id, { ...result });
      return { ...result };
    }),
  };
  const manager = {
    findOne: jest.fn(async (entity, options) =>
      entity === Workspace
        ? { id: options.where.id }
        : repository.findOne(options),
    ),
    findOneOrFail: jest.fn(async (_entity, options) =>
      repository.findOneOrFail(options),
    ),
    getRepository: jest.fn(() => repository),
    save: repository.save,
  };
  const dataSource = {
    transaction: jest.fn((callback) => {
      const result = tail.then(async () => {
        inTransaction = true;
        const snapshot = new Map(rows);
        try {
          return await callback(manager);
        } catch (error) {
          rows = snapshot;
          throw error;
        } finally {
          inTransaction = false;
        }
      });
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    }),
  };
  const entitlement = {
    check: jest.fn(),
    assertCanConsume: jest.fn(async () => {
      const usage =
        registered +
        [...rows.values()].filter((row) =>
          RESERVED_CREATION_STATUSES.includes(row.status),
        ).length;
      if (usage + 1 > limit)
        throw new EntitlementLimitExceededException(
          EntitlementResource.AD_ACCOUNTS,
          usage,
          1,
          limit,
        );
    }),
  };
  const provider = {
    prepare: jest.fn(),
    managerContext: jest.fn(),
    create: jest.fn(),
    invite: jest.fn(),
    classify: jest.fn((error) =>
      error instanceof GoogleAdsCreationError
        ? error
        : new GoogleAdsCreationError(
            'GOOGLE_ADS_UPSTREAM_UNAVAILABLE',
            'temporarily_unavailable',
            true,
          ),
    ),
  };
  const service = new GoogleAdsAccountCreationService(
    dataSource as never,
    entitlement as never,
    provider as never,
    repository as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    rows = new Map();
    tail = Promise.resolve();
    limit = 2;
    registered = 0;
    failSave = () => false;
    inTransaction = false;
    entitlement.check.mockReset();
    provider.prepare.mockReset().mockResolvedValue(context);
    provider.managerContext.mockReset().mockResolvedValue(context);
    provider.create.mockReset().mockResolvedValue('2222222222');
    provider.invite.mockReset().mockResolvedValue(undefined);
  });

  it('reserves before creation and durably saves the customer ID before sending the ADMIN invitation', async () => {
    provider.create.mockImplementationOnce(async () => {
      expect([...rows.values()][0]).toMatchObject({
        status: 'creating',
        customerId: null,
      });
      return '2222222222';
    });
    provider.invite.mockImplementationOnce(async () => {
      expect([...rows.values()][0]).toMatchObject({
        status: 'created',
        customerId: '2222222222',
        invitationStatus: 'unknown',
      });
    });
    const result = await service.create('20', '10', input);
    expect(result).toMatchObject({
      status: 'created',
      customerId: '2222222222',
      invitationStatus: 'sent',
    });
    expect(result).not.toHaveProperty('requestHash');
    expect(result).not.toHaveProperty('workspaceId');
    expect(JSON.stringify(result)).not.toContain('operator-secret');
    expect(
      entitlement.assertCanConsume.mock.invocationCallOrder[0],
    ).toBeLessThan(provider.prepare.mock.invocationCallOrder[0]);
    expect(manager.findOne).toHaveBeenCalledWith(Workspace, {
      where: { id: '20' },
      lock: { mode: 'pessimistic_write' },
    });
  });

  it('replays the same journal without creating or inviting again', async () => {
    const first = await service.create('20', '10', input);
    expect(await service.create('20', '11', input)).toEqual(first);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(provider.invite).toHaveBeenCalledTimes(1);
    expect(provider.prepare).toHaveBeenCalledTimes(1);
  });

  it('rejects payload changes for the same idempotency key', async () => {
    await service.create('20', '10', input);
    await expect(
      service.create('20', '10', {
        ...input,
        invitationEmail: 'other@example.com',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'GOOGLE_ADS_ACCOUNT_CREATION_REQUEST_MISMATCH',
      }),
    });
    expect(provider.create).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent same-key requests to one external creation', async () => {
    const results = await Promise.all([
      service.create('20', '10', input),
      service.create('20', '10', input),
    ]);
    expect(results[0].id).toBe(results[1].id);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(provider.invite).toHaveBeenCalledTimes(1);
  });

  it('blocks concurrent different keys while a reservation is unresolved', async () => {
    const results = await Promise.allSettled([
      service.create('20', '10', input),
      service.create('20', '10', {
        ...input,
        requestId: '81575c45-147d-4e39-ac5d-5716b74e61ce',
      }),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(1);
  });

  it('enforces shared account quota before contacting Google or saving a reservation', async () => {
    registered = 2;
    await expect(service.create('20', '10', input)).rejects.toBeInstanceOf(
      EntitlementLimitExceededException,
    );
    expect(provider.prepare).not.toHaveBeenCalled();
    expect(provider.create).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });

  it('keeps Google preflight outside the workspace transaction, then rechecks concurrent quota usage', async () => {
    limit = 1;
    provider.prepare.mockImplementationOnce(async () => {
      expect(inTransaction).toBe(false);
      registered = 1;
      return context;
    });
    await expect(service.create('20', '10', input)).rejects.toBeInstanceOf(
      EntitlementLimitExceededException,
    );
    expect(entitlement.assertCanConsume).toHaveBeenNthCalledWith(
      1,
      '20',
      EntitlementResource.AD_ACCOUNTS,
      1,
    );
    expect(entitlement.assertCanConsume).toHaveBeenNthCalledWith(
      2,
      '20',
      EntitlementResource.AD_ACCOUNTS,
      1,
      manager,
    );
    expect(rows.size).toBe(0);
    expect(provider.create).not.toHaveBeenCalled();
  });

  it('can replay a durable request even if operator configuration subsequently disappears', async () => {
    const first = await service.create('20', '10', input);
    provider.prepare
      .mockReset()
      .mockRejectedValue(
        new GoogleAdsCreationError(
          'GOOGLE_ADS_ACCOUNT_CREATION_NOT_CONFIGURED',
          'not_configured',
        ),
      );
    expect(await service.create('20', '10', input)).toEqual(first);
    expect(provider.prepare).not.toHaveBeenCalled();
  });

  it('never creates an external account if committing the reservation fails', async () => {
    failSave = (row) => row.status === 'creating';
    await expect(service.create('20', '10', input)).rejects.toThrow(
      'Database unavailable',
    );
    expect(rows.size).toBe(0);
    expect(provider.create).not.toHaveBeenCalled();
  });

  it('rejects missing consent before any external request', async () => {
    await expect(
      service.create('20', '10', {
        ...input,
        invitationConsent: false,
      } as never),
    ).rejects.toThrow('consent');
    expect(provider.prepare).not.toHaveBeenCalled();
  });

  it('does not contact Google when the subscription is inactive', async () => {
    entitlement.assertCanConsume.mockRejectedValueOnce(
      new ActiveSubscriptionRequiredException(),
    );
    await expect(service.create('20', '10', input)).rejects.toBeInstanceOf(
      ActiveSubscriptionRequiredException,
    );
    expect(provider.prepare).not.toHaveBeenCalled();
  });

  it('returns a safe 503 and creates no journal for unavailable manager configuration', async () => {
    provider.prepare.mockRejectedValueOnce(
      new GoogleAdsCreationError(
        'GOOGLE_ADS_ACCOUNT_CREATION_NOT_CONFIGURED',
        'not_configured',
      ),
    );
    await expect(service.create('20', '10', input)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(rows.size).toBe(0);
    expect(provider.create).not.toHaveBeenCalled();
  });

  it('marks network uncertainty as unknown, retains the reservation, and never reissues creation', async () => {
    provider.create.mockRejectedValueOnce(
      new Error('timeout after outbound write'),
    );
    const first = await service.create('20', '10', input);
    expect(first).toMatchObject({
      status: 'unknown',
      errorCode: 'GOOGLE_ADS_ACCOUNT_CREATION_UNKNOWN',
    });
    expect(await service.create('20', '10', input)).toEqual(first);
    await expect(
      service.create('20', '10', {
        ...input,
        requestId: '81575c45-147d-4e39-ac5d-5716b74e61ce',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(provider.invite).not.toHaveBeenCalled();
  });

  it('leaves a durable creating barrier when customer persistence fails after external success', async () => {
    failSave = (row) => row.status === 'created';
    const result = await service.create('20', '10', input);
    expect(result).toMatchObject({
      status: 'unknown',
      errorCode: 'GOOGLE_ADS_ACCOUNT_CREATION_UNKNOWN',
    });
    expect([...rows.values()][0]).toMatchObject({
      status: 'creating',
      customerId: null,
    });
    const replay = await service.create('20', '10', input);
    expect(replay).toMatchObject({
      status: 'creating',
      errorCode: 'GOOGLE_ADS_ACCOUNT_CREATION_IN_PROGRESS',
    });
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(provider.invite).not.toHaveBeenCalled();
  });

  it('releases only a definitive creation failure, allowing a new request', async () => {
    provider.create.mockRejectedValueOnce(
      new GoogleAdsCreationError(
        'GOOGLE_ADS_ACCOUNT_CREATION_NOT_ELIGIBLE',
        'not_eligible',
      ),
    );
    expect(await service.create('20', '10', input)).toMatchObject({
      status: 'failed',
    });
    expect(
      await service.create('20', '10', {
        ...input,
        requestId: '81575c45-147d-4e39-ac5d-5716b74e61ce',
      }),
    ).toMatchObject({ status: 'created' });
    expect(provider.create).toHaveBeenCalledTimes(2);
  });

  it('preserves the customer on invitation failure, replays without reinviting, and permits an explicitly consented retry', async () => {
    provider.invite.mockRejectedValueOnce(
      new GoogleAdsCreationError(
        'GOOGLE_ADS_REQUEST_REJECTED',
        'temporarily_unavailable',
      ),
    );
    const first = await service.create('20', '10', input);
    expect(first).toMatchObject({
      status: 'created',
      customerId: '2222222222',
      invitationStatus: 'failed',
    });
    await service.create('20', '10', input);
    expect(provider.invite).toHaveBeenCalledTimes(1);
    expect(
      await service.retryInvitation('20', first.id, {
        invitationConsent: true,
      }),
    ).toMatchObject({ invitationStatus: 'sent' });
    expect(provider.invite).toHaveBeenLastCalledWith(
      context,
      '2222222222',
      input.invitationEmail,
    );
    expect(provider.create).toHaveBeenCalledTimes(1);
    await expect(
      service.retryInvitation('20', first.id, { invitationConsent: true }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('never retries an unknown invitation', async () => {
    provider.invite.mockRejectedValueOnce(new Error('network uncertainty'));
    const result = await service.create('20', '10', input);
    expect(result.invitationStatus).toBe('unknown');
    await expect(
      service.retryInvitation('20', result.id, { invitationConsent: true }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(provider.invite).toHaveBeenCalledTimes(1);
  });

  it('serializes explicit invitation retries and scopes lookup to the requesting workspace', async () => {
    provider.invite.mockRejectedValueOnce(
      new GoogleAdsCreationError(
        'GOOGLE_ADS_REQUEST_REJECTED',
        'temporarily_unavailable',
      ),
    );
    const first = await service.create('20', '10', input);
    provider.managerContext.mockImplementation(async () => {
      expect(inTransaction).toBe(false);
      return context;
    });
    await expect(
      service.retryInvitation('21', first.id, { invitationConsent: true }),
    ).rejects.toThrow('not found');
    const retries = await Promise.allSettled([
      service.retryInvitation('20', first.id, { invitationConsent: true }),
      service.retryInvitation('20', first.id, { invitationConsent: true }),
    ]);
    expect(
      retries.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(provider.invite).toHaveBeenCalledTimes(2);
  });

  it('keeps invitation uncertainty durable when persisting a successful send fails', async () => {
    failSave = (row) => row.invitationStatus === 'sent';
    const result = await service.create('20', '10', input);
    expect(result.invitationStatus).toBe('unknown');
    expect([...rows.values()][0].invitationStatus).toBe('unknown');
    await expect(
      service.retryInvitation('20', result.id, { invitationConsent: true }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(provider.invite).toHaveBeenCalledTimes(1);
  });

  it.each([
    'not_configured',
    'not_eligible',
    'manager_access_required',
    'temporarily_unavailable',
  ] as const)(
    'returns latestRequest even with %s availability',
    async (availability) => {
      await service.create('20', '10', input);
      provider.prepare.mockRejectedValueOnce(
        new GoogleAdsCreationError('SAFE_CODE', availability),
      );
      expect(await service.availability('20')).toMatchObject({
        availability,
        latestRequest: { customerId: '2222222222' },
      });
    },
  );

  it('returns latestRequest for subscription_required without probing Google', async () => {
    await service.create('20', '10', input);
    provider.prepare.mockClear();
    entitlement.check.mockRejectedValueOnce(
      new ActiveSubscriptionRequiredException(),
    );
    expect(await service.availability('20')).toMatchObject({
      availability: 'subscription_required',
      latestRequest: { status: 'created' },
    });
    expect(provider.prepare).not.toHaveBeenCalled();
  });

  it('uses only a validate-only probe for available state', async () => {
    expect(await service.availability('20')).toEqual({
      availability: 'available',
    });
    expect(provider.prepare).toHaveBeenCalledWith();
    expect(provider.create).not.toHaveBeenCalled();
    expect(provider.invite).not.toHaveBeenCalled();
  });
});
