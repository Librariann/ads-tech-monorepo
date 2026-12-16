import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';
import { JwtAuthGuard } from '../../../auth/jwt-auth.guard';
import { AdAccount } from '../../../database/entities/advertising.entity';
import { WorkspaceMember } from '../../../database/entities/workspace.entity';
import {
  AdAccountStatus,
  AdPlatform,
  WorkspaceMemberStatus,
  WorkspaceRole,
  WorkspaceStatus,
} from '../../../database/entities/enums';
import { WorkspaceMemberGuard } from '../../../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../../../workspaces/guards/workspace-role.guard';
import { GoogleAdsClient } from '../../client/google-ads.client';
import { GoogleAdsHttpService } from '../../client/http.service';
import { GoogleAdsOAuthService } from '../../auth/oauth.service';
import { GoogleAdsReportingController } from '../reporting.controller';
import { GoogleAdsReportingService } from '../reporting.service';

describe('Google Ads reporting HTTP contract (offline)', () => {
  let app: INestApplication;
  let role: WorkspaceRole;
  let selected: AdAccount;
  const members = { findOne: jest.fn() };
  const accounts = { find: jest.fn() };
  const http = { postJson: jest.fn() };
  const oauth = {
    getAccessToken: jest.fn(),
    markReauthorizationRequired: jest.fn(),
  };
  const base = '/workspaces/20/integrations/google-ads/report';
  const auth = 'Bearer offline-test-jwt';
  const workspace = {
    id: '20',
    timezone: 'Asia/Seoul',
    status: WorkspaceStatus.ACTIVE,
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [GoogleAdsReportingController],
      providers: [
        GoogleAdsReportingService,
        GoogleAdsClient,
        WorkspaceMemberGuard,
        WorkspaceRoleGuard,
        {
          provide: ConfigService,
          useValue: { get: (_key, fallback) => fallback },
        },
        { provide: getRepositoryToken(WorkspaceMember), useValue: members },
        { provide: getRepositoryToken(AdAccount), useValue: accounts },
        { provide: GoogleAdsHttpService, useValue: http },
        { provide: GoogleAdsOAuthService, useValue: oauth },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const incoming = context.switchToHttp().getRequest();
          if (incoming.headers.authorization !== auth)
            throw new UnauthorizedException();
          incoming.user = { id: '10' };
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
    selected = Object.assign(new AdAccount(), {
      id: '50',
      workspaceId: '20',
      connectionId: '30',
      platform: AdPlatform.GOOGLE_ADS,
      status: AdAccountStatus.ACTIVE,
      externalAccountId: '1234567890',
      name: 'Offline advertiser',
      currency: 'KRW',
      timezone: 'Asia/Seoul',
    });
    members.findOne.mockImplementation(async () => ({
      id: '40',
      workspaceId: '20',
      userId: '10',
      role,
      status: WorkspaceMemberStatus.ACTIVE,
      workspace,
    }));
    accounts.find.mockResolvedValue([selected]);
    oauth.getAccessToken.mockResolvedValue('offline-access-token');
    http.postJson.mockImplementation(async (_url, { query }) => ({
      results: /FROM customer\b/.test(query)
        ? [
            {
              customer: {
                id: '1234567890',
                currencyCode: 'KRW',
                timeZone: 'Asia/Seoul',
                status: 'ENABLED',
                testAccount: true,
                manager: false,
              },
            },
          ]
        : [],
    }));
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    WorkspaceRole.OWNER,
    WorkspaceRole.ADMIN,
    WorkspaceRole.MARKETER,
    WorkspaceRole.VIEWER,
  ])(
    'allows %s to READ through the real WorkspaceMemberGuard and WorkspaceRoleGuard',
    async (allowedRole) => {
      role = allowedRole;
      const response = await request(app.getHttpServer())
        .get(base)
        .set('Authorization', auth)
        .query({ dateFrom: '2026-11-01', dateTo: '2026-11-02' })
        .expect(200);
      expect(response.body).toMatchObject({
        workspaceId: '20',
        status: 'ok',
        dateFrom: '2026-11-01',
        dateTo: '2026-11-02',
      });
      expect(response.body.accounts[0]).toMatchObject({
        testAccount: true,
        campaigns: [],
        status: 'ok',
        totals: { costMicros: '0' },
      });
      expect(response.body.accounts[0].daily).toHaveLength(2);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(members.findOne).toHaveBeenCalledWith({
        where: {
          workspaceId: '20',
          userId: '10',
          status: WorkspaceMemberStatus.ACTIVE,
          workspace: { status: WorkspaceStatus.ACTIVE },
        },
        relations: { workspace: true },
      });
      expect(oauth.getAccessToken).toHaveBeenCalledWith('20', '30');
      expect(http.postJson).toHaveBeenCalledTimes(3);
    },
  );

  it.each([undefined, 'Bearer invalid-offline-test-jwt'])(
    'requires authentication (%s) before membership or provider work',
    async (authorization) => {
      const pending = request(app.getHttpServer()).get(base);
      if (authorization) pending.set('Authorization', authorization);
      await pending.expect(401);
      expect(members.findOne).not.toHaveBeenCalled();
      expect(accounts.find).not.toHaveBeenCalled();
      expect(oauth.getAccessToken).not.toHaveBeenCalled();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it('requires an active workspace membership before repository, OAuth or provider work', async () => {
    members.findOne.mockResolvedValue(null);
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', auth)
      .expect(404);
    expect(accounts.find).not.toHaveBeenCalled();
    expect(oauth.getAccessToken).not.toHaveBeenCalled();
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it('rejects an unsupported role with the real role guard', async () => {
    role = 'unsupported' as WorkspaceRole;
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', auth)
      .expect(403);
    expect(accounts.find).not.toHaveBeenCalled();
    expect(oauth.getAccessToken).not.toHaveBeenCalled();
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it.each(['0', '01', '-1', '1.5', 'invalid'])(
    'rejects malformed workspace ID %s before looking up membership',
    async (id) => {
      await request(app.getHttpServer())
        .get(base.replace('/20/', `/${id}/`))
        .set('Authorization', auth)
        .expect(404);
      expect(members.findOne).not.toHaveBeenCalled();
      expect(accounts.find).not.toHaveBeenCalled();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it.each(['post', 'put', 'patch', 'delete'] as const)(
    'has no report %s write route',
    async (method) => {
      await request(app.getHttpServer())
        [method](base)
        .set('Authorization', auth)
        .send({ name: 'Must not create ads' })
        .expect(404);
      expect(accounts.find).not.toHaveBeenCalled();
      expect(oauth.getAccessToken).not.toHaveBeenCalled();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it.each([
    'accountId=0',
    'accountId=-1',
    'accountId=1.5',
    'accountId=abc',
    'accountId=',
    'accountId=01',
    'accountId=1e3',
    'accountId=50&accountId=51',
    'accountId[]=50',
    'accountId[id]=50',
    'dateFrom=2026-11-01&dateFrom=2026-11-02&dateTo=2026-11-02',
    'dateFrom=2026-11-01&dateTo=2026-11-02&dateTo=2026-11-03',
    'dateFrom[]=2026-11-01&dateTo=2026-11-02',
    'dateFrom=2026-1-01&dateTo=2026-01-02',
    'dateFrom=invalid&dateTo=2026-11-02',
    'dateFrom=2026-02-29&dateTo=2026-03-01',
    'dateFrom=2026-04-31&dateTo=2026-05-01',
    'dateFrom=2026-11-02&dateTo=2026-11-01',
    'dateFrom=2026-11-01',
    'dateTo=2026-11-01',
    'dateFrom=2026-01-01&dateTo=2026-04-03',
    'workspaceId=21',
    'connectionId=31',
    'loginCustomerId=9876543210',
    'unknown=true',
    'query=SELECT%20customer.id%20FROM%20customer',
    `dateFrom=${encodeURIComponent("2026-11-01' OR 1=1 --")}&dateTo=2026-11-02`,
    `dateFrom=2026-11-01&dateTo=${encodeURIComponent("2026-11-02' OR 1=1 --")}`,
  ])(
    'rejects malformed, duplicate or unknown query fields before provider access: %s',
    async (query) => {
      await request(app.getHttpServer())
        .get(`${base}?${query}`)
        .set('Authorization', auth)
        .expect(400);
      expect(accounts.find).not.toHaveBeenCalled();
      expect(oauth.getAccessToken).not.toHaveBeenCalled();
      expect(http.postJson).not.toHaveBeenCalled();
    },
  );

  it('accepts bigint account IDs without coercion', async () => {
    selected.id = '9007199254740993';
    const response = await request(app.getHttpServer())
      .get(base)
      .set('Authorization', auth)
      .query({
        accountId: selected.id,
        dateFrom: '2026-11-01',
        dateTo: '2026-11-02',
      })
      .expect(200);
    expect(accounts.find.mock.calls[0][0].where.id).toBe('9007199254740993');
    expect(response.body.accounts[0].accountId).toBe('9007199254740993');
  });

  it('returns a scoped account 404 before OAuth or provider calls', async () => {
    accounts.find.mockResolvedValue([]);
    await request(app.getHttpServer())
      .get(`${base}?accountId=99`)
      .set('Authorization', auth)
      .expect(404);
    expect(accounts.find.mock.calls[0][0].where).toEqual({
      workspaceId: '20',
      platform: AdPlatform.GOOGLE_ADS,
      status: AdAccountStatus.ACTIVE,
      id: '99',
    });
    expect(oauth.getAccessToken).not.toHaveBeenCalled();
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it('marks no-account and failed-account report responses no-store too', async () => {
    accounts.find.mockResolvedValueOnce([]);
    const empty = await request(app.getHttpServer())
      .get(base)
      .set('Authorization', auth)
      .expect(200);
    expect(empty.headers['cache-control']).toBe('private, no-store');
    expect(empty.body).toMatchObject({
      status: 'no_accounts',
      accounts: [],
      summaries: [],
    });
    http.postJson.mockRejectedValue(
      new Error('offline-private-provider-detail'),
    );
    const failed = await request(app.getHttpServer())
      .get(base)
      .set('Authorization', auth)
      .expect(200);
    expect(failed.headers['cache-control']).toBe('private, no-store');
    expect(failed.body).toMatchObject({
      status: 'error',
      summaries: [],
      accounts: [expect.objectContaining({ status: 'error', totals: null })],
    });
    expect(JSON.stringify(failed.body)).not.toContain(
      'offline-private-provider-detail',
    );
  });
});
