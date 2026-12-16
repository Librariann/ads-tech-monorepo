import {
  BadRequestException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { In } from 'typeorm';
import { AdPlatformConnection } from '../../../database/entities/advertising.entity';
import {
  AdPlatform,
  AdPlatformConnectionStatus,
  UserStatus,
  WorkspaceMemberStatus,
  WorkspaceRole,
  WorkspaceStatus,
} from '../../../database/entities/enums';
import {
  Workspace,
  WorkspaceMember,
} from '../../../database/entities/workspace.entity';
import { MetaAdsGraphError } from '../../client/graph.service';
import { MetaAdsOAuthService } from '../oauth.service';
import { MetaAdsTokenService } from '../token.service';

describe('MetaAdsOAuthService', () => {
  const graph = {
    configuration: jest.fn(),
    requiredConfig: jest.fn(),
    apiVersion: jest.fn(),
    exchangeCode: jest.fn(),
  };
  const state = { create: jest.fn(), consume: jest.fn() };
  const connections = { findOne: jest.fn(), update: jest.fn() };
  const members = { findOne: jest.fn() };
  const lockedMembers = { findOne: jest.fn() };
  const manager = {
    findOne: jest.fn(),
    getRepository: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
  };
  const dataSource = { transaction: jest.fn() };
  const config = { get: jest.fn() };
  const callback = { state: 'a'.repeat(43), code: 'private-auth-code' };
  const accessToken = 'private-meta-access-token';
  let tokens: MetaAdsTokenService;
  let service: MetaAdsOAuthService;
  let connection: AdPlatformConnection;
  let existing: AdPlatformConnection | null;
  let insideTransaction: boolean;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: new Date('2026-11-03T00:00:00Z') });
    config.get.mockImplementation((name: string, fallback: string) => {
      if (name === 'META_TOKEN_ENCRYPTION_KEY')
        return Buffer.alloc(32, 7).toString('base64');
      return fallback;
    });
    tokens = new MetaAdsTokenService(config as unknown as ConfigService);
    graph.configuration.mockReturnValue({ configured: true, missing: [] });
    graph.requiredConfig.mockImplementation(
      (name: string) =>
        ({
          META_APP_ID: 'meta-app-id',
          META_REDIRECT_URI:
            'https://backend.example/integrations/meta/oauth/callback',
        }[name]),
    );
    graph.apiVersion.mockReturnValue('v23.0');
    graph.exchangeCode.mockImplementation(async () => {
      expect(insideTransaction).toBe(false);
      return {
        accessToken,
        externalUserId: '500',
        scopes: ['ads_read'],
        expiresAt: new Date(Date.now() + 3_600_000),
      };
    });
    state.create.mockResolvedValue(callback.state);
    state.consume.mockResolvedValue({ userId: '10', workspaceId: '20' });
    members.findOne.mockResolvedValue({ id: '40' });
    lockedMembers.findOne.mockResolvedValue({ id: '40' });
    manager.getRepository.mockReturnValue(lockedMembers);
    existing = null;
    manager.findOne.mockImplementation(async (entity) =>
      entity === Workspace ? { id: '20' } : existing,
    );
    manager.create.mockImplementation((_entity, value) => ({ ...value }));
    manager.save.mockImplementation(async (value) => ({ id: '30', ...value }));
    insideTransaction = false;
    dataSource.transaction.mockImplementation(async (work) => {
      insideTransaction = true;
      try {
        return await work(manager);
      } finally {
        insideTransaction = false;
      }
    });
    connection = Object.assign(new AdPlatformConnection(), {
      id: '30',
      workspaceId: '20',
      platform: AdPlatform.META_ADS,
      status: AdPlatformConnectionStatus.ACTIVE,
      scopes: ['ads_read'],
      tokenExpiresAt: new Date(Date.now() + 3_600_000),
      accessTokenCiphertext: tokens.encrypt(accessToken),
    });
    connections.findOne.mockResolvedValue(connection);
    service = new MetaAdsOAuthService(
      config as never,
      graph as never,
      state as never,
      tokens,
      dataSource as never,
      connections as never,
      members as never,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each(['provider', 'encryption'])(
    'rejects missing %s configuration before reserving Redis state',
    async (missing) => {
      if (missing === 'provider')
        graph.configuration.mockReturnValue({
          configured: false,
          missing: ['META_APP_SECRET'],
        });
      else config.get.mockReturnValue('');
      await expect(
        service.createAuthorizationUrl('10', '20'),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'META_ADS_NOT_CONFIGURED' }),
      });
      expect(state.create).not.toHaveBeenCalled();
      expect(graph.exchangeCode).not.toHaveBeenCalled();
    },
  );

  it('exposes only missing config names, not secrets', () => {
    graph.configuration.mockReturnValue({
      configured: false,
      missing: ['META_APP_SECRET'],
    });
    config.get.mockReturnValue('');
    expect(service.configuration()).toEqual({
      configured: false,
      missing: ['META_APP_SECRET', 'META_TOKEN_ENCRYPTION_KEY'],
    });
  });

  it('binds OAuth state to the authenticated workspace and requests read scope', async () => {
    const result = await service.createAuthorizationUrl('10', '20');
    const url = new URL(result.authorizationUrl);
    expect(state.create).toHaveBeenCalledWith({
      userId: '10',
      workspaceId: '20',
    });
    expect(url.origin + url.pathname).toBe(
      'https://www.facebook.com/v23.0/dialog/oauth',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'meta-app-id',
      redirect_uri: 'https://backend.example/integrations/meta/oauth/callback',
      response_type: 'code',
      state: callback.state,
      scope: 'ads_read',
    });
    expect(JSON.stringify(result)).not.toContain('app-secret');
  });

  it('includes the optional login configuration without expanding scopes', async () => {
    const get = config.get.getMockImplementation();
    config.get.mockImplementation((name, fallback) =>
      name === 'META_LOGIN_CONFIG_ID'
        ? '  login-config  '
        : get(name, fallback),
    );
    const result = await service.createAuthorizationUrl('10', '20');
    const params = new URL(result.authorizationUrl).searchParams;
    expect(params.get('config_id')).toBe('login-config');
    expect(params.get('scope')).toBe('ads_read');
  });

  it('rejects invalid/replayed state before membership, exchange, or persistence', async () => {
    state.consume.mockRejectedValue(new UnauthorizedException());
    await expect(service.handleCallback(callback)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(members.findOne).not.toHaveBeenCalled();
    expect(graph.exchangeCode).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('blocks revoked or downgraded membership before exchanging the code', async () => {
    members.findOne.mockResolvedValue(null);
    await expect(service.handleCallback(callback)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(members.findOne).toHaveBeenCalledWith({
      where: {
        userId: '10',
        workspaceId: '20',
        status: WorkspaceMemberStatus.ACTIVE,
        role: In([WorkspaceRole.OWNER, WorkspaceRole.ADMIN]),
        workspace: { status: WorkspaceStatus.ACTIVE },
        user: { status: UserStatus.ACTIVE },
      },
    });
    expect(graph.exchangeCode).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('rechecks membership under the workspace lock after exchange', async () => {
    lockedMembers.findOne.mockResolvedValue(null);
    await expect(service.handleCallback(callback)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(manager.findOne).toHaveBeenNthCalledWith(1, Workspace, {
      where: { id: '20', status: WorkspaceStatus.ACTIVE },
      lock: { mode: 'pessimistic_write' },
    });
    expect(manager.getRepository).toHaveBeenCalledWith(WorkspaceMember);
    expect(lockedMembers.findOne).toHaveBeenCalledWith(
      members.findOne.mock.calls[0][0],
    );
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('does not save when the workspace disappears while exchanging the code', async () => {
    manager.findOne.mockResolvedValue(null);
    await expect(service.handleCallback(callback)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(manager.save).not.toHaveBeenCalled();
  });

  it.each([
    [
      { state: callback.state, error: 'access_denied', code: 'ignored' },
      BadRequestException,
    ],
    [{ state: callback.state }, UnauthorizedException],
  ])(
    'consumes denied or incomplete callbacks without a token exchange %j',
    async (input, errorType) => {
      await expect(service.handleCallback(input)).rejects.toBeInstanceOf(
        errorType,
      );
      expect(state.consume).toHaveBeenCalledWith(callback.state);
      expect(graph.exchangeCode).not.toHaveBeenCalled();
      expect(manager.save).not.toHaveBeenCalled();
    },
  );

  it('exchanges outside the transaction, encrypts persisted credentials, and returns only identifiers', async () => {
    await expect(service.handleCallback(callback)).resolves.toEqual({
      workspaceId: '20',
      connectionId: '30',
    });
    expect(graph.exchangeCode).toHaveBeenCalledWith(callback.code);
    expect(graph.exchangeCode.mock.invocationCallOrder[0]).toBeLessThan(
      dataSource.transaction.mock.invocationCallOrder[0],
    );
    const saved = manager.save.mock.calls[0][0];
    expect(saved).toMatchObject({
      workspaceId: '20',
      externalUserId: '500',
      platform: AdPlatform.META_ADS,
      createdById: '10',
      refreshTokenCiphertext: null,
      status: AdPlatformConnectionStatus.ACTIVE,
    });
    expect(saved.accessTokenCiphertext).not.toContain(accessToken);
    expect(tokens.decrypt(saved.accessTokenCiphertext)).toBe(accessToken);
  });

  it('reconnects the same external identity in-place to preserve existing account bindings', async () => {
    existing = Object.assign(new AdPlatformConnection(), connection, {
      id: '9007199254740993',
      externalUserId: '500',
      createdById: '11',
      status: AdPlatformConnectionStatus.REAUTH_REQUIRED,
      lastErrorCode: 'META_ADS_REAUTH_REQUIRED',
    });
    await expect(service.handleCallback(callback)).resolves.toEqual({
      workspaceId: '20',
      connectionId: existing.id,
    });
    expect(manager.findOne).toHaveBeenCalledWith(AdPlatformConnection, {
      where: {
        workspaceId: '20',
        platform: AdPlatform.META_ADS,
        externalUserId: '500',
      },
    });
    expect(manager.create).not.toHaveBeenCalled();
    expect(manager.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: existing.id,
        createdById: '11',
        status: AdPlatformConnectionStatus.ACTIVE,
        lastErrorCode: null,
      }),
    );
  });

  it('looks up credentials with both workspace and platform isolation', async () => {
    await expect(service.getAccessToken('20', '30')).resolves.toBe(accessToken);
    expect(connections.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: '30', workspaceId: '20', platform: AdPlatform.META_ADS },
        select: expect.objectContaining({ accessTokenCiphertext: true }),
      }),
    );
    connections.findOne.mockResolvedValue(null);
    await expect(service.getAccessToken('21', '30')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(connections.update).not.toHaveBeenCalled();
  });

  it.each([
    { tokenExpiresAt: new Date('2026-11-02T23:59:59Z') },
    { tokenExpiresAt: new Date('2026-11-03T00:01:00Z') },
    { tokenExpiresAt: null },
    { scopes: ['public_profile'] },
    { accessTokenCiphertext: 'corrupt-ciphertext' },
  ])(
    'persists reauthorization for unusable credentials %j before doing work',
    async (override) => {
      Object.assign(connection, override);
      const work = jest.fn();
      await expect(
        service.withAccessToken('20', '30', work),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'META_ADS_REAUTH_REQUIRED' }),
      });
      expect(connections.update).toHaveBeenCalledWith(
        {
          id: '30',
          workspaceId: '20',
          platform: AdPlatform.META_ADS,
          accessTokenCiphertext: connection.accessTokenCiphertext,
        },
        {
          status: AdPlatformConnectionStatus.REAUTH_REQUIRED,
          lastErrorCode: 'META_ADS_REAUTH_REQUIRED',
        },
      );
      expect(work).not.toHaveBeenCalled();
    },
  );

  it('accepts ads_management as a sufficient scope', async () => {
    connection.scopes = ['ads_management'];
    await expect(service.getAccessToken('20', '30')).resolves.toBe(accessToken);
    expect(connections.update).not.toHaveBeenCalled();
  });

  it('rejects inactive connections without decrypting or rewriting credentials', async () => {
    connection.status = AdPlatformConnectionStatus.REAUTH_REQUIRED;
    const decrypt = jest.spyOn(tokens, 'decrypt');
    await expect(service.getAccessToken('20', '30')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(decrypt).not.toHaveBeenCalled();
    expect(connections.update).not.toHaveBeenCalled();
  });

  it('does not invalidate credentials when local encryption configuration is missing', async () => {
    config.get.mockReturnValue('');
    await expect(service.getAccessToken('20', '30')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(connections.update).not.toHaveBeenCalled();
  });

  it('marks provider-revoked credentials using a ciphertext compare-and-set', async () => {
    await expect(
      service.withAccessToken('20', '30', async () => {
        throw new MetaAdsGraphError('META_ADS_REAUTH_REQUIRED', 401, true);
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(connections.update).toHaveBeenCalledWith(
      expect.objectContaining({
        accessTokenCiphertext: connection.accessTokenCiphertext,
      }),
      expect.objectContaining({
        status: AdPlatformConnectionStatus.REAUTH_REQUIRED,
      }),
    );
  });

  it('does not invalidate a newer token when an in-flight old credential fails', async () => {
    const replacement = tokens.encrypt('newer-private-access-token');
    const work = jest.fn(async () => {
      connections.findOne.mockResolvedValue({
        accessTokenCiphertext: replacement,
      });
      throw new MetaAdsGraphError('META_ADS_REAUTH_REQUIRED', 401, true);
    });
    await expect(
      service.withAccessToken('20', '30', work),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(work).toHaveBeenCalledWith(accessToken);
    expect(connections.findOne).toHaveBeenLastCalledWith({
      where: { id: '30', workspaceId: '20', platform: AdPlatform.META_ADS },
      select: { accessTokenCiphertext: true },
    });
    expect(connections.update).not.toHaveBeenCalled();
  });

  it('keeps a compare-and-set predicate when a reconnect wins just before invalidation', async () => {
    connections.update.mockResolvedValue({ affected: 0 });
    await expect(
      service.withAccessToken('20', '30', async () => {
        throw new MetaAdsGraphError('META_ADS_REAUTH_REQUIRED', 401, true);
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(connections.update.mock.calls[0][0]).toEqual({
      id: '30',
      workspaceId: '20',
      platform: AdPlatform.META_ADS,
      accessTokenCiphertext: connection.accessTokenCiphertext,
    });
  });

  it('sanitizes non-credential provider errors without invalidating a usable token', async () => {
    let caught: HttpException;
    try {
      await service.withAccessToken('20', '30', async () => {
        throw new MetaAdsGraphError('META_ADS_UNAVAILABLE', 503);
      });
    } catch (error) {
      caught = error as HttpException;
    }
    expect(caught).toBeInstanceOf(HttpException);
    expect(caught.getStatus()).toBe(503);
    expect(caught.getResponse()).toEqual({
      code: 'META_ADS_UNAVAILABLE',
      message: 'Meta Ads request could not be completed',
    });
    expect(connections.update).not.toHaveBeenCalled();
  });
});
