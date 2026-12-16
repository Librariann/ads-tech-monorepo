import {
  ExecutionContext,
  ForbiddenException,
  INestApplication,
  ServiceUnavailableException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { ActiveSubscriptionRequiredException } from '../../billing/entitlement-errors';
import { EntitlementService } from '../../billing/entitlement.service';
import {
  EntitlementResource,
  WorkspaceRole,
} from '../../database/entities/enums';
import { WorkspaceMemberGuard } from '../../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../../workspaces/guards/workspace-role.guard';
import { MetaAdsConnectionsService } from '../accounts/connections.service';
import {
  MetaAdsController,
  MetaAdsOAuthCallbackController,
} from '../meta-ads.controller';
import { MetaAdsOAuthService } from '../auth/oauth.service';
import { MetaAdsReportingService } from '../reporting/reporting.service';

describe('Meta Ads controllers (HTTP)', () => {
  const base = '/workspaces/20/integrations/meta';
  const callbackPath = '/integrations/meta/oauth/callback';
  const state = 'a'.repeat(43);
  const input = { connectionId: '30', externalAccountId: '9007199254740993' };
  const oauth = {
    configuration: jest.fn(),
    createAuthorizationUrl: jest.fn(),
    handleCallback: jest.fn(),
  };
  const connections = {
    listConnections: jest.fn(),
    listAccessibleAccounts: jest.fn(),
    listRegisteredAccounts: jest.fn(),
    register: jest.fn(),
  };
  const reporting = { getReport: jest.fn() };
  const entitlement = { check: jest.fn() };
  let app: INestApplication;
  let role: WorkspaceRole;
  let authenticated: boolean;
  let member: boolean;

  const managementRoutes = [
    ['post', '/oauth/start'],
    ['get', '/connections'],
    ['get', '/connections/30/available-accounts'],
    ['post', '/accounts'],
  ] as const;
  const readRoutes = [
    ['get', '/configuration'],
    ['get', '/accounts'],
    ['get', '/report?accountId=50'],
  ] as const;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [MetaAdsController, MetaAdsOAuthCallbackController],
      providers: [
        WorkspaceRoleGuard,
        { provide: MetaAdsOAuthService, useValue: oauth },
        { provide: MetaAdsConnectionsService, useValue: connections },
        { provide: MetaAdsReportingService, useValue: reporting },
        { provide: EntitlementService, useValue: entitlement },
        {
          provide: ConfigService,
          useValue: { get: () => 'https://frontend.example/' },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          if (!authenticated) throw new UnauthorizedException();
          context.switchToHttp().getRequest().user = { id: '10' };
          return true;
        },
      })
      .overrideGuard(WorkspaceMemberGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest();
          if (!member || req.params.workspaceId !== '20')
            throw new ForbiddenException();
          req.workspaceContext = {
            workspace: { id: '20' },
            membership: { role },
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    role = WorkspaceRole.OWNER;
    authenticated = true;
    member = true;
    oauth.configuration.mockReturnValue({ configured: true, missing: [] });
    oauth.createAuthorizationUrl.mockResolvedValue({
      authorizationUrl: 'https://www.facebook.com/test',
    });
    oauth.handleCallback.mockResolvedValue({
      workspaceId: '20',
      connectionId: '30',
    });
    connections.listConnections.mockResolvedValue([]);
    connections.listAccessibleAccounts.mockResolvedValue([]);
    connections.listRegisteredAccounts.mockResolvedValue([]);
    connections.register.mockResolvedValue({ id: '50' });
    reporting.getReport.mockResolvedValue({
      platform: 'meta',
      campaigns: [],
      totals: { spend: '0', reach: null },
    });
    entitlement.check.mockResolvedValue({ currentUsage: 1, limit: 1 });
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
    'allows management and read routes for %s',
    async (allowedRole) => {
      role = allowedRole;
      for (const [method, path] of [...managementRoutes, ...readRoutes]) {
        await request(app.getHttpServer())
          [method](`${base}${path}`)
          .send(method === 'post' && path === '/accounts' ? input : undefined)
          .expect(method === 'post' ? 201 : 200)
          .expect('Cache-Control', 'private, no-store');
      }
      expect(oauth.createAuthorizationUrl).toHaveBeenCalledWith('10', '20');
      expect(connections.listConnections).toHaveBeenCalledWith('20');
      expect(connections.listAccessibleAccounts).toHaveBeenCalledWith(
        '20',
        '30',
      );
      expect(connections.listRegisteredAccounts).toHaveBeenCalledWith('20');
      expect(connections.register).toHaveBeenCalledWith('20', input);
      expect(reporting.getReport).toHaveBeenCalledWith('20', {
        accountId: '50',
      });
    },
  );

  it.each([WorkspaceRole.MARKETER, WorkspaceRole.VIEWER])(
    'allows read-only routes but blocks management for %s',
    async (readRole) => {
      role = readRole;
      for (const [method, path] of managementRoutes) {
        await request(app.getHttpServer())
          [method](`${base}${path}`)
          .send(input)
          .expect(403);
      }
      for (const [method, path] of readRoutes) {
        await request(app.getHttpServer())
          [method](`${base}${path}`)
          .expect(200);
      }
      expect(oauth.configuration).toHaveBeenCalled();
      expect(oauth.createAuthorizationUrl).not.toHaveBeenCalled();
      expect(connections.listConnections).not.toHaveBeenCalled();
      expect(connections.listAccessibleAccounts).not.toHaveBeenCalled();
      expect(connections.register).not.toHaveBeenCalled();
      expect(entitlement.check).not.toHaveBeenCalled();
    },
  );

  it.each(['authentication', 'membership'])(
    'requires %s on every workspace route before services are invoked',
    async (guard) => {
      authenticated = guard !== 'authentication';
      member = guard !== 'membership';
      for (const [method, path] of [...managementRoutes, ...readRoutes]) {
        await request(app.getHttpServer())
          [method](`${base}${path}`)
          .send(input)
          .expect(authenticated ? 403 : 401);
      }
      for (const mock of [
        ...Object.values(oauth),
        ...Object.values(connections),
        ...Object.values(reporting),
        entitlement.check,
      ]) {
        expect(mock).not.toHaveBeenCalled();
      }
    },
  );

  it('blocks another workspace before report or connection access', async () => {
    await request(app.getHttpServer())
      .get('/workspaces/21/integrations/meta/report?accountId=50')
      .expect(403);
    await request(app.getHttpServer())
      .get('/workspaces/21/integrations/meta/connections')
      .expect(403);
    expect(reporting.getReport).not.toHaveBeenCalled();
    expect(connections.listConnections).not.toHaveBeenCalled();
  });

  it('checks subscription with zero incremental quota before starting OAuth', async () => {
    await request(app.getHttpServer()).post(`${base}/oauth/start`).expect(201);
    expect(entitlement.check).toHaveBeenCalledWith(
      '20',
      EntitlementResource.AD_ACCOUNTS,
      0,
    );
    expect(entitlement.check.mock.invocationCallOrder[0]).toBeLessThan(
      oauth.createAuthorizationUrl.mock.invocationCallOrder[0],
    );
  });

  it('does not reserve OAuth state without an active subscription', async () => {
    entitlement.check.mockRejectedValue(
      new ActiveSubscriptionRequiredException(),
    );
    await request(app.getHttpServer()).post(`${base}/oauth/start`).expect(402);
    expect(oauth.createAuthorizationUrl).not.toHaveBeenCalled();
  });

  it('returns explicit missing configuration without exposing credentials', async () => {
    oauth.createAuthorizationUrl.mockRejectedValue(
      new ServiceUnavailableException({
        code: 'META_ADS_NOT_CONFIGURED',
        message: 'Meta Ads is not configured',
      }),
    );
    const response = await request(app.getHttpServer())
      .post(`${base}/oauth/start`)
      .expect(503);
    expect(response.body).toEqual({
      code: 'META_ADS_NOT_CONFIGURED',
      message: 'Meta Ads is not configured',
    });
  });

  it.each([
    {},
    { connectionId: 30 },
    { connectionId: null },
    { connectionId: '0' },
    { connectionId: '01' },
    { connectionId: '-1' },
    { connectionId: '1e3' },
    { externalAccountId: 123 },
    { externalAccountId: 'act_123' },
    { externalAccountId: '0' },
    { externalAccountId: '1'.repeat(41) },
    { connectionId: ['30', '31'] },
    { workspaceId: '21' },
    { accessToken: 'private-token' },
    { currency: 'KRW' },
    { name: 'Unverified name' },
  ])(
    'rejects malformed or injected registration fields %j',
    async (overrides) => {
      const body = Object.keys(overrides).length
        ? { ...input, ...overrides }
        : {};
      await request(app.getHttpServer())
        .post(`${base}/accounts`)
        .send(body)
        .expect(400);
      expect(connections.register).not.toHaveBeenCalled();
    },
  );

  it.each(['0', '-1', '01', 'abc', '1.5', '9223372036854775808'])(
    'rejects invalid connection path ID %s before discovery',
    async (id) => {
      await request(app.getHttpServer())
        .get(`${base}/connections/${id}/available-accounts`)
        .expect(404);
      expect(connections.listAccessibleAccounts).not.toHaveBeenCalled();
    },
  );

  it('rejects overflowing bigint IDs even if the DTO shape matches', async () => {
    await request(app.getHttpServer())
      .post(`${base}/accounts`)
      .send({ ...input, connectionId: '9223372036854775808' })
      .expect(404);
    await request(app.getHttpServer())
      .get(`${base}/report?accountId=9223372036854775808`)
      .expect(404);
    expect(connections.register).not.toHaveBeenCalled();
    expect(reporting.getReport).not.toHaveBeenCalled();
  });

  it('preserves bigint identifiers without numeric coercion', async () => {
    const id = '9007199254740993';
    await request(app.getHttpServer())
      .get(`${base}/connections/${id}/available-accounts`)
      .expect(200);
    await request(app.getHttpServer())
      .post(`${base}/accounts`)
      .send({ ...input, connectionId: id })
      .expect(201);
    await request(app.getHttpServer())
      .get(`${base}/report?accountId=${id}`)
      .expect(200);
    expect(connections.listAccessibleAccounts).toHaveBeenCalledWith('20', id);
    expect(connections.register).toHaveBeenCalledWith('20', {
      ...input,
      connectionId: id,
    });
    expect(reporting.getReport).toHaveBeenCalledWith('20', { accountId: id });
  });

  it.each([
    '',
    'accountId=0',
    'accountId=01',
    'accountId=1e3',
    'accountId=50&accountId=51',
    'accountId=50&dateFrom=2026-1-01',
    'accountId=50&dateFrom=2026-11-01&dateFrom=2026-11-02',
    'accountId=50&workspaceId=21',
    'accountId=50&accessToken=private-token',
  ])('rejects invalid report DTO query %s', async (query) => {
    await request(app.getHttpServer())
      .get(`${base}/report?${query}`)
      .expect(400);
    expect(reporting.getReport).not.toHaveBeenCalled();
  });

  it('passes explicit report dates unchanged to the scoped service', async () => {
    await request(app.getHttpServer())
      .get(`${base}/report?accountId=50&dateFrom=2026-11-01&dateTo=2026-11-02`)
      .expect(200);
    expect(reporting.getReport).toHaveBeenCalledWith('20', {
      accountId: '50',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-02',
    });
  });

  it('allows the state-authenticated callback without JWT or current membership guards', async () => {
    authenticated = false;
    member = false;
    const response = await request(app.getHttpServer())
      .get(callbackPath)
      .query({ state, code: 'private-auth-code' })
      .expect(302);
    expect(oauth.handleCallback).toHaveBeenCalledWith({
      state,
      code: 'private-auth-code',
    });
    expect(response.headers.location).toBe(
      'https://frontend.example/workspaces/20/advertising?platform=meta&meta=connected&connectionId=30',
    );
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers.location).not.toContain('private-auth-code');
    expect(response.headers.location).not.toContain(state);
  });

  it('redirects callback failures to a fixed safe URL without leaking provider details', async () => {
    oauth.handleCallback.mockRejectedValue(
      new Error('private-token and private-provider-error'),
    );
    const response = await request(app.getHttpServer())
      .get(callbackPath)
      .query({
        state,
        error: 'access_denied',
        error_description: 'private-provider-error',
      })
      .expect(302);
    expect(response.headers.location).toBe(
      'https://frontend.example/advertising?platform=meta&meta=connection_failed',
    );
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.text).not.toContain('private-');
  });

  it.each([
    {},
    { state: 'bad-state' },
    { state: ['a'.repeat(43), 'b'.repeat(43)] },
    { code: 'x'.repeat(4097) },
    { error: 'x'.repeat(257) },
    { error_reason: 'x'.repeat(257) },
    { error_description: 'x'.repeat(4097) },
    { returnTo: 'https://evil.example/' },
    { workspaceId: '21' },
  ])('validates callback DTO before invoking OAuth %j', async (overrides) => {
    const query = Object.keys(overrides).length ? { state, ...overrides } : {};
    await request(app.getHttpServer())
      .get(callbackPath)
      .query(query)
      .expect(400);
    expect(oauth.handleCallback).not.toHaveBeenCalled();
  });
});
